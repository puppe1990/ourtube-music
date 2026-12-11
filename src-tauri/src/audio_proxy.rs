//! Localhost audio proxy. The webview asks for `/audio/<videoId>`; the proxy
//! resolves a fresh googlevideo URL and forwards the caller's Range to the CDN
//! window by window, writing each chunk as it arrives. Buffering the whole
//! track first left `<audio>` silent for 15–26 s on a cold play (probed
//! 2026-11-27); the windows keep the CDN happy and the first sound early.

use std::io::{self, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use crate::innertube::client::{playback_source, MusicClient};
use crate::innertube::models::Stream;
use crate::offline::OfflineStore;
use crate::session::AuthSession;
use crate::stream_windows::{open_window_chain, refresh_media_url, WindowAction};

const MAX_HEAD_BYTES: usize = 8 * 1024;

pub struct AudioProxy {
    base_url: String,
}

impl AudioProxy {
    pub fn base_url(&self) -> &str {
        &self.base_url
    }
}

pub struct AudioRequest {
    pub video_id: String,
    pub variant: Option<String>,
}

pub fn audio_path(video_id: &str, variant: Option<&str>) -> String {
    match variant_from_query(variant) {
        Some(kind) => format!("/audio/{video_id}?variant={kind}"),
        None => format!("/audio/{video_id}"),
    }
}

/// `muxed` = progressive MP4 (itag 18), `webm` = Opus; anything else is the
/// default adaptive AAC.
pub fn variant_from_query(value: Option<&str>) -> Option<&'static str> {
    match value {
        Some("webm") => Some("webm"),
        Some("muxed") => Some("muxed"),
        _ => None,
    }
}

pub fn parse_request_line(line: &str) -> Option<AudioRequest> {
    let mut parts = line.split_whitespace();
    let method = parts.next()?;
    let target = parts.next()?;
    if method != "GET" {
        return None;
    }
    let path = target.strip_prefix("/audio/")?;
    let (video_id, query) = match path.split_once('?') {
        Some((video_id, query)) => (video_id, Some(query)),
        None => (path, None),
    };
    if video_id.is_empty() {
        return None;
    }
    let variant = query.and_then(|query| {
        query
            .split('&')
            .find_map(|pair| pair.strip_prefix("variant="))
            .and_then(|value| variant_from_query(Some(value)))
            .map(str::to_string)
    });
    Some(AudioRequest {
        video_id: video_id.to_string(),
        variant,
    })
}

pub fn range_header<'a, I>(lines: &mut I) -> Option<String>
where
    I: Iterator<Item = &'a str>,
{
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        if name.trim().eq_ignore_ascii_case("range") {
            return Some(value.trim().to_string());
        }
    }
    None
}

/// Maps a client `Range` onto a buffer of `total` bytes. WKWebView probes a
/// suffix range (`bytes=-1024`) to get the file size; answering 416 made it
/// give up on the track (probed 2026-11-27).
pub fn slice_for_range(total: u64, header: Option<&str>) -> Option<(u64, u64)> {
    let Some(raw) = header
        .map(str::trim)
        .and_then(|value| value.strip_prefix("bytes="))
    else {
        return Some((0, total));
    };
    let (start, end) = raw.split_once('-')?;
    if start.is_empty() {
        let suffix = end.parse::<u64>().ok()?.min(total);
        return if suffix == 0 {
            None
        } else {
            Some((total - suffix, total))
        };
    }
    let start = start.parse::<u64>().ok()?;
    if start >= total {
        return None;
    }
    let end = if end.is_empty() {
        total
    } else {
        end.parse::<u64>()
            .map(|value| value + 1)
            .unwrap_or(total)
            .min(total)
    };
    if end <= start {
        return None;
    }
    Some((start, end))
}

pub fn start(session: Arc<AuthSession>, offline: Arc<OfflineStore>) -> io::Result<AudioProxy> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port();
    thread::spawn(move || {
        for connection in listener.incoming().flatten() {
            let session = Arc::clone(&session);
            let offline = Arc::clone(&offline);
            thread::spawn(move || {
                let _ = serve(connection, session, offline);
            });
        }
    });
    let base_url = format!("http://127.0.0.1:{port}");
    println!("audio proxy: {base_url}");
    Ok(AudioProxy { base_url })
}

