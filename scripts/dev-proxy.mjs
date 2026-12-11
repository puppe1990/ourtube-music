import { execFile } from 'node:child_process'
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { createServer } from 'node:http'
import { extname, join, normalize, resolve } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

import { bindYoutubeSession, sessionIsYoutubeBound } from '../src/authCookies.mjs'
import {
  parseCommand,
  parseListAccountRows,
  parseListAccounts,
  parseLyrics,
  parseLyricsBrowseId,
} from '../src/devParsers.mjs'
import { followHomeContinuations } from '../src/homeFeed.mjs'
import { overlaySyncedLyrics } from '../src/lyrics.mjs'
import { fetchSyncedLyrics } from '../src/lrclib.mjs'
import {
  PLAYER_CLIENTS,
  WEB_USER_AGENT,
  YOUTUBE_ORIGIN,
  innertubeSessionHeaders,
  mediaUserAgent,
  playerRequest,
  upstreamRequest,
  visitorDataFromHtml,
} from '../src/devUpstream.mjs'
import { createLastFmNode } from '../src/lastfmNode.mjs'
import { createOfflineNode, sanitizeVideoId } from '../src/offlineNode.mjs'
import { lastFmAuthUrlAllowed } from '../src/lastfmSign.mjs'
import { playbackSource } from '../src/playback.mjs'
import { mergeAccount } from '../src/session.mjs'

const execFileAsync = promisify(execFile)

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const PORT = Number(process.env.PORT ?? 8794)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

// `/src/*` lives outside web/ so the same module works in the Tauri build,
// where make-tauri-dist copies both trees side by side.
function resolveStatic(pathname) {
  if (pathname.startsWith('/src/')) return join(ROOT, normalize(pathname))
  return join(ROOT, 'web', normalize(pathname === '/' ? '/index.html' : pathname))
}

function serveStatic(response, filePath) {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    response.writeHead(404, { 'content-type': 'text/plain' }).end('not found')
    return
  }
  response.writeHead(200, { 'content-type': MIME[extname(filePath)] ?? 'application/octet-stream' })
  createReadStream(filePath).pipe(response)
}

async function readJson(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw ? JSON.parse(raw) : {}
}

async function proxyCommand(command, request, response) {
  let args
  try {
    args = await readJson(request)
  } catch (error) {
    response.writeHead(400, { 'content-type': 'text/plain' }).end(`invalid JSON: ${error.message}`)
    return
  }
  try {
    if (command.startsWith('lastfm_')) {
      await proxyLastFm(command, args, response)
      return
    }
    if (command.startsWith('offline_')) {
      await proxyOffline(command, args, response)
      return
    }
    if (command === 'auth_state') {
      const creds = (await credentialsForInnertube()) ?? loadCredentials()
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      if (!creds?.sapisid) {
        response.end(
          JSON.stringify({
            loggedIn: false,
            displayName: '',
            email: '',
            handle: '',
            photoUrl: '',
            accounts: [],
          }),
        )
        return
      }
      const accounts = await listGoogleAccounts(creds)
      const listed = accounts[0] ?? parseListAccounts({})
      let menu = { displayName: '', email: '', handle: '', photoUrl: '' }
      try {
        const upstream = upstreamRequest('music_account', {})
        const upstreamResponse = await fetch(upstream.url, {
          method: 'POST',
          headers: innertubeHeaders('music_account', WEB_USER_AGENT),
          body: JSON.stringify(upstream.body),
        })
        if (upstreamResponse.ok) {
          menu = parseCommand('music_account', await upstreamResponse.json())
        }
      } catch (_error) {
        // Innertube account_menu is optional; ListAccounts carries the email.
      }
      const account = mergeAccount(listed, menu, {
        displayName: creds.display_name ?? '',
        email: creds.email ?? '',
      })
      response.end(
        JSON.stringify({
          loggedIn: true,
          displayName: account.displayName,
          email: account.email,
          handle: account.handle,
          photoUrl: account.photoUrl,
          accounts,
        }),
      )
      return
    }
    if (command === 'auth_logout') {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      response.end('null')
      return
    }
    // The Google window only exists in the Tauri shell.
    if (command === 'auth_browser_login') {
      response.writeHead(501, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('o login Google só funciona na janela Tauri')
      return
    }
    if (command === 'auth_check') {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify('no_window'))
      return
    }
    if (command === 'music_audio') {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify(`/audio/${args.videoId}`))
      return
    }
    if (command === 'music_lyrics') {
      await proxyLyrics(args, response)
      return
    }
    await credentialsForInnertube()
    if (command === 'music_stream') {
      const stream = await resolvePlayerStream(args.videoId, args.variant)
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify(stream))
      return
    }
    const upstream = upstreamRequest(command, args)
    const upstreamResponse = await fetch(upstream.url, {
      method: 'POST',
      headers: innertubeHeaders(command, upstream.userAgent),
      body: JSON.stringify(upstream.body),
    })
    const payload = await upstreamResponse.text()
    if (!upstreamResponse.ok) {
      response.writeHead(upstreamResponse.status, {
        'content-type': 'application/json; charset=utf-8',
      })
      response.end(payload)
      return
    }
    // The desktop shell parses in Rust; the preview parses here so both answer
    // with the same shapes (see src/devParsers.mjs).
    let parsed = parseCommand(command, JSON.parse(payload))
    // Anonymous FEmusic_home is flaky; mirror the Rust fallback to explore.
    // Mood-chip filters stay on home — explore is a different page.
    if (command === 'music_home' && homeIsEmpty(parsed) && !args.params) {
      const explore = upstreamRequest('music_home', args)
      explore.body.browseId = 'FEmusic_explore'
      const retry = await fetch(upstream.url, {
        method: 'POST',
        headers: innertubeHeaders('music_home', WEB_USER_AGENT),
        body: JSON.stringify(explore.body),
      })
      parsed = parseCommand('music_home', await retry.json())
    }
    if (command === 'music_home') {
      parsed = await followHomeContinuations(parsed, fetchBrowseContinuation)
    }
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify(parsed))
  } catch (error) {
    response
      .writeHead(502, { 'content-type': 'text/plain' })
      .end(`upstream failed: ${error.message}`)
  }
}

