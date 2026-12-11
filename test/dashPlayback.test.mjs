import { faker } from '@faker-js/faker'
import assert from 'node:assert/strict'
import test from 'node:test'

import { attachDashAudio, takeCompleteBoxes } from '../src/dashPlayback.mjs'

faker.seed(140)

function box(type, payload = new Uint8Array(0)) {
  const size = 8 + payload.length
  const bytes = new Uint8Array(size)
  new DataView(bytes.buffer).setUint32(0, size)
  bytes.set(
    Array.from(type).map((ch) => ch.charCodeAt(0)),
    4,
  )
  bytes.set(payload, 8)
  return bytes
}

function concat(...parts) {
  const length = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

test('takeCompleteBoxes keeps a partial ISO-BMFF box in rest', () => {
  const ftyp = box('ftyp', new Uint8Array([1, 2, 3, 4]))
  const partial = box('moov', new Uint8Array(16)).subarray(0, 10)
  const { complete, rest } = takeCompleteBoxes(concat(ftyp, partial))
  assert.deepEqual(complete, ftyp)
  assert.deepEqual(rest, partial)
})

test('attachDashAudio feeds fMP4 fragments to a MediaSource instead of audio.src', async () => {
  const ftyp = box('ftyp', new Uint8Array(8))
  const moof = box('moof', new Uint8Array(4))
  const chunks = []
  let ended = false
  const sourceBuffer = {
    appendBuffer(buffer) {
      chunks.push(new Uint8Array(buffer))
      queueMicrotask(() => this.onupdateend?.())
    },
    addEventListener(type, fn) {
      if (type === 'updateend') this.onupdateend = fn
    },
  }
  const MediaSource = class {
    static isTypeSupported(mime) {
      return mime.includes('mp4a.40.2')
    }
    addSourceBuffer() {
      return sourceBuffer
    }
    endOfStream() {
      ended = true
    }
    addEventListener(type, fn) {
      if (type === 'sourceopen') queueMicrotask(fn)
    }
  }
  const audio = { src: '' }
  const url = faker.internet.url()
  globalThis.URL = globalThis.URL ?? class {}
  globalThis.URL.createObjectURL = () => 'blob:dash'
  await attachDashAudio(audio, url, {
    MediaSource,
    fetch: async (requested) => {
      assert.equal(requested, url)
      return {
        ok: true,
        body: {
          getReader() {
            let sent = false
            return {
              async read() {
                if (sent) return { done: true, value: undefined }
                sent = true
                return { done: false, value: concat(ftyp, moof) }
              },
            }
          },
        },
      }
    },
  })
  assert.equal(audio.src, 'blob:dash')
  assert.equal(ended, true)
  assert.equal(chunks.length, 1)
  assert.deepEqual(chunks[0], concat(ftyp, moof))
})
