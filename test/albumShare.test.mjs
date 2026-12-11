import { faker } from '@faker-js/faker'
import assert from 'node:assert/strict'
import test from 'node:test'

import { albumShareUrl } from '../src/albumShare.mjs'

faker.seed(20261211)

test('albumShareUrl points at the YouTube Music album browse page', () => {
  const browseId = `MPREb_${faker.string.alphanumeric(12)}`

  assert.equal(albumShareUrl({ browseId }), `https://music.youtube.com/browse/${browseId}`)
})

test('albumShareUrl falls back to the album playlist when browseId is missing', () => {
  const playlistId = `OLAK5uy_${faker.string.alphanumeric(12)}`

  assert.equal(
    albumShareUrl({ playlistId }),
    `https://music.youtube.com/playlist?list=${playlistId}`,
  )
})

test('albumShareUrl prefers browseId over playlistId and ignores blanks', () => {
  const browseId = `MPREb_${faker.string.alphanumeric(12)}`
  const playlistId = `OLAK5uy_${faker.string.alphanumeric(12)}`

  assert.equal(
    albumShareUrl({ browseId, playlistId }),
    `https://music.youtube.com/browse/${browseId}`,
  )
  assert.equal(albumShareUrl({}), '')
  assert.equal(albumShareUrl({ browseId: '  ', playlistId: '' }), '')
})
