export function readSavedAlbums(raw) {
  if (typeof raw !== 'string') return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch (_error) {
    return []
  }
}

export function isAlbumSaved(albums, browseId) {
  return albums.some((album) => album.browseId === browseId)
}

export function toggleSavedAlbum(albums, albumOrId) {
  const album = typeof albumOrId === 'string' ? { browseId: albumOrId } : albumOrId
  if (!album?.browseId) return albums
  if (isAlbumSaved(albums, album.browseId)) {
    return albums.filter((item) => item.browseId !== album.browseId)
  }
  return [album, ...albums]
}
