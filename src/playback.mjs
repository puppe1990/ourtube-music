/// WKWebView `<audio src>` cannot decode DASH `ftypdash` (itag 140). When
/// ANDROID drops muxed itag 18 the dock still "plays" with no samples.
/// Disk m4a and itag 18 stay on `<audio src>`.
export function needsMediaSource(stream) {
  if (stream?.fallbackUrl) return false
  const itag = Number(stream?.itag)
  if (!itag || itag === 18) return false
  return String(stream?.mimeType || '').startsWith('audio/mp4')
}

/// Picks the googlevideo URL that a bare `<audio>` element can actually
/// decode. Adaptive itag 140 is DASH (`ftypdash`) and WKWebView rejects it;
/// ANDROID itag 18 is progressive (`ftypmp42`, probed 2026-11-05).

export function playbackSource(stream, variant) {
  if (variant === 'webm') {
    return { url: stream.audioUrl, mimeType: stream.mimeType, itag: stream.itag }
  }
  if (variant === 'muxed' || stream.fallbackUrl) {
    return {
      url: stream.fallbackUrl || stream.audioUrl,
      mimeType: stream.fallbackMime || stream.mimeType,
      itag: stream.fallbackItag || stream.itag,
    }
  }
  return { url: stream.audioUrl, mimeType: stream.mimeType, itag: stream.itag }
}

/// SVG glyphs in WKWebView ignore the HTMLElement.hidden IDL; toggle the
/// content attribute so `[hidden] { display: none }` actually applies.
export function syncPlayPauseIcons(playEl, pauseEl, playing) {
  playEl.toggleAttribute('hidden', playing)
  pauseEl.toggleAttribute('hidden', !playing)
}

export function playPauseAriaLabel(playing) {
  return playing ? 'Pausar' : 'Tocar'
}

export const STALL_RESUME_MS = 2000
export const STALL_RESUME_LIMIT = 3

/// googlevideo 403 mid-track closes the proxy body short of Content-Length;
/// `<audio>` stays playing with no samples. Reload /audio from currentTime.
export function shouldResumeStall({ paused, ended, currentTime, duration, waitingMs, attempts }) {
  if (paused || ended) return false
  if ((attempts ?? 0) >= STALL_RESUME_LIMIT) return false
  if ((waitingMs ?? 0) < STALL_RESUME_MS) return false
  if (Number.isFinite(duration) && duration > 0 && currentTime >= duration - 0.5) return false
  return true
}

export function stallResumeSrc(audioBase, { now = 0, variantFallback = false } = {}) {
  const absolute = /^https?:/i.test(audioBase)
  const url = new URL(audioBase, 'http://ourtube.local')
  url.searchParams.set('resume', String(now))
  if (variantFallback) url.searchParams.set('variant', 'webm')
  if (absolute) return url.toString()
  return `${url.pathname}${url.search}`
}
