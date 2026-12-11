use ourtube_music::audio_proxy::slice_for_range;
use ourtube_music::stream_windows::{after_failed_window, WindowAction, STREAM_WINDOWS};

#[test]
fn slice_for_range_reads_a_closed_window() {
    assert_eq!(
        slice_for_range(1000, Some("bytes=100-199")),
        Some((100, 200))
    );
}

#[test]
fn slice_for_range_clamps_open_and_overflowing_windows() {
    assert_eq!(slice_for_range(1000, Some("bytes=900-")), Some((900, 1000)));
    assert_eq!(
        slice_for_range(1000, Some("bytes=900-5000")),
        Some((900, 1000))
    );
    assert_eq!(slice_for_range(1000, None), Some((0, 1000)));
}

#[test]
fn slice_for_range_rejects_out_of_bounds_starts() {
    assert_eq!(slice_for_range(1000, Some("bytes=1000-1100")), None);
}

#[test]
fn slice_for_range_answers_a_suffix_probe() {
    // WKWebView asks `bytes=-1024` to size the track; answering 416 made it
    // drop the whole source (probed 2026-11-27).
    assert_eq!(slice_for_range(1000, Some("bytes=-100")), Some((900, 1000)));
    assert_eq!(slice_for_range(1000, Some("bytes=-5000")), Some((0, 1000)));
    assert_eq!(slice_for_range(1000, Some("bytes=-0")), None);
}

#[test]
fn stream_windows_stay_at_or_below_256_kib() {
    // googlevideo 403s spans above ~256 KiB on throttled nodes (probed 2026-11-05).
    // A 1 MiB live window started the track, then 403'd; <audio> stayed playing
    // with an incomplete Content-Length.
    assert_eq!(STREAM_WINDOWS[0], 256 * 1024);
    assert!(STREAM_WINDOWS.iter().all(|size| *size <= 256 * 1024));
    assert_eq!(STREAM_WINDOWS, [256 * 1024, 64 * 1024, 16 * 1024]);
}

#[test]
fn a_403_on_the_first_size_asks_for_the_next_smaller_window() {
    assert_eq!(after_failed_window(403, 0, 0), WindowAction::NextSize);
    assert_eq!(after_failed_window(403, 1, 0), WindowAction::NextSize);
}

#[test]
fn a_403_after_the_last_size_refreshes_the_googlevideo_url() {
    assert_eq!(after_failed_window(403, 2, 0), WindowAction::RefreshUrl);
}

#[test]
fn four_url_refreshes_give_up_so_the_player_can_resume() {
    assert_eq!(after_failed_window(403, 2, 3), WindowAction::RefreshUrl);
    assert_eq!(after_failed_window(403, 2, 4), WindowAction::Stop);
}

#[test]
fn a_dead_window_refreshes_instead_of_closing_the_body_short() {
    // Closing early left Content-Length unsatisfied; the dock kept running silent.
    assert_eq!(after_failed_window(502, 0, 0), WindowAction::RefreshUrl);
    assert_eq!(after_failed_window(0, 0, 0), WindowAction::RefreshUrl);
}