// googlevideo 403s spans above ~1 MiB, so pinned downloads walk the track in
// shrinking windows. Playback streams instead (see streamMedia).
const RANGE_WINDOWS = [256 * 1024, 64 * 1024, 16 * 1024]

function parseRange(header, total) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '')
  if (!match) return { start: 0, end: total }
  const [, rawStart, rawEnd] = match
  // WKWebView probes `bytes=-1024` to size the track; a 416 made it drop the
  // source (probed 2026-11-27).
  if (rawStart === '') {
    const suffix = rawEnd === '' ? 0 : Math.min(Number(rawEnd), total)
    return suffix === 0 ? null : { start: total - suffix, end: total }
  }
  const start = Number(rawStart)
  if (start >= total) return null
  const end = rawEnd === '' ? total : Math.min(Number(rawEnd) + 1, total)
  return end <= start ? null : { start, end }
}

function appConfigDir() {
  return join(homedir(), 'Library/Application Support/com.gestaobem.ourtube-music')
}

function credentialsPath() {
  return join(appConfigDir(), 'credentials.json')
}

const lastfm = createLastFmNode({
  dir: appConfigDir(),
  openUrl: async (url) => {
    if (!lastFmAuthUrlAllowed(url)) throw new Error(`last.fm auth url rejected: ${url}`)
    await execFileAsync('open', [url])
  },
})

const offline = createOfflineNode({ dir: appConfigDir() })

function clock(seconds) {
  const value = Number(seconds) || 0
  return `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}`
}

let cachedVisitor = ''

async function loadVisitorData(videoId) {
  if (cachedVisitor) return cachedVisitor
  const embed = await fetch(`${YOUTUBE_ORIGIN}/embed/${videoId}`, {
    headers: { 'user-agent': WEB_USER_AGENT },
  })
  const html = await embed.text()
  cachedVisitor = visitorDataFromHtml(html) || ''
  return cachedVisitor
}

async function resolvePlayerStream(videoId, variant) {
  const visitorData = await loadVisitorData(videoId)
  let lastError
  for (const client of PLAYER_CLIENTS) {
    const cookies = client === 'ANDROID_VR' ? undefined : authCookies()
    const upstream = playerRequest(videoId, { client, visitorData, cookies })
    try {
      const playerResponse = await fetch(upstream.url, {
        method: 'POST',
        headers: upstream.headers,
        body: JSON.stringify(upstream.body),
      })
      if (!playerResponse.ok) {
        lastError = new Error(`player ${client} HTTP ${playerResponse.status}`)
        continue
      }
      const stream = parseCommand('music_stream', await playerResponse.json(), { variant })
      playbackSource(stream, variant || undefined)
      return stream
    } catch (error) {
      lastError = error
    }
  }
  throw lastError || new Error(`player "${videoId}" failed`)
}