fn serve(
    mut connection: TcpStream,
    session: Arc<AuthSession>,
    offline: Arc<OfflineStore>,
) -> io::Result<()> {
    let head = read_head(&mut connection)?;
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or_default();
    if request_line.starts_with("OPTIONS ") {
        return write_preflight(&mut connection);
    }
    let Some(request) = parse_request_line(request_line) else {
        return write_plain(&mut connection, 404, "not found");
    };
    let range = range_header(&mut lines);

    if let Some((mime, bytes)) = offline.read_media(&request.video_id) {
        return write_body(&mut connection, &mime, &bytes, range.as_deref());
    }

    let client = MusicClient::new().with_cookies(session.credentials());
    match client.stream_variant(&request.video_id, request.variant.as_deref()) {
        Ok(stream) => stream_to_client(
            &mut connection,
            &client,
            &stream,
            range.as_deref(),
            request.variant.as_deref(),
        ),
        Err(error) => write_plain(&mut connection, 502, &error),
    }
}

/// Streams the track from googlevideo straight into the socket: the response
/// head goes out before the first byte of media, so the webview can start
/// playing while the rest is still in flight.
fn stream_to_client(
    connection: &mut TcpStream,
    client: &MusicClient,
    stream: &Stream,
    range: Option<&str>,
    variant: Option<&str>,
) -> io::Result<()> {
    let (mut media_url, mime, _itag) =
        playback_source(stream, variant).map_err(io::Error::other)?;
    let video_id = stream.video_id.clone();
    let requested = ClientRange::parse(range);
    let mut size_index = 0;
    let (start, first) = match first_media_window(
        client,
        &mut media_url,
        &video_id,
        variant,
        &requested,
        &mut size_index,
    ) {
        Ok(first) => first,
        Err(error) => return write_plain(connection, 502, &error.to_string()),
    };
    let total = match upstream_total(&first) {
        Some(total) => total,
        None => content_length(&first).unwrap_or(0),
    };
    if total == 0 {
        return write_plain(connection, 502, "media came back without a size");
    }
    let end = requested.end.unwrap_or(total - 1).min(total - 1);
    write_stream_head(connection, &mime, start, end, total)?;
    let mut offset = start + copy_body(connection, first)?;
    let mut refreshes = 0;
    while offset <= end {
        match open_window_chain(
            client,
            &media_url,
            offset,
            Some(end),
            refreshes,
            &mut size_index,
        ) {
            Ok(next) => {
                let copied = copy_body(connection, next)?;
                if copied == 0 {
                    break;
                }
                offset += copied;
                refreshes = 0;
                if offset <= end {
                    thread::sleep(Duration::from_millis(120));
                }
            }
            Err(WindowAction::RefreshUrl) => {
                if !refresh_media_url(client, &video_id, variant, &mut media_url, &mut refreshes) {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    Ok(())
}

fn first_media_window(
    client: &MusicClient,
    media_url: &mut String,
    video_id: &str,
    variant: Option<&str>,
    requested: &ClientRange,
    size_index: &mut usize,
) -> io::Result<(u64, reqwest::blocking::Response)> {
    let mut refreshes = 0;
    loop {
        let start = match requested.suffix {
            Some(suffix) => match probe_total(client, media_url) {
                Ok(total) => total.saturating_sub(suffix),
                Err(error) => {
                    if refresh_media_url(client, video_id, variant, media_url, &mut refreshes) {
                        continue;
                    }
                    return Err(error);
                }
            },
            None => requested.start,
        };
        match open_window_chain(client, media_url, start, None, refreshes, size_index) {
            Ok(response) => return Ok((start, response)),
            Err(WindowAction::RefreshUrl)
                if refresh_media_url(client, video_id, variant, media_url, &mut refreshes) =>
            {
                continue;
            }
            Err(_) => return Err(io::Error::other("media returned HTTP 403")),
        }
    }
}

/// Client `Range`: an offset plus an optional inclusive end, or a suffix
/// length (`bytes=-1024`) that only resolves once the track size is known.
struct ClientRange {
    start: u64,
    end: Option<u64>,
    suffix: Option<u64>,
}

impl ClientRange {
    fn parse(header: Option<&str>) -> Self {
        let Some(raw) = header
            .map(str::trim)
            .and_then(|value| value.strip_prefix("bytes="))
        else {
            return Self::from_start(0);
        };
        let Some((start, end)) = raw.split_once('-') else {
            return Self::from_start(0);
        };
        if start.is_empty() {
            return Self {
                suffix: end.parse::<u64>().ok().filter(|length| *length > 0),
                ..Self::from_start(0)
            };
        }
        Self {
            start: start.parse::<u64>().unwrap_or(0),
            end: end.parse::<u64>().ok(),
            suffix: None,
        }
    }

    fn from_start(start: u64) -> Self {
        Self {
            start,
            end: None,
            suffix: None,
        }
    }
}

/// A suffix probe needs the size up front; `bytes=0-0` answers it in one
/// fast round trip instead of downloading a window first.
fn probe_total(client: &MusicClient, media_url: &str) -> io::Result<u64> {
    let response = client
        .open_media(media_url, "bytes=0-0")
        .map_err(io::Error::other)?;
    upstream_total(&response).ok_or_else(|| {
        io::Error::other(format!(
            "media probe returned no content-range (HTTP {})",
            response.status().as_u16()
        ))
    })
}

fn upstream_total(response: &reqwest::blocking::Response) -> Option<u64> {
    let raw = response.headers().get("content-range")?.to_str().ok()?;
    raw.rsplit('/').next()?.parse::<u64>().ok()
}

fn content_length(response: &reqwest::blocking::Response) -> Option<u64> {
    response
        .headers()
        .get("content-length")?
        .to_str()
        .ok()?
        .parse::<u64>()
        .ok()
}

fn copy_body(
    connection: &mut TcpStream,
    mut upstream: reqwest::blocking::Response,
) -> io::Result<u64> {
    let mut written = 0_u64;
    let mut chunk = [0_u8; 64 * 1024];
    loop {
        let read = upstream.read(&mut chunk)?;
        if read == 0 {
            return Ok(written);
        }
        connection.write_all(&chunk[..read])?;
        written += read as u64;
    }
}

fn write_stream_head(
    connection: &mut TcpStream,
    mime: &str,
    start: u64,
    end: u64,
    total: u64,
) -> io::Result<()> {
    let partial = start != 0 || end + 1 < total;
    let status = if partial {
        "206 Partial Content"
    } else {
        "200 OK"
    };
    let mut head = format!("HTTP/1.1 {status}\r\n");
    head.push_str(&format!("Content-Type: {mime}\r\n"));
    head.push_str("Accept-Ranges: bytes\r\n");
    head.push_str("Access-Control-Allow-Origin: *\r\n");
    head.push_str("Access-Control-Expose-Headers: content-range, content-length, content-type\r\n");
    head.push_str("Cache-Control: no-store\r\n");
    if partial {
        head.push_str(&format!("Content-Range: bytes {start}-{end}/{total}\r\n"));
    }
    head.push_str(&format!("Content-Length: {}\r\n", end - start + 1));
    head.push_str("Connection: close\r\n\r\n");
    connection.write_all(head.as_bytes())
}

fn write_body(
    connection: &mut TcpStream,
    mime: &str,
    bytes: &[u8],
    range: Option<&str>,
) -> io::Result<()> {
    let total = bytes.len() as u64;
    match slice_for_range(total, range) {
        Some((start, end)) => write_slice(connection, mime, bytes, total, start, end),
        None => write_plain(connection, 416, "range not satisfiable"),
    }
}

fn write_slice(
    connection: &mut TcpStream,
    mime: &str,
    bytes: &[u8],
    total: u64,
    start: u64,
    end: u64,
) -> io::Result<()> {
    let body = &bytes[start as usize..end as usize];
    let partial = start != 0 || end != total;
    let status = if partial {
        "206 Partial Content"
    } else {
        "200 OK"
    };
    let mut head = format!("HTTP/1.1 {status}\r\n");
    head.push_str(&format!("Content-Type: {mime}\r\n"));
    head.push_str("Accept-Ranges: bytes\r\n");
    head.push_str("Access-Control-Allow-Origin: *\r\n");
    head.push_str("Access-Control-Expose-Headers: content-range, content-length, content-type\r\n");
    head.push_str("Cache-Control: no-store\r\n");
    if partial {
        head.push_str(&format!(
            "Content-Range: bytes {start}-{}/{total}\r\n",
            end - 1
        ));
    }
    head.push_str(&format!("Content-Length: {}\r\n", body.len()));
    head.push_str("Connection: close\r\n\r\n");
    connection.write_all(head.as_bytes())?;
    connection.write_all(body)
}

fn read_head(connection: &mut TcpStream) -> io::Result<String> {
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0_u8; 512];
    while !buffer.windows(4).any(|window| window == b"\r\n\r\n") {
        if buffer.len() > MAX_HEAD_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "request head too large",
            ));
        }
        let read = connection.read(&mut chunk)?;
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..read]);
    }
    Ok(String::from_utf8_lossy(&buffer).to_string())
}

fn write_preflight(connection: &mut TcpStream) -> io::Result<()> {
    connection.write_all(
        b"HTTP/1.1 204 No Content\r\n\
          Access-Control-Allow-Origin: *\r\n\
          Access-Control-Allow-Methods: GET, OPTIONS\r\n\
          Access-Control-Allow-Headers: range\r\n\
          Access-Control-Max-Age: 86400\r\n\
          Content-Length: 0\r\n\
          Connection: close\r\n\r\n",
    )
}

fn write_plain(connection: &mut TcpStream, status: u16, message: &str) -> io::Result<()> {
    let body = message.as_bytes();
    let head = format!(
        "HTTP/1.1 {status} Error\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    connection.write_all(head.as_bytes())?;
    connection.write_all(body)
}
