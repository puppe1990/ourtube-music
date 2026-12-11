import { createHash } from 'node:crypto'

const BASE_URL = 'https://music.youtube.com'
const MUSIC_ORIGIN = 'https://music.youtube.com'
export const YOUTUBE_ORIGIN = 'https://www.youtube.com'
export const PLAYER_CLIENTS = ['ANDROID_VR', 'ANDROID', 'IOS']

const ROUTES = {
  music_home: { endpoint: '/youtubei/v1/browse', params: { browseId: 'FEmusic_home' } },
  music_search: { endpoint: '/youtubei/v1/search', params: {} },
  music_queue: { endpoint: '/youtubei/v1/next', params: {} },
  music_stream: { endpoint: '/youtubei/v1/player', params: {} },
  music_suggestions: { endpoint: '/youtubei/v1/music/get_search_suggestions', params: {} },
  music_guide: { endpoint: '/youtubei/v1/guide', params: {} },
  music_browse: { endpoint: '/youtubei/v1/browse', params: {} },
  music_account: { endpoint: '/youtubei/v1/account/account_menu', params: {} },
}

export const WEB_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36'

// ANDROID /player is the kids/age-gate fallback. ANDROID_VR 1.65.10 still
// ships muxed itag 18 with ratebypass=yes (probed 2026-12-11).
export const ANDROID_USER_AGENT = 'com.google.android.youtube/20.10.4 (Linux; U; Android 11) gzip'
export const VR_USER_AGENT =
  'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip'

const WEB_CONTEXT = {
  client: { clientName: 'WEB_REMIX', clientVersion: '1.20261104.00.00', hl: 'pt', gl: 'BR' },
}

const ANDROID_CONTEXT = {
  client: {
    clientName: 'ANDROID',
    clientVersion: '20.10.4',
    androidSdkVersion: 30,
    osName: 'Android',
    osVersion: '11',
    hl: 'pt',
    gl: 'BR',
  },
}

const VR_CONTEXT = {
  client: {
    clientName: 'ANDROID_VR',
    clientVersion: '1.65.10',
    deviceMake: 'Oculus',
    deviceModel: 'Quest 3',
    androidSdkVersion: 32,
    userAgent: VR_USER_AGENT,
    osName: 'Android',
    osVersion: '12L',
    hl: 'pt',
    gl: 'BR',
  },
}

const IOS_CONTEXT = {
  client: {
    clientName: 'IOS',
    clientVersion: '20.10.4',
    deviceModel: 'iPhone16,2',
    osName: 'iPhone',
    osVersion: '18.3.2.22D82',
    hl: 'pt',
    gl: 'BR',
  },
}

export function attachesCookies(client) {
  return client !== 'ANDROID_VR'
}

export function visitorDataFromHtml(html) {
  for (const needle of ['"VISITOR_DATA":"', '"visitorData":"']) {
    const start = html.indexOf(needle)
    if (start < 0) continue
    const from = start + needle.length
    const end = html.indexOf('"', from)
    if (end < 0) continue
    const value = html.slice(from, end)
    if (value.length >= 24) return value
  }
  return null
}

export function mediaUserAgent(url) {
  return String(url).includes('c=ANDROID_VR') ? VR_USER_AGENT : ANDROID_USER_AGENT
}

function playerContext(client) {
  if (client === 'ANDROID_VR') return VR_CONTEXT
  if (client === 'IOS') return IOS_CONTEXT
  return ANDROID_CONTEXT
}

function playerUserAgent(client) {
  if (client === 'ANDROID_VR') return VR_USER_AGENT
  if (client === 'ANDROID') return ANDROID_USER_AGENT
  return WEB_USER_AGENT
}

export function playerRequest(videoId, { client = 'ANDROID_VR', visitorData = '', cookies } = {}) {
  const body = {
    context: { client: { ...playerContext(client).client } },
    videoId,
    contentCheckOk: true,
    racyCheckOk: true,
  }
  if (client === 'ANDROID_VR' && visitorData) body.context.client.visitorData = visitorData
  const origin = client === 'ANDROID_VR' ? YOUTUBE_ORIGIN : BASE_URL
  const userAgent = playerUserAgent(client)
  const headers = { 'content-type': 'application/json', 'user-agent': userAgent }
  if (client === 'ANDROID_VR') {
    headers['x-youtube-client-name'] = '28'
    headers['x-youtube-client-version'] = '1.65.10'
    headers['x-goog-visitor-id'] = visitorData
    headers.origin = YOUTUBE_ORIGIN
  } else if (cookies) {
    headers.cookie = cookies
  }
  return {
    url: `${origin}/youtubei/v1/player?prettyPrint=false`,
    endpoint: '/youtubei/v1/player',
    body,
    userAgent,
    headers,
  }
}

export function upstreamRequest(command, args = {}) {
  const route = ROUTES[command]
  if (!route) throw new Error(`unknown music command "${command}"`)
  if (command === 'music_stream') {
    return playerRequest(args.videoId, {
      client: 'ANDROID_VR',
      visitorData: args.visitorData,
    })
  }
  const body = {
    context: WEB_CONTEXT,
    ...route.params,
    ...args,
  }
  return {
    url: `${BASE_URL}${route.endpoint}?prettyPrint=false`,
    endpoint: route.endpoint,
    body,
    userAgent: WEB_USER_AGENT,
  }
}

export function signsWithSapisid(command) {
  return command !== 'music_stream'
}

export function innertubeSessionHeaders({ command, userAgent, cookies, sapisid, timestamp }) {
  const headers = { 'content-type': 'application/json', 'user-agent': userAgent }
  if (command === 'music_stream' || !cookies) return headers
  headers.cookie = cookies
  if (sapisid && signsWithSapisid(command)) {
    headers.authorization = sapisidHash(sapisid, timestamp)
    headers['x-goog-authuser'] = '0'
    headers.origin = MUSIC_ORIGIN
    headers.referer = `${MUSIC_ORIGIN}/`
  }
  return headers
}

function sapisidHash(sapisid, timestamp) {
  const digest = createHash('sha1').update(`${timestamp} ${sapisid} ${MUSIC_ORIGIN}`).digest('hex')
  return `SAPISIDHASH ${timestamp}_${digest}`
}