async function fetchTrackBytes(videoId) {
  await credentialsForInnertube()
  const stream = await resolvePlayerStream(videoId, 'muxed')
  const source = playbackSource(stream, 'muxed')
  const bytes = await downloadMedia(source.url)
  return { stream, bytes }
}

async function proxyOffline(command, args, response) {
  try {
    let payload
    if (command === 'offline_list') payload = offline.view()
    else if (command === 'offline_save') {
      sanitizeVideoId(args.videoId)
      if (offline.has(args.videoId)) payload = offline.get(args.videoId)
      else {
        const { stream, bytes } = await fetchTrackBytes(args.videoId)
        payload = offline.put(
          {
            videoId: args.videoId,
            title: args.title || stream.title,
            artist: args.artist || stream.author,
            album: args.album || '',
            duration: args.duration || clock(stream.duration),
            thumbnail: args.thumbnail || '',
            browseId: args.browseId || '',
            playlistId: args.playlistId || '',
            mimeType: stream.mimeType || 'audio/mp4',
          },
          bytes,
        )
      }
    } else if (command === 'offline_remove') {
      sanitizeVideoId(args.videoId)
      payload = { removed: offline.remove(args.videoId) }
    } else if (command === 'offline_remove_album') {
      payload = { removed: offline.removeAlbum(args.browseId) }
    } else {
      throw new Error(`unknown offline command ${command}`)
    }
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify(payload))
  } catch (error) {
    response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
    response.end(error.message)
  }
}

async function proxyLastFm(command, args, response) {
  try {
    let payload
    if (command === 'lastfm_state') payload = lastfm.state()
    else if (command === 'lastfm_login') payload = await lastfm.login()
    else if (command === 'lastfm_complete') payload = await lastfm.complete()
    else if (command === 'lastfm_logout') payload = await lastfm.logout()
    else if (command === 'lastfm_now_playing') payload = await lastfm.updateNowPlaying(args)
    else if (command === 'lastfm_scrobble') payload = await lastfm.scrobble(args)
    else {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      response.end(`unknown last.fm command: ${command}`)
      return
    }
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify(payload))
  } catch (error) {
    response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
    response.end(error.message)
  }
}

function loadCredentials() {
  try {
    return JSON.parse(readFileSync(credentialsPath(), 'utf8'))
  } catch (_error) {
    return null
  }
}

function saveCredentials(creds) {
  writeFileSync(credentialsPath(), `${JSON.stringify(creds, null, 2)}\n`, { mode: 0o600 })
}

let bindPromise

async function credentialsForInnertube() {
  const creds = loadCredentials()
  if (!creds?.sapisid) return creds
  if (sessionIsYoutubeBound(creds)) return creds
  if (!bindPromise) {
    bindPromise = bindYoutubeSession(creds)
      .then((next) => {
        saveCredentials(next)
        return next
      })
      .catch((error) => {
        bindPromise = null
        console.error(`youtube SetSID failed: ${error.message}`)
        return creds
      })
  }
  return bindPromise
}

async function listGoogleAccounts(creds) {
  if (!creds?.identity_cookies) return []
  try {
    const response = await fetch(
      'https://accounts.google.com/ListAccounts?gpsia=1&source=ogb&json=standard',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: 'https://ogs.google.com',
          referer: 'https://ogs.google.com/',
          cookie: creds.identity_cookies,
          'user-agent': WEB_USER_AGENT,
        },
        body: 'gpsia=1&source=ogb&json=standard',
      },
    )
    if (!response.ok) return []
    return parseListAccountRows(await response.json())
  } catch (_error) {
    return []
  }
}

function authCookies() {
  return loadCredentials()?.cookies ?? ''
}

