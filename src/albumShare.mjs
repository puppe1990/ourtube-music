const MUSIC_ORIGIN = 'https://music.youtube.com'

function clean(value) {
  return String(value ?? '').trim()
}

export function albumShareUrl({ browseId, playlistId } = {}) {
  const album = clean(browseId)
  if (album) return `${MUSIC_ORIGIN}/browse/${encodeURIComponent(album)}`
  const list = clean(playlistId)
  if (list) return `${MUSIC_ORIGIN}/playlist?list=${encodeURIComponent(list)}`
  return ''
}
