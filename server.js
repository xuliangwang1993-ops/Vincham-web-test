const http = require('http')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const PORT = process.env.PORT || 10000
const root = __dirname
const catalogFile = JSON.parse(fs.readFileSync(path.join(root, 'catalog.json'), 'utf8'))
const BASE = catalogFile.services.map((service) => ({...service}))
const ALLOWED = new Set(['pending_setup', 'requires_user_config'])
const SECRET_KEYS = new Set(['token', 'apiKey', 'api_key', 'secret', 'password', 'cookie', 'authorization'])
const setups = new Map()
const state = {apps: new Map(), jumps: new Map(), events: new Set(), mic: null}

function cors() {
  return {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
  }
}

function json(res, code, body) {
  res.writeHead(code, cors())
  res.end(JSON.stringify(body))
}

function read(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw) return resolve({})
      try { resolve(JSON.parse(raw)) }
      catch { reject(Object.assign(new Error('invalid json'), {status: 400})) }
    })
    req.on('error', reject)
  })
}

function view(service) {
  const setup = setups.get(service.id)
  const config_status = setup?.config_status || service.config_status
  if (!ALLOWED.has(config_status)) throw new Error('bad status')
  return {
    id: service.id,
    name: service.name,
    category: service.category,
    summary: service.summary,
    auth: service.auth,
    config_status,
    source: '参考目录',
    origin: service.origin,
    capabilities: [service.summary],
  }
}

function listCatalog(query) {
  const q = String(query.get('q') || '').trim().toLowerCase()
  const category = String(query.get('category') || '').trim()
  const services = BASE.map(view).filter((service) => {
    if (category && service.category !== category) return false
    if (!q) return true
    return `${service.name} ${service.category} ${service.summary} ${service.id}`.toLowerCase().includes(q)
  })
  return {ok: true, source: '参考目录', count: services.length, services}
}

function configure(body) {
  const id = String(body.id || body.service_id || '')
  const service = BASE.find((item) => item.id === id)
  if (!service) return {code: 404, body: {ok: false, message: '目录里没有这个服务'}}
  if (Object.keys(body).some((key) => SECRET_KEYS.has(key))) {
    return {code: 400, body: {ok: false, message: '不要提交密钥', config_status: service.config_status}}
  }
  const current = view(service)
  const label = typeof body.label === 'string' ? body.label.trim().slice(0, 40) : ''
  if (current.config_status === 'requires_user_config' && (body.configured !== true || !label)) {
    return {code: 200, body: {ok: false, message: '需要配置', config_status: 'requires_user_config', service: current}}
  }
  setups.set(service.id, {config_status: 'pending_setup', label})
  const updated = view(service)
  return {code: 200, body: {ok: true, message: '已记下启用意向，未连接上游', config_status: updated.config_status, service: updated}}
}

