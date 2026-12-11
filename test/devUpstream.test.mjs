import { faker } from '@faker-js/faker'
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ANDROID_USER_AGENT,
  PLAYER_CLIENTS,
  VR_USER_AGENT,
  WEB_USER_AGENT,
  YOUTUBE_ORIGIN,
  attachesCookies,
  innertubeSessionHeaders,
  mediaUserAgent,
  playerRequest,
  signsWithSapisid,
  upstreamRequest,
  visitorDataFromHtml,
} from '../src/devUpstream.mjs'

faker.seed(11)

test('search posts the query with the WEB_REMIX context', () => {
  const query = faker.music.songName()

  const request = upstreamRequest('music_search', { query })

  assert.equal(request.endpoint, '/youtubei/v1/search')
  assert.equal(request.body.query, query)
  assert.equal(request.body.context.client.clientName, 'WEB_REMIX')
})

test('search posts filter params on the innertube body', () => {
  const query = faker.music.songName()
  const params = faker.string.alphanumeric(24)

  const request = upstreamRequest('music_search', { query, params })

  assert.equal(request.body.query, query)
  assert.equal(request.body.params, params)
})

test('home browses the music home feed', () => {
  const request = upstreamRequest('music_home', {})

  assert.equal(request.endpoint, '/youtubei/v1/browse')
  assert.equal(request.body.browseId, 'FEmusic_home')
  assert.equal(request.body.context.client.hl, 'pt')
  assert.equal(request.body.context.client.gl, 'BR')
})

test('browse posts an arbitrary music browse id', () => {
  const browseId = `FE${faker.string.alphanumeric(12)}`

  const request = upstreamRequest('music_browse', { browseId })

  assert.equal(request.endpoint, '/youtubei/v1/browse')
  assert.equal(request.body.browseId, browseId)
  assert.equal(request.body.context.client.clientName, 'WEB_REMIX')
})

test('queue can ask for a playlist mix', () => {
  const playlistId = `RDCLAK5uy_${faker.string.alphanumeric(12)}`

  const request = upstreamRequest('music_queue', { playlistId })

  assert.equal(request.endpoint, '/youtubei/v1/next')
  assert.equal(request.body.playlistId, playlistId)
})

test('queue reads the watch-next panel', () => {
  const videoId = faker.string.alphanumeric(11)

  const request = upstreamRequest('music_queue', { videoId })

  assert.equal(request.endpoint, '/youtubei/v1/next')
  assert.equal(request.body.videoId, videoId)
})

test('stream starts with ANDROID_VR (itag 18 muxed with ratebypass)', () => {
  const videoId = faker.string.alphanumeric(11)

  const request = upstreamRequest('music_stream', { videoId })
  const client = request.body.context.client

  assert.equal(request.endpoint, '/youtubei/v1/player')
  assert.equal(request.url, `${YOUTUBE_ORIGIN}/youtubei/v1/player?prettyPrint=false`)
  assert.equal(client.clientName, 'ANDROID_VR')
  assert.equal(client.clientVersion, '1.65.10')
  assert.equal(client.osVersion, '12L')
  assert.equal(client.deviceMake, 'Oculus')
  assert.equal(client.androidSdkVersion, 32)
  assert.equal(client.userAgent, VR_USER_AGENT)
  assert.equal(request.body.contentCheckOk, true)
  assert.equal(request.userAgent, VR_USER_AGENT)
})

test('player clients try VR then ANDROID then IOS', () => {
  assert.deepEqual(PLAYER_CLIENTS, ['ANDROID_VR', 'ANDROID', 'IOS'])
})

test('ANDROID_VR player request posts to www.youtube.com with visitorData', () => {
  const videoId = faker.string.alphanumeric(11)
  const visitorData = `Cg${faker.string.alphanumeric(80)}`

  const request = playerRequest(videoId, { client: 'ANDROID_VR', visitorData })

  assert.equal(request.url.startsWith(`${YOUTUBE_ORIGIN}/youtubei/v1/player`), true)
  assert.equal(request.body.context.client.visitorData, visitorData)
  assert.equal(request.headers['x-youtube-client-name'], '28')
  assert.equal(request.headers['x-youtube-client-version'], '1.65.10')
  assert.equal(request.headers['x-goog-visitor-id'], visitorData)
  assert.equal(request.headers.origin, YOUTUBE_ORIGIN)
  assert.equal(request.headers.cookie, undefined)
})

