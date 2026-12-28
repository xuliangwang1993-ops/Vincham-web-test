const http = require('http')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const PORT = process.env.PORT || 10000
const HUB_URL = (process.env.GATE_HUB_URL || 'https://omb.x-connect.ai/gatehub').replace(/\/+$/, '')
const HUB_TOKEN = process.env.GATE_HUB_TOKEN || ''
const root = __dirname

function cors(extra = {}) {
  return {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'content-type',
    ...extra,
  }
}

function sendJson(res, code, body) {
  res.writeHead(code, cors())
  res.end(JSON.stringify(body))
}

function readRaw(req, maxBytes = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > maxBytes) {
        reject(Object.assign(new Error('payload too large'), {status: 413}))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function hasTranscribeAuth(req) {
  const expected = (process.env.TRANSCRIBE_TOKEN || process.env.GATE_HUB_TOKEN || '').trim()
  if (!expected) return false
  const auth = String(req.headers.authorization || '')
  if (!auth.startsWith('Bearer ')) return false
  const provided = auth.slice(7).trim()
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

async function proxyAudio(req, res) {
  if (!hasTranscribeAuth(req)) return sendJson(res, 401, {ok: false, error: 'unauthorized'})
  const target = process.env.OMB_AUDIO_URL
  const token = process.env.OMB_AUDIO_TOKEN
  if (!target || !token) return sendJson(res, 502, {error: 'audio proxy is not configured'})
  try {
    const body = await readRaw(req, 12 * 1024 * 1024)
    const response = await fetch(target, {
      method: 'POST',
      headers: {
        'content-type': req.headers['content-type'] || 'application/octet-stream',
        authorization: 'Bearer ' + token,
      },
      body,
    })
    const text = await response.text()
    res.writeHead(response.status, cors({'content-type': response.headers.get('content-type') || 'application/json'}))
    res.end(text)
  } catch (err) {
    sendJson(res, err.status || 502, {error: err.status === 413 ? 'audio too large' : 'audio proxy failed'})
  }
}

async function proxyHub(req, res, url) {
  const target = HUB_URL + url.pathname + url.search
  const headers = {'accept': 'application/json'}
  if (HUB_TOKEN) headers['authorization'] = 'Bearer ' + HUB_TOKEN
  let body
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    body = await readRaw(req, 2 * 1024 * 1024)
    headers['content-type'] = req.headers['content-type'] || 'application/json'
  }
  try {
    const response = await fetch(target, {
      method: req.method,
      headers,
      body: body && body.length ? body : undefined,
    })
    const text = await response.text()
    res.writeHead(response.status, cors({'content-type': response.headers.get('content-type') || 'application/json; charset=utf-8'}))
    res.end(text)
  } catch (err) {
    sendJson(res, 502, {ok: false, error: 'hub_unreachable', message: '无法连接 Gate Hub'})
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors())
    return res.end()
  }
  const url = new URL(req.url, 'http://localhost')
  try {
    if (req.method === 'POST' && url.pathname === '/api/transcribe') {
      return await proxyAudio(req, res)
    }
    if (url.pathname === '/healthz' || url.pathname === '/api/healthz') {
      let hubOk = false
      let apps = 0
      let online = 0
      try {
        const r = await fetch(HUB_URL + '/healthz')
        if (r.ok) {
          const j = await r.json()
          hubOk = Boolean(j.ok)
          apps = j.apps || 0
          online = j.online || 0
        }
      } catch {}
      return sendJson(res, 200, {ok: true, service: 'vincham-gate-ui', hub_ok: hubOk, apps, online})
    }
    if (url.pathname.startsWith('/api/')) {
      return await proxyHub(req, res, url)
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && (url.pathname === '/' || url.pathname === '/index.html')) {
      const file = path.join(root, 'index.html')
      res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*'})
      if (req.method === 'HEAD') return res.end()
      return fs.createReadStream(file).pipe(res)
    }
    return sendJson(res, 404, {ok: false, error: 'not_found'})
  } catch (err) {
    return sendJson(res, err.status || 500, {ok: false, error: 'server_error'})
  }
})

if (require.main === module) server.listen(PORT, '0.0.0.0')
module.exports = {server}