function registerApp(body) {
  if (!body.app_id || !body.name || !(body.url || body.launch_url)) return {code: 400, body: {ok: false, error: 'app_id_name_url_required', message: '注册信息不完整'}}
  if (body.authorized !== true) return {code: 403, body: {ok: false, error: 'user_authorization_required', message: '需要用户授权'}}
  const url = String(body.url || body.launch_url)
  if (/^https?:\/\/(127\.|localhost|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/i.test(url)) {
    return {code: 400, body: {ok: false, message: '启动地址不能指向私有网络'}}
  }
  const app = {app_id: String(body.app_id), name: String(body.name), url, mic: Boolean(body.mic || body.mic_capability), authorized: true}
  state.apps.set(app.app_id, app)
  return {code: 200, body: {ok: true, message: `已注册 ${app.name}`, app}}
}

function jump(body) {
  const app = state.apps.get(String(body.app_id || ''))
  if (!app || !app.authorized) return {code: 403, body: {ok: false, error: 'app_not_authorized', message: '应用未授权'}}
  const ticket = crypto.randomBytes(24).toString('hex')
  state.jumps.set(ticket, {app_id: app.app_id, voice_session_id: String(body.voice_session_id || ''), used: false})
  return {code: 200, body: {ok: true, message: `跳转到 ${app.name}`, app: {name: app.name, url: app.url}, jump_url: app.url, ticket, jump_id: ticket.slice(0, 8)}}
}

function event(body) {
  const name = body.event || 'APP_OPENED'
  if (name !== 'APP_OPENED' && name !== 'TASK') return {code: 400, body: {ok: false, message: '不认识的事件'}}
  const key = String(body.ticket || body.event_token || '')
  const found = [...state.jumps.entries()].find(([ticket, value]) => !value.used && key && (ticket === key || (key.length >= 8 && ticket.startsWith(key))))
  if (!found || state.events.has(found[0])) return {code: 409, body: {ok: false, error: 'event_replay', message: '跳转票据无效或已使用'}}
  found[1].used = true
  state.events.add(found[0])
  return {code: 200, body: {ok: true, message: '收到 APP_OPENED', event: 'APP_OPENED'}}
}

function micRequest(body) {
  const app = state.apps.get(String(body.app_id || ''))
  if (!app || !app.authorized || !app.mic) return {code: 403, body: {ok: false, error: 'mic_not_authorized', message: '麦克风未授权'}}
  if (state.mic && state.mic.expires > Date.now() && state.mic.app_id !== app.app_id) {
    return {code: 409, body: {ok: false, error: 'mic_busy', message: '麦克风已被占用', holder: state.mic.app_id}}
  }
  state.mic = {app_id: app.app_id, name: app.name, voice_session_id: String(body.voice_session_id || ''), expires: Date.now() + 30000}
  return {code: 200, body: {ok: true, message: '麦克风已分配', mic: state.mic}}
}

function micRelease(body) {
  if (!state.mic || state.mic.app_id !== body.app_id) return {code: 404, body: {ok: false, error: 'mic_not_held', message: '当前没有可释放的麦克风租约'}}
  state.mic = null
  return {code: 200, body: {ok: true, message: '麦克风已释放', mic: null}}
}

function micNow() {
  if (!state.mic || state.mic.expires <= Date.now()) return null
  return state.mic
}

function proxyAudio(req, res) {
  const target = process.env.OMB_AUDIO_URL
  const token = process.env.OMB_AUDIO_TOKEN
  if (!target || !token) return json(res, 502, {error: 'audio proxy is not configured'})
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', async () => {
    const body = Buffer.concat(chunks)
    if (body.length > 12 * 1024 * 1024) return json(res, 413, {error: 'audio too large'})
    try {
      const response = await fetch(target, {
        method: 'POST',
        headers: {'content-type': req.headers['content-type'] || 'application/octet-stream', authorization: `Bearer ${token}`},
        body,
      })
      const text = await response.text()
      res.writeHead(response.status, {...cors(), 'content-type': response.headers.get('content-type') || 'application/json'})
      res.end(text)
    } catch {
      json(res, 502, {error: 'audio proxy is not configured'})
    }
  })
}

async function api(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/api/catalog') return json(res, 200, listCatalog(url.searchParams))
  const body = req.method === 'GET' ? {} : await read(req)
  if (url.pathname === '/api/bridge/configure' || url.pathname === '/api/connect') {
    const result = configure(body)
    return json(res, result.code, result.body)
  }
  if (url.pathname === '/api/apps' && req.method === 'POST') {
    const result = registerApp(body)
    return json(res, result.code, result.body)
  }
  if (url.pathname === '/api/apps' && req.method === 'GET') return json(res, 200, {ok: true, apps: [...state.apps.values()]})
  if (url.pathname === '/api/jump' || url.pathname === '/api/voice/jump') {
    const result = jump(body)
    return json(res, result.code, result.body)
  }
  if (url.pathname === '/api/events') {
    const result = event(body)
    return json(res, result.code, result.body)
  }
  if (url.pathname === '/api/mic/request') {
    const result = micRequest(body)
    return json(res, result.code, result.body)
  }
  if (url.pathname === '/api/mic/release') {
    const result = micRelease(body)
    return json(res, result.code, result.body)
  }
  if (url.pathname === '/api/mic' && req.method === 'GET') return json(res, 200, {ok: true, mic: micNow()})
  return json(res, 404, {ok: false, error: 'not_found'})
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors())
    return res.end()
  }
  const url = new URL(req.url, 'http://localhost')
  try {
    if (req.method === 'POST' && url.pathname === '/api/transcribe') return proxyAudio(req, res)
    if (url.pathname === '/healthz' || url.pathname === '/api/healthz') {
      return json(res, 200, {ok: true, service: 'vincham-gate', catalog: BASE.length, openmausbot: 'not_connected'})
    }
    if (url.pathname.startsWith('/api/')) return await api(req, res, url)
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 404, {ok: false, error: 'not_found'})
    const pathname = decodeURIComponent(url.pathname)
    const file = path.join(root, pathname === '/' ? '/index.html' : pathname)
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return json(res, 404, {ok: false, error: 'not_found'})
    const type = file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.json') ? 'application/json' : 'text/javascript'
    res.writeHead(200, {'content-type': type, 'cache-control': 'no-store', 'access-control-allow-origin': '*'})
    if (req.method === 'HEAD') return res.end()
    fs.createReadStream(file).pipe(res)
  } catch (error) {
    json(res, error.status || 500, {ok: false, error: 'server_error'})
  }
})

if (require.main === module) server.listen(PORT, '0.0.0.0')
module.exports = {server}
