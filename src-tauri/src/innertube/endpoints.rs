//! Innertube endpoints captured from a decrypted Brave session on 2026-11-05.
//! Paths are relative to `https://music.youtube.com`; every call wants
//! `?prettyPrint=false` (the web client always sends it).

pub const BASE_URL: &str = "https://music.youtube.com";
/// ANDROID_VR /player is anonymous on www.youtube.com; music.youtube.com
/// plus the music jar is LOGIN_REQUIRED (probed 2026-12-11).
pub const YOUTUBE_ORIGIN: &str = "https://www.youtube.com";

pub const SEARCH: &str = "/youtubei/v1/search";
pub const BROWSE: &str = "/youtubei/v1/browse";
pub const NEXT: &str = "/youtubei/v1/next";
pub const PLAYER: &str = "/youtubei/v1/player";
pub const GUIDE: &str = "/youtubei/v1/guide";
pub const ACCOUNT_MENU: &str = "/youtubei/v1/account/account_menu";
pub const SUGGESTIONS: &str = "/youtubei/v1/music/get_search_suggestions";

pub const WEB_CLIENT_NAME: &str = "WEB_REMIX";
pub const WEB_CLIENT_VERSION: &str = "1.20261104.00.00";

/// IOS answers /player without the bot check and ships direct googlevideo URLs.
pub const IOS_CLIENT_NAME: &str = "IOS";
pub const IOS_CLIENT_VERSION: &str = "20.10.4";
pub const IOS_DEVICE_MODEL: &str = "iPhone16,2";
pub const IOS_OS_VERSION: &str = "18.3.2.22D82";

/// ANDROID /player is the kids/age-gate fallback. Live catalogs often ship
/// `formats=[]` and DASH itag 140 that 403s past 1 MiB (NEED2FEEL 2026-12-10).
pub const ANDROID_CLIENT_NAME: &str = "ANDROID";
pub const ANDROID_CLIENT_VERSION: &str = "20.10.4";
pub const ANDROID_SDK: u32 = 30;
pub const ANDROID_OS_VERSION: &str = "11";
pub const ANDROID_USER_AGENT: &str =
    "com.google.android.youtube/20.10.4 (Linux; U; Android 11) gzip";

/// yt-dlp `android_vr` 1.65.10 (Quest 3). Versions above 1.65 may go SABR-only.
/// With visitorData and no cookies this still returns muxed itag 18 plus
/// `ratebypass=yes` (probed 2026-12-11 on NEED2FEEL).
pub const VR_CLIENT_NAME: &str = "ANDROID_VR";
pub const VR_CLIENT_VERSION: &str = "1.65.10";
pub const VR_CLIENT_ID: &str = "28";
pub const VR_DEVICE_MAKE: &str = "Oculus";
pub const VR_DEVICE_MODEL: &str = "Quest 3";
pub const VR_ANDROID_SDK: u32 = 32;
pub const VR_OS_VERSION: &str = "12L";
pub const VR_USER_AGENT: &str = "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip";

pub const LOCALE: &str = "pt";
pub const REGION: &str = "BR";

pub const USER_AGENT: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClientKind {
    WebRemix,
    Ios,
    Android,
    AndroidVr,
}
