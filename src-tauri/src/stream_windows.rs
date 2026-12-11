use std::thread;
use std::time::Duration;

use crate::innertube::client::{playback_source, MusicClient};

/// googlevideo 403s spans above ~256 KiB on throttled nodes (probed 2026-11-05).
pub const STREAM_WINDOWS: [u64; 3] = [256 * 1024, 64 * 1024, 16 * 1024];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowAction {
    NextSize,
    RefreshUrl,
    Stop,
}

/// A 1 MiB live window started the track then 403'd; closing the body short of
/// Content-Length left `<audio>` playing silence. Shrink, then refresh the
/// signed URL, then stop so the dock can resume from currentTime.
pub fn content_range_start(header: Option<&str>) -> Option<u64> {
    let rest = header?.trim().strip_prefix("bytes ")?;
    rest.split('-').next()?.parse().ok()
}

/// A 206 that restarts at byte 0 after offset > 0 is a new googlevideo URL
/// ignoring Range; appending it onto a prefix breaks the MP4 (probed 2026-12-10).
pub fn window_matches_offset(offset: u64, content_range: Option<&str>) -> bool {
    match content_range_start(content_range) {
        Some(start) => start == offset,
        None => offset == 0,
    }
}

pub fn shrink_window(size_index: usize) -> Option<usize> {
    let next = size_index + 1;
    (next < STREAM_WINDOWS.len()).then_some(next)
}

pub fn after_failed_window(status: u16, size_index: usize, refreshes: u32) -> WindowAction {
    if status == 403 && size_index + 1 < STREAM_WINDOWS.len() {
        WindowAction::NextSize
    } else if refreshes < 4 {
        WindowAction::RefreshUrl
    } else {
        WindowAction::Stop
    }
}

pub fn open_window_chain(
    client: &MusicClient,
    media_url: &str,
    offset: u64,
    end: Option<u64>,
    refreshes: u32,
    size_index: &mut usize,
) -> Result<reqwest::blocking::Response, WindowAction> {
    loop {
        if *size_index >= STREAM_WINDOWS.len() {
            return Err(after_failed_window(
                403,
                STREAM_WINDOWS.len() - 1,
                refreshes,
            ));
        }
        let size = STREAM_WINDOWS[*size_index];
        let window_end = match end {
            Some(end) => (offset + size - 1).min(end),
            None => offset + size - 1,
        };
        let range = format!("bytes={offset}-{window_end}");
        match client.open_media(media_url, &range) {
            Ok(response) if response.status().is_success() => {
                let content_range = response
                    .headers()
                    .get("content-range")
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_string);
                if window_matches_offset(offset, content_range.as_deref()) {
                    return Ok(response);
                }
                match after_failed_window(403, *size_index, refreshes) {
                    WindowAction::NextSize => {
                        if let Some(next) = shrink_window(*size_index) {
                            *size_index = next;
                            continue;
                        }
                        return Err(WindowAction::RefreshUrl);
                    }
                    action => return Err(action),
                }
            }
            Ok(response) => {
                match after_failed_window(response.status().as_u16(), *size_index, refreshes) {
                    WindowAction::NextSize => {
                        if let Some(next) = shrink_window(*size_index) {
                            *size_index = next;
                            continue;
                        }
                        return Err(WindowAction::RefreshUrl);
                    }
                    action => return Err(action),
                }
            }
            Err(_) => return Err(after_failed_window(0, *size_index, refreshes)),
        }
    }
}

pub fn refresh_media_url(
    client: &MusicClient,
    video_id: &str,
    variant: Option<&str>,
    media_url: &mut String,
    refreshes: &mut u32,
) -> bool {
    if *refreshes >= 4 {
        return false;
    }
    *refreshes += 1;
    thread::sleep(Duration::from_millis(800 * u64::from(*refreshes)));
    if let Ok(fresh) = client.stream_variant(video_id, variant) {
        if let Ok((url, _, _)) = playback_source(&fresh, variant) {
            *media_url = url;
        }
    }
    true
}
