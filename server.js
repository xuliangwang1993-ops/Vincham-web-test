const crypto = require('crypto')
const http = require('http')
const fs = require('fs')
const path = require('path')

const PORT = Number(process.env.PORT || 8080)
const HUB_URL = (process.env.GATE_HUB_URL || 'https://omb.x-connect.ai/gatehub').replace(/\/+$/, '')
const HUB_TOKEN = (process.env.GATE_HUB_TOKEN || '').trim()
const PORT_AUTH_URL = (process.env.PORT_AUTH_URL || 'https://omb.x-connect.ai/port').replace(/\/+$/, '')
const WEB_API_TOKEN = (process.env.WEB_API_TOKEN || '').trim()
const root = __dirname

// Short-lived cache of validated Port session tokens (keyed by sha256(token)).
const AUTH_CACHE_TTL_MS = 30 * 1000
const authCache = new Map()

function cors(extra = {}) {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization',
    'cache-control': 'no-store',
    ...extra,
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, cors({
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  }))
  res.end(body)
}

function readRaw(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', chunk => {
      total += chunk.length
      if (total > maxBytes) {
        const err = new Error('payload too large')
        err.status = 413
        reject(err)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function safeEqual(a, b) {
  if (!a || !b) return false
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb)
}

function extractBearer(req) {
  const auth = String(req.headers.authorization || '')
  if (!auth.startsWith('Bearer ')) return ''
  return auth.slice(7).trim()
}

function hasTranscribeAuth(req) {
  const expected = (process.env.TRANSCRIBE_TOKEN || HUB_TOKEN || '').trim()
  const provided = extractBearer(req)
  return Boolean(expected && provided && safeEqual(provided, expected))
}

async function isCallerAuthenticated(req) {
  const provided = extractBearer(req)
  if (!provided) return false
  if (WEB_API_TOKEN && safeEqual(provided, WEB_API_TOKEN)) return true
  if (HUB_TOKEN && safeEqual(provided, HUB_TOKEN)) return true

  const key = crypto.createHash('sha256').update(provided).digest('hex')
  const now = Date.now()
  const cached = authCache.get(key)
  if (cached && cached > now) return true
  if (cached) authCache.delete(key)

  try {
    const r = await fetch(PORT_AUTH_URL + '/api/auth/status', {
      method: 'GET',
      headers: {
        'accept': 'application/json',
        'authorization': 'Bearer ' + provided,
      },
    })
    if (!r.ok) return false
    const j = await r.json()
    if (j && j.authenticated === true) {
      if (authCache.size > 500) authCache.clear()
      authCache.set(key, now + AUTH_CACHE_TTL_MS)
      return true
    }
  } catch {}
  return false
}

async function proxyPortLogin(req, res) {
  try {
    const body = await readRaw(req, 16 * 1024)
    const response = await fetch(PORT_AUTH_URL + '/api/auth/login', {
      method: 'POST',
      headers: {
        'accept': 'application/json',
        'content-type': 'application/json',
      },
      body,
    })
    const text = await response.text()
    res.writeHead(response.status, cors({'content-type': response.headers.get('content-type') || 'application/json; charset=utf-8'}))
    res.end(text)
  } catch {
    sendJson(res, 502, {ok: false, error: 'port_unreachable', message: '无法连接 Port 认证服务'})
  }
}

async function proxyAudio(req, res) {
  if (!hasTranscribeAuth(req) && !(await isCallerAuthenticated(req))) {
    return sendJson(res, 401, {ok: false, error: 'unauthorized', message: '缺少或无效的登录凭证'})
  }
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
  if (!(await isCallerAuthenticated(req))) {
    return sendJson(res, 401, {
      ok: false,
      error: 'unauthorized',
      message: '未登录：访问 Gate Hub 需要有效的 Port 会话令牌',
    })
  }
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
    if (req.method === 'POST' && url.pathname === '/api/auth/login') {
      return await proxyPortLogin(req, res)
    }
    if (req.method === 'POST' && url.pathname === '/api/transcribe') {
      return await proxyAudio(req, res)
    }
    if (url.pathname === '/healthz' || url.pathname === '/api/healthz') {
      let hubOk = false
      try {
        const r = await fetch(HUB_URL + '/healthz')
        if (r.ok) {
          const j = await r.json()
          hubOk = Boolean(j.ok)
        }
      } catch {}
      return sendJson(res, 200, {ok: true, service: 'vincham-gate-ui', hub_ok: hubOk, auth_required: true})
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
