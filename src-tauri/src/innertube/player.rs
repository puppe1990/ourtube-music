use serde_json::{json, Value};

use crate::innertube::endpoints::{
    ClientKind, ANDROID_USER_AGENT, BASE_URL, VR_CLIENT_ID, VR_CLIENT_VERSION, VR_USER_AGENT,
    YOUTUBE_ORIGIN,
};

/// ANDROID_VR still ships muxed itag 18; ANDROID/IOS cover made-for-kids
/// (yt-dlp: android_vr fails those titles).
pub fn player_kinds() -> [ClientKind; 3] {
    [ClientKind::AndroidVr, ClientKind::Android, ClientKind::Ios]
}

/// The music cookie jar on ANDROID_VR is LOGIN_REQUIRED even with visitorData
/// (probed 2026-12-11). ANDROID/IOS still send cookies and skip SAPISIDHASH.
pub fn attaches_cookies(kind: ClientKind) -> bool {
    kind != ClientKind::AndroidVr
}

pub fn player_origin(kind: ClientKind) -> &'static str {
    match kind {
        ClientKind::AndroidVr => YOUTUBE_ORIGIN,
        _ => BASE_URL,
    }
}

pub fn extra_player_headers(kind: ClientKind, visitor_data: &str) -> Vec<(&'static str, String)> {
    if kind != ClientKind::AndroidVr {
        return Vec::new();
    }
    vec![
        ("x-youtube-client-name", VR_CLIENT_ID.to_string()),
        ("x-youtube-client-version", VR_CLIENT_VERSION.to_string()),
        ("x-goog-visitor-id", visitor_data.to_string()),
        ("origin", YOUTUBE_ORIGIN.to_string()),
    ]
}

pub fn with_visitor_data(mut body: Value, visitor_data: &str) -> Value {
    if visitor_data.is_empty() {
        return body;
    }
    if let Some(client) = body
        .get_mut("context")
        .and_then(|context| context.get_mut("client"))
    {
        client["visitorData"] = json!(visitor_data);
    }
    body
}

/// VISITOR_INFO1_LIVE is an 11-char cookie, not Innertube visitorData (~400).
pub fn visitor_data_from_html(html: &str) -> Option<String> {
    for needle in [r#""VISITOR_DATA":""#, r#""visitorData":""#] {
        if let Some(value) = quoted_after(html, needle) {
            if value.len() >= 24 {
                return Some(value);
            }
        }
    }
    None
}

pub fn media_user_agent(media_url: &str) -> &'static str {
    if media_url.contains("c=ANDROID_VR") {
        VR_USER_AGENT
    } else {
        ANDROID_USER_AGENT
    }
}

fn quoted_after(html: &str, needle: &str) -> Option<String> {
    let start = html.find(needle)? + needle.len();
    let rest = html.get(start..)?;
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}