test('ANDROID player request still uses music.youtube.com cookies', () => {
  const videoId = faker.string.alphanumeric(11)
  const cookies = `SAPISID=${faker.string.alphanumeric(24)}`

  const request = playerRequest(videoId, { client: 'ANDROID', cookies })

  assert.match(request.url, /^https:\/\/music\.youtube\.com\/youtubei\/v1\/player/)
  assert.equal(request.body.context.client.clientName, 'ANDROID')
  assert.equal(request.headers.cookie, cookies)
  assert.equal(request.headers.authorization, undefined)
})

test('visitorDataFromHtml reads ytcfg VISITOR_DATA and ignores the short cookie', () => {
  const visitorData = `Cg${faker.string.alphanumeric(80)}`
  const html = `<script>ytcfg.set({"VISITOR_DATA":"${visitorData}"});</script> VISITOR_INFO1_LIVE=abcdefghijk`

  assert.equal(visitorDataFromHtml(html), visitorData)
  assert.equal(visitorDataFromHtml('VISITOR_INFO1_LIVE=abcdefghijk; "visitorData":"short"'), null)
})

test('mediaUserAgent follows the googlevideo client flag', () => {
  assert.equal(
    mediaUserAgent('https://googlevideo.com/videoplayback?c=ANDROID_VR&itag=18'),
    VR_USER_AGENT,
  )
  assert.equal(
    mediaUserAgent('https://googlevideo.com/videoplayback?c=ANDROID&itag=140'),
    ANDROID_USER_AGENT,
  )
})

test('suggestions, guide and account hit their captured paths', () => {
  assert.equal(
    upstreamRequest('music_suggestions', { input: 'x' }).endpoint,
    '/youtubei/v1/music/get_search_suggestions',
  )
  assert.equal(upstreamRequest('music_guide', {}).endpoint, '/youtubei/v1/guide')
  assert.equal(upstreamRequest('music_account', {}).endpoint, '/youtubei/v1/account/account_menu')
})

test('ANDROID_VR /player skips cookies and WEB SAPISIDHASH', () => {
  // VR + the music jar is LOGIN_REQUIRED even with visitorData (probed 11/12/2026).
  const sapisid = faker.string.alphanumeric(24)
  const cookies = `SAPISID=${sapisid}; SID=${faker.string.alphanumeric(16)}`

  assert.equal(signsWithSapisid('music_stream'), false)
  assert.equal(attachesCookies('ANDROID_VR'), false)
  assert.equal(attachesCookies('ANDROID'), true)
  const headers = innertubeSessionHeaders({
    command: 'music_stream',
    userAgent: VR_USER_AGENT,
    cookies,
    sapisid,
    timestamp: 1_700_000_000,
  })

  assert.equal(headers.cookie, undefined)
  assert.equal(headers.authorization, undefined)
  assert.equal(headers['user-agent'], VR_USER_AGENT)
})

test('WEB_REMIX browse still signs with SAPISIDHASH', () => {
  const sapisid = faker.string.alphanumeric(24)
  const cookies = `SAPISID=${sapisid}; SID=${faker.string.alphanumeric(16)}`

  assert.equal(signsWithSapisid('music_home'), true)
  const headers = innertubeSessionHeaders({
    command: 'music_home',
    userAgent: WEB_USER_AGENT,
    cookies,
    sapisid,
    timestamp: 1_700_000_000,
  })

  assert.equal(headers.cookie, cookies)
  assert.match(headers.authorization, /^SAPISIDHASH 1700000000_/)
  assert.equal(headers['x-goog-authuser'], '0')
})

test('unknown commands are rejected with the command name', () => {
  const command = `music_${faker.lorem.word()}`

  assert.throws(() => upstreamRequest(command, {}), new RegExp(command))
})
