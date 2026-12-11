const DASH_AAC = 'audio/mp4; codecs="mp4a.40.2"'

export function takeCompleteBoxes(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let offset = 0
  while (offset + 8 <= data.length) {
    const size = new DataView(data.buffer, data.byteOffset + offset, 4).getUint32(0)
    if (size < 8 || offset + size > data.length) break
    offset += size
  }
  return { complete: data.subarray(0, offset), rest: data.subarray(offset) }
}

function concatBytes(left, right) {
  const out = new Uint8Array(left.length + right.length)
  out.set(left, 0)
  out.set(right, left.length)
  return out
}

function appendWhenReady(sourceBuffer, bytes) {
  if (!bytes.byteLength) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const onEnd = () => {
      sourceBuffer.removeEventListener?.('updateend', onEnd)
      sourceBuffer.removeEventListener?.('error', onError)
      resolve()
    }
    const onError = () => {
      sourceBuffer.removeEventListener?.('updateend', onEnd)
      sourceBuffer.removeEventListener?.('error', onError)
      reject(new Error('MediaSource append failed'))
    }
    sourceBuffer.addEventListener('updateend', onEnd)
    sourceBuffer.addEventListener('error', onError)
    sourceBuffer.appendBuffer(bytes)
  })
}

async function appendStream(sourceBuffer, body) {
  const reader = body.getReader()
  let pending = new Uint8Array(0)
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    const joined = concatBytes(pending, value)
    const { complete, rest } = takeCompleteBoxes(joined)
    pending = rest
    await appendWhenReady(sourceBuffer, complete)
  }
  await appendWhenReady(sourceBuffer, pending)
}

/// Feeds googlevideo DASH AAC (ftypdash) to MSE so WKWebView actually emits
/// samples. A bare `<audio src>` on the same bytes runs currentTime silently.
export async function attachDashAudio(audio, url, deps = {}) {
  const MediaSourceImpl = deps.MediaSource ?? globalThis.MediaSource
  const fetchImpl = deps.fetch ?? globalThis.fetch.bind(globalThis)
  if (!MediaSourceImpl?.isTypeSupported?.(DASH_AAC)) {
    audio.src = url
    return
  }
  const mediaSource = new MediaSourceImpl()
  audio.src = URL.createObjectURL(mediaSource)
  await new Promise((resolve, reject) => {
    mediaSource.addEventListener('sourceopen', resolve, { once: true })
    mediaSource.addEventListener('error', reject, { once: true })
  })
  const sourceBuffer = mediaSource.addSourceBuffer(DASH_AAC)
  const response = await fetchImpl(url)
  if (!response.ok) {
    throw new Error(`dash audio HTTP ${response.status}`)
  }
  if (response.body?.getReader) {
    await appendStream(sourceBuffer, response.body)
  } else {
    await appendWhenReady(sourceBuffer, new Uint8Array(await response.arrayBuffer()))
  }
  mediaSource.endOfStream()
}
