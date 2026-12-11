import { faker } from '@faker-js/faker'
import assert from 'node:assert/strict'
import test from 'node:test'

import { readFileSync } from 'node:fs'

import {
  needsMediaSource,
  playPauseAriaLabel,
  playbackSource,
  shouldResumeStall,
  stallResumeSrc,
  syncPlayPauseIcons,
} from '../src/playback.mjs'

faker.seed(18)

function stream(overrides = {}) {
  return {
    audioUrl: faker.internet.url(),
    mimeType: 'audio/mp4; codecs="mp4a.40.2"',
    itag: 140,
    bitrate: 131000,
    fallbackUrl: faker.internet.url(),
    fallbackMime: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
    fallbackItag: 18,
    ...overrides,
  }
}

test('playback prefers progressive muxed MP4 so <audio> can decode it', () => {
  // Adaptive itag 140 is ftypdash; WKWebView rejects it. itag 18 is ftypmp42.
  const item = stream()

  const source = playbackSource(item)

  assert.equal(source.url, item.fallbackUrl)
  assert.equal(source.mimeType, item.fallbackMime)
  assert.equal(source.itag, 18)
})

test('playback keeps the Opus stream when the caller asks for webm', () => {
  const item = stream()

  const source = playbackSource(item, 'webm')

  assert.equal(source.url, item.audioUrl)
  assert.equal(source.mimeType, item.mimeType)
  assert.equal(source.itag, 140)
})

test('playback falls back to adaptive audio when there is no muxed format', () => {
  const item = stream({ fallbackUrl: '', fallbackMime: '', fallbackItag: 0 })

  const source = playbackSource(item)

  assert.equal(source.url, item.audioUrl)
  assert.equal(source.itag, 140)
})

test('needsMediaSource is true for DASH AAC when muxed itag 18 is gone', () => {
  // ANDROID /player for NEED2FEEL (FIUnR279sXg, probed 2026-12-10) ships
  // formats=[] and itag 140 ftypdash. WKWebView <audio src> advances
  // currentTime with no samples; MSE can append the fMP4 fragments.
  assert.equal(
    needsMediaSource(stream({ fallbackUrl: '', fallbackMime: '', fallbackItag: 0 })),
    true,
  )
  assert.equal(needsMediaSource(stream()), false)
})

test('needsMediaSource leaves muxed itag 18 and a disk m4a stub on audio.src', () => {
  assert.equal(
    needsMediaSource(
      stream({
        itag: 18,
        mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
        fallbackUrl: '',
        fallbackItag: 0,
      }),
    ),
    false,
  )
  assert.equal(needsMediaSource({ mimeType: 'audio/mp4' }), false)
})

function attributeBag(hidden = false) {
  const attrs = new Set()
  if (hidden) attrs.add('hidden')
  return {
    toggleAttribute(name, force) {
      if (force) attrs.add(name)
      else attrs.delete(name)
    },
    hasAttribute(name) {
      return attrs.has(name)
    },
  }
}

test('syncPlayPauseIcons hides play via the hidden attribute while audio is playing', () => {
  // SVGElement has no HTMLElement.hidden IDL; WKWebView ignores svg.hidden = true.
  const playEl = attributeBag()
  const pauseEl = attributeBag(true)

  syncPlayPauseIcons(playEl, pauseEl, true)

  assert.equal(playEl.hasAttribute('hidden'), true)
  assert.equal(pauseEl.hasAttribute('hidden'), false)
})

test('syncPlayPauseIcons restores the play glyph when audio is paused', () => {
  const playEl = attributeBag(true)
  const pauseEl = attributeBag()

  syncPlayPauseIcons(playEl, pauseEl, false)

  assert.equal(playEl.hasAttribute('hidden'), false)
  assert.equal(pauseEl.hasAttribute('hidden'), true)
})

test('playPauseAriaLabel names the action the dock button will perform', () => {
  assert.equal(playPauseAriaLabel(true), 'Pausar')
  assert.equal(playPauseAriaLabel(false), 'Tocar')
})

test('shouldResumeStall reloads when the stream is playing but starved', () => {
  assert.equal(
    shouldResumeStall({
      paused: false,
      ended: false,
      currentTime: 42,
      duration: 180,
      waitingMs: 2000,
      attempts: 0,
    }),
    true,
  )
})

test('shouldResumeStall leaves a paused, ended or exhausted stall alone', () => {
  const starved = {
    paused: false,
    ended: false,
    currentTime: 42,
    duration: 180,
    waitingMs: 2000,
    attempts: 0,
  }
  assert.equal(shouldResumeStall({ ...starved, paused: true }), false)
  assert.equal(shouldResumeStall({ ...starved, ended: true }), false)
  assert.equal(shouldResumeStall({ ...starved, waitingMs: 500 }), false)
  assert.equal(shouldResumeStall({ ...starved, attempts: 3 }), false)
  assert.equal(shouldResumeStall({ ...starved, currentTime: 179.8 }), false)
})

test('stallResumeSrc cache-busts /audio so the proxy fetches a fresh googlevideo URL', () => {
  const now = faker.number.int({ min: 1_700_000_000_000, max: 1_800_000_000_000 })
  const videoId = faker.string.alphanumeric(11)
  assert.equal(
    stallResumeSrc(`http://127.0.0.1:4312/audio/${videoId}`, { now }),
    `http://127.0.0.1:4312/audio/${videoId}?resume=${now}`,
  )
  assert.equal(
    stallResumeSrc(`/audio/${videoId}`, { now, variantFallback: true }),
    `/audio/${videoId}?resume=${now}&variant=webm`,
  )
})

test('the dock reloads /audio when the stream stalls mid-track', () => {
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  assert.match(app, /addEventListener\('waiting'/)
  assert.match(app, /addEventListener\('stalled'/)
  assert.match(app, /shouldResumeStall/)
  assert.match(app, /stallResumeSrc/)
})

test('the dock uses MediaSource when ANDROID ships DASH AAC without itag 18', () => {
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  assert.match(app, /needsMediaSource/)
  assert.match(app, /attachDashAudio/)
})
