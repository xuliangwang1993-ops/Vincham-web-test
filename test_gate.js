const assert = require('assert')
const http = require('http')
const {spawn} = require('child_process')

const mockPort = 18994
const mockPortAuth = 18995
const uiPort = 18993
const hubToken = 'test-hub-secret-token'
const validSessionToken = 'valid-port-session-token-123'
const seenAuth = []
let hubLocked = false

const mockHub = http.createServer((req, res) => {
  const chunks = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8')
    const body = raw ? JSON.parse(raw) : {}
    if (req.url !== '/healthz') seenAuth.push(req.headers['authorization'] || '')
    const send = (code, obj) => {
      res.writeHead(code, {'content-type': 'application/json'})
      res.end(JSON.stringify(obj))
    }
    if (req.url === '/healthz') return send(200, {ok: true, service: 'vincham-gate-hub'})
    if (req.url.startsWith('/api/catalog')) return send(200, {ok: true, count: 1, services: [{id: 'openminis-skills', name: 'OpenMinis Skills', kind: 'mcp', summary: 'skills', url: 'https://omb.x-connect.ai/ommcp/mcp', connected: false}]})
    if (req.url === '/api/apps') return send(200, {ok: true, count: 1, online_count: 1, apps: [{id: 'true-spectral', name: 'True Spectral', kind: 'app', status: 'connected', online: true, mic_capable: true, pages: [{name: '增强', url: 'https://levo.technology/truespectral/#enhance'}], tool_count: 0, last_heartbeat: '2026-12-29T00:00:00Z'}]})
    if (req.url === '/api/bridge/logs') return send(200, {ok: true, logs: []})
    if (req.url === '/api/connect') return send(200, {ok: true, message: '已连接', app: {id: body.catalog_id || 'custom', status: 'connected'}})
    if (req.url === '/api/bridge/call') {
      if (hubLocked) return send(423, {ok: false, locked: true, error: 'gate_locked', message: 'Gate 声音锁已锁定'})
      return send(200, {ok: true, app_id: body.app_id, tool: body.tool, result: {content: [{type: 'text', text: 'ok'}]}})
    }
    if (req.url === '/api/voice/resolve') return send(200, {ok: true, action: 'navigate', url: 'https://levo.technology/truespectral/#enhance', message: '跳转到 True Spectral · 增强'})
    if (req.url === '/api/mic') return send(200, {ok: true, holder: {id: 'vincham', name: 'Vin-Cham'}, candidates: [{id: 'true-spectral', name: 'True Spectral'}]})
    if (req.url === '/api/mic/reclaim') return send(200, {ok: true, holder: {id: 'vincham', name: 'Vin-Cham'}, candidates: [{id: 'true-spectral', name: 'True Spectral'}]})
    if (req.url === '/api/mic/assign') return send(200, {ok: true, holder: {id: body.app_id, name: 'True Spectral'}, candidates: [{id: 'true-spectral', name: 'True Spectral'}]})
    return send(404, {ok: false, error: 'not_found'})
  })
})

const mockPortSrv = http.createServer((req, res) => {
  const send = (code, obj) => {
    res.writeHead(code, {'content-type': 'application/json'})
    res.end(JSON.stringify(obj))
  }
  if (req.url === '/api/auth/status') {
    const ok = req.headers['authorization'] === 'Bearer ' + validSessionToken
    return send(200, {ok: true, authenticated: ok})
  }
  if (req.url === '/api/auth/login' && req.method === 'POST') {
    return send(200, {ok: true, authenticated: true, session_token: validSessionToken})
  }
  return send(404, {ok: false})
})