async function proxyLyrics(args, response) {
  await credentialsForInnertube()
  const empty = { lines: [], cues: [], source: '', message: 'Letra não disponível' }
  let lyrics = empty
  const next = upstreamRequest('music_queue', { videoId: args.videoId })
  const nextResponse = await fetch(next.url, {
    method: 'POST',
    headers: innertubeHeaders('music_queue', next.userAgent),
    body: JSON.stringify(next.body),
  })
  const nextPayload = await nextResponse.json()
  const browseId = parseLyricsBrowseId(nextPayload)
  if (browseId) {
    const browse = upstreamRequest('music_browse', { browseId })
    const browseResponse = await fetch(browse.url, {
      method: 'POST',
      headers: innertubeHeaders('music_browse', browse.userAgent),
      body: JSON.stringify(browse.body),
    })
    lyrics = parseLyrics(await browseResponse.json())
  }
  const lrc = await fetchSyncedLyrics({
    track: args.title,
    artist: args.artist,
    durationSec: args.durationSec,
  })
  if (lrc) lyrics = overlaySyncedLyrics(lyrics, lrc)
  response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(lyrics))
}

function innertubeHeaders(command, userAgent) {
  const creds = loadCredentials()
  return innertubeSessionHeaders({
    command,
    userAgent,
    cookies: creds?.cookies ?? '',
    sapisid: creds?.sapisid ?? '',
    timestamp: Math.floor(Date.now() / 1000),
  })
}

function homeIsEmpty(feed) {
  return !Array.isArray(feed?.shelves) || feed.shelves.length === 0
}

async function fetchBrowseContinuation(token) {
  const upstream = upstreamRequest('music_browse', { continuation: token })
  const retry = await fetch(upstream.url, {
    method: 'POST',
    headers: innertubeHeaders('music_browse', WEB_USER_AGENT),
    body: JSON.stringify(upstream.body),
  })
  if (!retry.ok) return { shelves: [], continuation: '' }
  return parseCommand('music_browse', await retry.json())
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function downloadMedia(url) {
  const chunks = []
  let offset = 0
  let stalls = 0
  for (;;) {
    await sleep(120)
    let response
    for (const size of RANGE_WINDOWS) {
      const candidate = await fetch(url, {
        headers: {
          'user-agent': mediaUserAgent(url),
          range: `bytes=${offset}-${offset + size - 1}`,
        },
      })
      debugMedia(`${offset} window=${size} status=${candidate.status}`)
      if (candidate.status !== 403) {
        response = candidate
        break
      }
      response = candidate
    }
    if (!response?.ok && response?.status === 403 && stalls < 4) {
      stalls += 1
      await sleep(800 * stalls)
      continue
    }
    if (!response || !response.ok) throw new Error(`media HTTP ${response?.status ?? 0}`)
    stalls = 0
    const total = Number(/\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1] ?? 0)
    const chunk = Buffer.from(await response.arrayBuffer())
    if (chunk.length === 0) break
    chunks.push(chunk)
    offset += chunk.length
    if (total && offset >= total) break
  }
  return Buffer.concat(chunks)
}

function debugMedia(message) {
  if (process.env.OURTUBE_DEBUG) console.log(`[media] ${message}`)
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// Buffering the whole track left `<audio>` silent for 15–26 s on a cold play
// (probed 2026-11-27). Forward each CDN window as it arrives instead.
// A 1 MiB window then 403 closed the body short of Content-Length and the
// dock kept running silent; stay on 256/64/16 KiB and refresh the signed URL.
async function streamMedia(url, rangeHeader, response, mime, refreshUrl) {
  let mediaUrl = url
  let start = 0
  let end = null
  const suffix = /^bytes=-(\d+)$/.exec(rangeHeader ?? '')
  if (suffix) {
    const total = await mediaTotal(mediaUrl)
    if (!total) throw new Error('media has no size')
    start = Math.max(total - Number(suffix[1]), 0)
    end = total - 1
  } else {
    const closed = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader ?? '')
    if (closed) {
      start = Number(closed[1])
      end = closed[2] === '' ? null : Number(closed[2])
    }
  }
  const sizeIndex = { value: 0 }
  const first = await openSizedWindow(mediaUrl, start, start + RANGE_WINDOWS[0] - 1, sizeIndex)
  if (!first?.ok) throw new Error(`media returned HTTP ${first?.status ?? 0}`)
  const total = contentTotal(first.headers.get('content-range'))
  if (!total) throw new Error('media has no size')
  end = Math.min(end ?? total - 1, total - 1)
  const partial = start !== 0 || end + 1 < total
  response.writeHead(partial ? 206 : 200, {
    'content-type': mime,
    'accept-ranges': 'bytes',
    'content-range': `bytes ${start}-${end}/${total}`,
    'content-length': end - start + 1,
    'cache-control': 'no-store',
  })
  let offset = start + (await pipeWindow(first, response))
  let refreshes = 0
  while (offset <= end) {
    let next = await openSizedWindow(mediaUrl, offset, end, sizeIndex)
    while (!next && refreshes < 4) {
      refreshes += 1
      await delay(800 * refreshes)
      mediaUrl = (await refreshUrl()) || mediaUrl
      next = await openSizedWindow(mediaUrl, offset, end, sizeIndex)
    }
    if (!next?.ok) break
    const copied = await pipeWindow(next, response)
    if (copied === 0) break
    offset += copied
    refreshes = 0
    if (offset <= end) await delay(120)
  }
  response.end()
}

