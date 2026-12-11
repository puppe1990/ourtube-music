use fake::faker::lorem::en::Word;
use fake::Fake;
use ourtube_music::innertube::client::{
    attaches_cookies, client_kind_for, extra_player_headers, media_user_agent, player_kinds,
    player_origin, request_body, request_body_for, signs_with_sapisid, user_agent_for,
    visitor_data_from_html, with_visitor_data,
};
use ourtube_music::innertube::endpoints::{
    ClientKind, ACCOUNT_MENU, BROWSE, GUIDE, NEXT, PLAYER, SEARCH, SUGGESTIONS, VR_CLIENT_VERSION,
    VR_OS_VERSION, VR_USER_AGENT, WEB_CLIENT_VERSION, YOUTUBE_ORIGIN,
};
use serde_json::json;

#[test]
fn endpoints_match_the_captured_paths() {
    // Mapped from the decrypted Brave capture (2026-11-05) on music.youtube.com.
    assert_eq!(SEARCH, "/youtubei/v1/search");
    assert_eq!(BROWSE, "/youtubei/v1/browse");
    assert_eq!(NEXT, "/youtubei/v1/next");
    assert_eq!(PLAYER, "/youtubei/v1/player");
    assert_eq!(GUIDE, "/youtubei/v1/guide");
    assert_eq!(ACCOUNT_MENU, "/youtubei/v1/account/account_menu");
    assert_eq!(SUGGESTIONS, "/youtubei/v1/music/get_search_suggestions");
}

#[test]
fn browsing_endpoints_use_the_web_remix_client() {
    for endpoint in [SEARCH, BROWSE, NEXT, GUIDE, ACCOUNT_MENU, SUGGESTIONS] {
        assert_eq!(
            client_kind_for(endpoint),
            ClientKind::WebRemix,
            "{endpoint} must use WEB_REMIX"
        );
    }
}

#[test]
fn player_starts_with_the_android_vr_client() {
    // ANDROID no longer ships muxed itag 18 (formats=[], NEED2FEEL 10/12/2026).
    // ANDROID_VR 1.65.10 + visitorData on www.youtube.com still does, with
    // ratebypass=yes so googlevideo answers 206 past 1 MiB (probed 11/12/2026).
    assert_eq!(client_kind_for(PLAYER), ClientKind::AndroidVr);
}

#[test]
fn player_kinds_try_vr_then_android_then_ios() {
    // VR fails made-for-kids; ANDROID/IOS stay as the age-gate fallback.
    assert_eq!(
        player_kinds(),
        [ClientKind::AndroidVr, ClientKind::Android, ClientKind::Ios]
    );
}

#[test]
fn android_and_ios_player_skip_web_sapisidhash() {
    // ANDROID /player + SAPISIDHASH (WEB origin hash) answers INVALID_ARGUMENT
    // once the session is logged in (probed 2026-11-06). Cookies stay on.
    assert!(!signs_with_sapisid(ClientKind::Android));
    assert!(!signs_with_sapisid(ClientKind::Ios));
    assert!(!signs_with_sapisid(ClientKind::AndroidVr));
    assert!(signs_with_sapisid(ClientKind::WebRemix));
}

#[test]
fn player_uses_the_android_youtube_user_agent() {
    assert!(
        user_agent_for(ClientKind::Android).starts_with("com.google.android.youtube/20.10.4"),
        "ANDROID /player must look like the YouTube Android app"
    );
}

#[test]
fn vr_player_uses_the_ytdlp_quest_user_agent() {
    assert_eq!(VR_CLIENT_VERSION, "1.65.10");
    assert_eq!(VR_OS_VERSION, "12L");
    assert_eq!(user_agent_for(ClientKind::AndroidVr), VR_USER_AGENT);
    assert!(
        VR_USER_AGENT.contains("1.65.10"),
        "VR UA must match yt-dlp android_vr (versions >1.65 go SABR-only)"
    );
    assert!(
        VR_USER_AGENT.contains("eureka-user"),
        "VR UA must use the Quest 3 eureka build, not the older Quest 3 token"
    );
}

#[test]
fn android_body_carries_the_probed_device_context() {
    use ourtube_music::innertube::client::request_body_for;

    let body = request_body_for(ClientKind::Android, json!({ "videoId": "vid" }));

    assert_eq!(body["context"]["client"]["clientName"], "ANDROID");
    assert_eq!(body["context"]["client"]["clientVersion"], "20.10.4");
    assert_eq!(body["context"]["client"]["androidSdkVersion"], 30);
    assert_eq!(body["contentCheckOk"], true);
}

