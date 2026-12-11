import { albumShareUrl } from './albumShare.mjs'
import { isAlbumBrowseId } from './guide.mjs'

const ICON_PLUS =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M12 5v14M5 12h14"></path></svg>'
const ICON_CHECK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-9"></path></svg>'
const ICON_SHARE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="2.2"></circle><circle cx="6" cy="12" r="2.2"></circle><circle cx="18" cy="19" r="2.2"></circle><path d="M8 12.8l8 5.2M16 6l-8 5.2"></path></svg>'

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function albumSaveButton(browseId, saved) {
  const id = String(browseId ?? '')
  if (!isAlbumBrowseId(id)) return ''
  const label = saved ? 'Salvo' : 'Salvar'
  const pressed = saved ? 'true' : 'false'
  const icon = saved ? ICON_CHECK : ICON_PLUS
  return `<button class="album-chip album-library" type="button" data-save-album="${escapeHtml(id)}" data-saved="${pressed}" aria-pressed="${pressed}" aria-label="${label}">${icon}<span>${label}</span></button>`
}

export function albumShareButton({ browseId, playlistId } = {}) {
  const url = albumShareUrl({ browseId, playlistId })
  if (!url) return ''
  const id = String(browseId ?? '').trim()
  const idAttr = id ? ` data-share-album="${escapeHtml(id)}"` : ''
  return `<button class="album-chip album-share" type="button"${idAttr} data-share-url="${escapeHtml(url)}" aria-label="Compartilhar">${ICON_SHARE}<span>Compartilhar</span></button>`
}

export function albumActionButtons({ browseId, playlistId, saved } = {}) {
  return `${albumSaveButton(browseId, saved)}${albumShareButton({ browseId, playlistId })}`
}