function windowMatchesOffset(offset, contentRange) {
  const start = Number(/^bytes (\d+)-/.exec(contentRange ?? '')?.[1])
  if (Number.isFinite(start)) return start === offset
  return offset === 0
}

async function openSizedWindow(
  url,
  start,
  end = start + RANGE_WINDOWS[0] - 1,
  sizeIndex = { value: 0 },
) {
  while (sizeIndex.value < RANGE_WINDOWS.length) {
    const size = RANGE_WINDOWS[sizeIndex.value]
    const windowEnd = Math.min(start + size - 1, end)
    const next = await openWindow(url, start, windowEnd)
    const aligned = next.ok && windowMatchesOffset(start, next.headers.get('content-range'))
    if (aligned) return next
    if (next.status !== 403 && !next.ok) return null
    sizeIndex.value += 1
  }
  return null
}

async function openWindow(url, start, end) {
  return fetch(url, {
    headers: { 'user-agent': mediaUserAgent(url), range: `bytes=${start}-${end}` },
  })
}

async function mediaTotal(url) {
  const probe = await fetch(url, {
    headers: { 'user-agent': mediaUserAgent(url), range: 'bytes=0-0' },
  })
  return contentTotal(probe.headers.get('content-range'))
}

function contentTotal(contentRange) {
  return Number(/\/(\d+)$/.exec(contentRange ?? '')?.[1] ?? 0) || 0
}

async function pipeWindow(upstream, response) {
  if (!upstream.body) return 0
  let written = 0
  for await (const chunk of upstream.body) {
    response.write(chunk)
    written += chunk.length
  }
  return written
}

async function resolveMediaSource(videoId, variant) {
  const stream = await resolvePlayerStream(videoId, variant)
  return playbackSource(stream, variant || undefined)
}

async function proxyAudio(videoId, variant, request, response) {
  try {
    const disk = offline.readMedia(videoId)
    if (disk) {
      const slice = parseRange(request.headers.range, disk.bytes.length)
      if (!slice) {
        response.writeHead(416, { 'content-type': 'text/plain' }).end('range not satisfiable')
        return
      }
      const body = disk.bytes.subarray(slice.start, slice.end)
      const partial = slice.start !== 0 || slice.end !== disk.bytes.length
      response.writeHead(partial ? 206 : 200, {
        'content-type': disk.mime,
        'accept-ranges': 'bytes',
        'content-range': `bytes ${slice.start}-${slice.end - 1}/${disk.bytes.length}`,
        'content-length': body.length,
        'cache-control': 'no-store',
      })
      response.end(body)
      return
    }
    const source = await resolveMediaSource(videoId, variant)
    await streamMedia(source.url, request.headers.range, response, source.mimeType, async () => {
      const fresh = await resolveMediaSource(videoId, variant)
      return fresh.url
    })
  } catch (error) {
    if (response.headersSent) response.end()
    else
      response
        .writeHead(502, { 'content-type': 'text/plain' })
        .end(`audio failed: ${error.message}`)
  }
}

createServer(async (request, response) => {
  const url = new URL(request.url, `http://127.0.0.1:${PORT}`)
  if (request.method === 'POST' && url.pathname.startsWith('/innertube/')) {
    await proxyCommand(url.pathname.replace('/innertube/', ''), request, response)
    return
  }
  if (request.method === 'GET' && url.pathname.startsWith('/audio/')) {
    await proxyAudio(
      url.pathname.slice('/audio/'.length),
      url.searchParams.get('variant') ?? '',
      request,
      response,
    )
    return
  }
  serveStatic(response, resolveStatic(url.pathname))
}).listen(PORT, '127.0.0.1', () => {
  console.log(`OurTube Music preview: http://127.0.0.1:${PORT}`)
})