#[test]
fn web_remix_body_carries_the_captured_context() {
    let body = request_body(SEARCH, json!({ "query": "daft punk" }));

    assert_eq!(body["context"]["client"]["clientName"], "WEB_REMIX");
    assert_eq!(
        body["context"]["client"]["clientVersion"],
        WEB_CLIENT_VERSION
    );
    assert_eq!(body["context"]["client"]["hl"], "pt");
    assert_eq!(body["context"]["client"]["gl"], "BR");
    assert_eq!(body["query"], "daft punk");
}

#[test]
fn player_body_carries_the_android_vr_context() {
    let body = request_body(PLAYER, json!({ "videoId": "dQw4w9WgXcQ" }));
    let client = &body["context"]["client"];

    assert_eq!(client["clientName"], "ANDROID_VR");
    assert_eq!(client["clientVersion"], "1.65.10");
    assert_eq!(client["deviceMake"], "Oculus");
    assert_eq!(client["deviceModel"], "Quest 3");
    assert_eq!(client["androidSdkVersion"], 32);
    assert_eq!(client["osName"], "Android");
    assert_eq!(client["osVersion"], "12L");
    assert_eq!(client["userAgent"], VR_USER_AGENT);
    assert_eq!(body["videoId"], "dQw4w9WgXcQ");
    assert_eq!(body["contentCheckOk"], true);
}

#[test]
fn android_vr_posts_to_www_youtube_without_cookies() {
    // music.youtube.com + the music jar → LOGIN_REQUIRED on ANDROID_VR
    // even with visitorData (probed 11/12/2026).
    assert_eq!(player_origin(ClientKind::AndroidVr), YOUTUBE_ORIGIN);
    assert_eq!(YOUTUBE_ORIGIN, "https://www.youtube.com");
    assert_eq!(
        player_origin(ClientKind::Android),
        "https://music.youtube.com"
    );
    assert!(!attaches_cookies(ClientKind::AndroidVr));
    assert!(attaches_cookies(ClientKind::Android));
    assert!(attaches_cookies(ClientKind::Ios));
}

#[test]
fn android_vr_headers_carry_client_28_and_visitor() {
    let visitor = format!("Cg{}", Word().fake::<String>().repeat(12));
    let headers = extra_player_headers(ClientKind::AndroidVr, &visitor);

    assert_eq!(header_value(&headers, "x-youtube-client-name"), "28");
    assert_eq!(
        header_value(&headers, "x-youtube-client-version"),
        "1.65.10"
    );
    assert_eq!(header_value(&headers, "x-goog-visitor-id"), visitor);
    assert_eq!(header_value(&headers, "origin"), YOUTUBE_ORIGIN);
    assert!(extra_player_headers(ClientKind::Android, &visitor).is_empty());
}

#[test]
fn visitor_data_from_html_reads_the_ytcfg_field() {
    let visitor = format!("Cg{}", Word().fake::<String>().repeat(16));
    let html = format!(
        r#"<script>ytcfg.set({{"VISITOR_DATA":"{visitor}","INNERTUBE_API_KEY":"AIzaSyDummy"}});</script>"#
    );

    assert_eq!(
        visitor_data_from_html(&html).as_deref(),
        Some(visitor.as_str())
    );
}

#[test]
fn visitor_data_from_html_ignores_the_short_live_cookie() {
    let html = r#"VISITOR_INFO1_LIVE=abcdefghijk; "visitorData":"short""#;
    assert_eq!(visitor_data_from_html(html), None);
}

#[test]
fn vr_body_injects_visitor_data_into_the_client() {
    let visitor = format!("Cg{}", Word().fake::<String>().repeat(16));
    let body = with_visitor_data(
        request_body_for(ClientKind::AndroidVr, json!({ "videoId": "vid" })),
        &visitor,
    );

    assert_eq!(body["context"]["client"]["visitorData"], visitor);
}

#[test]
fn media_user_agent_follows_the_stream_client() {
    let vr_url = "https://googlevideo.com/videoplayback?c=ANDROID_VR&itag=18";
    let android_url = "https://googlevideo.com/videoplayback?c=ANDROID&itag=140";

    assert_eq!(media_user_agent(vr_url), VR_USER_AGENT);
    assert!(media_user_agent(android_url).starts_with("com.google.android.youtube/"));
}

fn header_value(headers: &[(&str, String)], name: &str) -> String {
    headers
        .iter()
        .find(|(key, _)| *key == name)
        .map(|(_, value)| value.clone())
        .unwrap_or_default()
}

#[test]
fn request_body_keeps_params_that_collide_with_no_context_key() {
    let body = request_body(BROWSE, json!({ "browseId": "FEmusic_home" }));

    assert_eq!(body["browseId"], "FEmusic_home");
    assert!(body["context"].is_object());
}