async function main() {
  await new Promise(resolve => mockHub.listen(mockPort, '127.0.0.1', resolve))
  await new Promise(resolve => mockPortSrv.listen(mockPortAuth, '127.0.0.1', resolve))
  const child = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(uiPort),
      GATE_HUB_URL: 'http://127.0.0.1:' + mockPort,
      GATE_HUB_TOKEN: hubToken,
      PORT_AUTH_URL: 'http://127.0.0.1:' + mockPortAuth,
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  const base = 'http://127.0.0.1:' + uiPort
  const authHeaders = {'authorization': 'Bearer ' + validSessionToken, 'content-type': 'application/json'}
  try {
    for (let i = 0; i < 40; i++) {
      try { if ((await fetch(base + '/healthz')).ok) break } catch {}
      await new Promise(r => setTimeout(r, 100))
    }
    const h = await (await fetch(base + '/healthz')).json()
    assert.strictEqual(h.ok, true)
    assert.strictEqual(h.hub_ok, true)
    assert.strictEqual(h.auth_required, true)
    assert.strictEqual(h.apps, undefined, 'healthz must not leak app count')

    // Source files must not be served publicly
    assert.strictEqual((await fetch(base + '/server.js')).status, 404)
    assert.strictEqual((await fetch(base + '/package.json')).status, 404)

    // Anonymous requests to ALL /api/* endpoints MUST return 401
    for (const p of ['/api/mic', '/api/apps', '/api/catalog', '/api/bridge/logs']) {
      const r = await fetch(base + p)
      assert.strictEqual(r.status, 401, 'Anonymous GET ' + p + ' must be 401')
    }
    for (const p of ['/api/connect', '/api/bridge/call', '/api/voice/resolve', '/api/mic/assign']) {
      const r = await fetch(base + p, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'})
      assert.strictEqual(r.status, 401, 'Anonymous POST ' + p + ' must be 401')
    }
    // Invalid bearer token MUST return 401
    const badRes = await fetch(base + '/api/mic', {headers: {'authorization': 'Bearer wrong-token'}})
    assert.strictEqual(badRes.status, 401, 'Invalid token must be 401')
    assert.strictEqual(seenAuth.length, 0, 'Unauthenticated calls must never reach hub')

    // Panel must have only the three sections + mic strip
    const html = await (await fetch(base + '/')).text()
    for (const must of ['可连接', '自定义连接', '已连接', '当前持麦', '语音指令']) assert.ok(html.includes(must), 'missing ' + must)

    // Authenticated calls succeed and inject hub bearer token
    const cat = await (await fetch(base + '/api/catalog', {headers: authHeaders})).json()
    assert.strictEqual(cat.ok, true)
    const conn = await (await fetch(base + '/api/connect', {method: 'POST', headers: authHeaders, body: JSON.stringify({catalog_id: 'openminis-skills'})})).json()
    assert.strictEqual(conn.ok, true)
    const br = await (await fetch(base + '/api/bridge/call', {method: 'POST', headers: authHeaders, body: JSON.stringify({app_id: 'openminis-skills', tool: 'list_skills', arguments: {}})})).json()
    assert.strictEqual(br.ok, true)
    const nav = await (await fetch(base + '/api/voice/resolve', {method: 'POST', headers: authHeaders, body: JSON.stringify({text: '去 True Spectral 的增强页'})})).json()
    assert.strictEqual(nav.action, 'navigate')
    const mic = await (await fetch(base + '/api/mic/assign', {method: 'POST', headers: authHeaders, body: JSON.stringify({app_id: 'true-spectral'})})).json()
    assert.strictEqual(mic.holder.id, 'true-spectral')
    assert.ok(seenAuth.length >= 5 && seenAuth.every(a => a === 'Bearer ' + hubToken), 'bearer token not forwarded')

    // 423 Locked from hub is forwarded as 423
    hubLocked = true
    const lockedRes = await fetch(base + '/api/bridge/call', {method: 'POST', headers: authHeaders, body: JSON.stringify({app_id: 'openminis-skills', tool: 'list_skills'})})
    assert.strictEqual(lockedRes.status, 423)
    const lockedBody = await lockedRes.json()
    assert.strictEqual(lockedBody.locked, true)

    console.log('ok gate_ui_tests_passed')
  } finally {
    child.kill()
    mockHub.close()
    mockPortSrv.close()
  }
}

main().catch(err => { console.error(err); process.exit(1) })
