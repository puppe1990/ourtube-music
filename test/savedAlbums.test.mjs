import { faker } from '@faker-js/faker'
import assert from 'node:assert/strict'
import test from 'node:test'

import { isAlbumSaved, readSavedAlbums, toggleSavedAlbum } from '../src/savedAlbums.mjs'

faker.seed(20261211)

function album(overrides = {}) {
  return {
    browseId: `MPREb_${faker.string.alphanumeric(12)}`,
    title: faker.music.album(),
    artist: faker.music.artist(),
    thumbnail: faker.image.url(),
    playlistId: `OLAK5uy_${faker.string.alphanumeric(12)}`,
    ...overrides,
  }
}

test('toggleSavedAlbum adds an album and reports the new state', () => {
  const record = album()

  const added = toggleSavedAlbum([], record)

  assert.deepEqual(added, [record])
  assert.equal(isAlbumSaved(added, record.browseId), true)
})

test('toggleSavedAlbum removes an album that is already saved', () => {
  const first = album()
  const second = album()

  const removed = toggleSavedAlbum([first, second], first.browseId)

  assert.deepEqual(removed, [second])
  assert.equal(isAlbumSaved(removed, first.browseId), false)
})

test('toggleSavedAlbum puts the newest album first and ignores a missing id', () => {
  const older = album()
  const newer = album()

  const saved = toggleSavedAlbum(toggleSavedAlbum([], older), newer)

  assert.deepEqual(
    saved.map((item) => item.browseId),
    [newer.browseId, older.browseId],
  )
  assert.deepEqual(toggleSavedAlbum(saved, { title: faker.music.album() }), saved)
})

test('readSavedAlbums tolerates missing or corrupted storage', () => {
  assert.deepEqual(readSavedAlbums(null), [])
  assert.deepEqual(readSavedAlbums('not json'), [])
  assert.deepEqual(readSavedAlbums('{"a":1}'), [])

  const record = album()
  assert.deepEqual(readSavedAlbums(JSON.stringify([record])), [record])
})
