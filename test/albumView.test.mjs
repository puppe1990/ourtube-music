import { faker } from '@faker-js/faker'
import assert from 'node:assert/strict'
import test from 'node:test'

import { albumShareUrl } from '../src/albumShare.mjs'
import { albumActionButtons, albumSaveButton, albumShareButton } from '../src/albumView.mjs'

faker.seed(20261211)

test('albumSaveButton labels the idle and saved library states', () => {
  const browseId = `MPREb_${faker.string.alphanumeric(12)}`
  const idle = albumSaveButton(browseId, false)
  const saved = albumSaveButton(browseId, true)

  assert.match(idle, new RegExp(`data-save-album="${browseId}"`))
  assert.match(idle, /aria-label="Salvar"/)
  assert.match(idle, />Salvar</)
  assert.match(idle, /aria-pressed="false"/)
  assert.match(saved, /aria-label="Salvo"/)
  assert.match(saved, />Salvo</)
  assert.match(saved, /data-saved="true"/)
  assert.match(saved, /aria-pressed="true"/)
})

test('albumSaveButton stays off artist pages and empty ids', () => {
  assert.equal(albumSaveButton('', false), '')
  assert.equal(albumSaveButton(`UC${faker.string.alphanumeric(22)}`, false), '')
})

test('albumShareButton copies the YouTube Music album url', () => {
  const browseId = `MPREb_${faker.string.alphanumeric(12)}`
  const playlistId = `OLAK5uy_${faker.string.alphanumeric(12)}`
  const url = albumShareUrl({ browseId, playlistId })
  const html = albumShareButton({ browseId, playlistId })

  assert.match(html, new RegExp(`data-share-album="${browseId}"`))
  assert.match(html, new RegExp(`data-share-url="${url.replaceAll('/', '\\/')}"`))
  assert.match(html, /aria-label="Compartilhar"/)
  assert.match(html, />Compartilhar</)
})

test('albumShareButton hides when there is nothing to copy', () => {
  assert.equal(albumShareButton({}), '')
  assert.equal(albumShareButton({ browseId: '  ' }), '')
})

test('albumActionButtons places Salvar and Compartilhar before the caller adds Baixar', () => {
  const browseId = `MPREb_${faker.string.alphanumeric(12)}`
  const html = albumActionButtons({ browseId, saved: false })

  assert.match(html, /data-save-album=/)
  assert.match(html, /data-share-album=/)
  assert.doesNotMatch(html, /data-offline-album=/)
  assert.ok(html.indexOf('data-save-album') < html.indexOf('data-share-album'))
})
