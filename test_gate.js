const assert = require('assert')
const http = require('http')
const {spawn} = require('child_process')

const mockPort = 18994
const uiPort = 18993
const token = 'test-hub-secret-token'
const seenAuth = []

const mockHub = http.createServer((req, res) => {
  const chunks = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8')
    const body = raw ? JSON.parse(raw) : {}
    if (req.method !== 'GET') seenAuth.push(req.headers['authorization'] || '')
    const send = (code, obj) => {
      res.writeHead(code, {'content-type': 'application/json'})
      res.end(JSON.stringify(obj))
    }
    if (req.url === '/healthz') return send(200, {ok: true, service: 'vincham-gate-hub', apps: 2, online: 2})
    if (req.url.startsWith('/api/catalog')) return send(200, {ok: true, count: 1, services: [{id: 'openminis-skills', name: 'OpenMinis Skills', kind: 'mcp', summary: 'skills', url: 'https://omb.x-connect.ai/ommcp/mcp', connected: false}]})
    if (req.url === '/api/apps') return send(200, {ok: true, count: 1, online_count: 1, apps: [{id: 'true-spectral', name: 'True Spectral', kind: 'app', status: 'connected', online: true, mic_capable: true, pages: [{name: '增强', url: 'https://levo.technology/truespectral/#enhance'}], tool_count: 0, last_heartbeat: '2026-12-29T00:00:00Z'}]})
    if (req.url === '/api/connect') return send(200, {ok: true, message: '已连接', app: {id: body.catalog_id || 'custom', status: 'connected'}})
    if (req.url === '/api/bridge/call') return send(200, {ok: true, app_id: body.app_id, tool: body.tool, result: {content: [{type: 'text', text: 'ok'}]}})
    if (req.url === '/api/voice/resolve') return send(200, {ok: true, action: 'navigate', url: 'https://levo.technology/truespectral/#enhance', message: '跳转到 True Spectral · 增强'})
    if (req.url === '/api/mic') return send(200, {ok: true, holder: {id: 'vincham', name: 'Vin-Cham'}, candidates: [{id: 'true-spectral', name: 'True Spectral'}]})
    if (req.url === '/api/mic/reclaim') return send(200, {ok: true, holder: {id: 'vincham', name: 'Vin-Cham'}, candidates: [{id: 'true-spectral', name: 'True Spectral'}]})
    if (req.url === '/api/mic/assign') return send(200, {ok: true, holder: {id: body.app_id, name: 'True Spectral'}, candidates: [{id: 'true-spectral', name: 'True Spectral'}]})
    return send(404, {ok: false, error: 'not_found'})
  })
})

async function main() {
  await new Promise(resolve => mockHub.listen(mockPort, '127.0.0.1', resolve))
  const child = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: {...process.env, PORT: String(uiPort), GATE_HUB_URL: 'http://127.0.0.1:' + mockPort, GATE_HUB_TOKEN: token},
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  const base = 'http://127.0.0.1:' + uiPort
  try {
    for (let i = 0; i < 40; i++) {
      try { if ((await fetch(base + '/healthz')).ok) break } catch {}
      await new Promise(r => setTimeout(r, 100))
    }
    const h = await (await fetch(base + '/healthz')).json()
    assert.strictEqual(h.ok, true)
    assert.strictEqual(h.hub_ok, true)

    // Source files must not be served publicly
    assert.strictEqual((await fetch(base + '/server.js')).status, 404)
    assert.strictEqual((await fetch(base + '/package.json')).status, 404)

    // Panel must have only the three sections + mic strip and none of the removed controls
    const html = await (await fetch(base + '/')).text()
    for (const must of ['可连接', '自定义连接', '已连接', '当前持麦', '语音指令']) assert.ok(html.includes(must), 'missing ' + must)
    for (const gone of ['SoundTitle ↗', 'Browser test', '配置/启用', '回传 APP_OPENED', 'demo-result', 'id="control"', 'id="port"', 'id="settings"']) {
      assert.ok(!html.includes(gone), 'should be removed: ' + gone)
    }

    // Proxy calls inject bearer token
    const cat = await (await fetch(base + '/api/catalog')).json()
    assert.strictEqual(cat.ok, true)
    const conn = await (await fetch(base + '/api/connect', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({catalog_id: 'openminis-skills'})})).json()
    assert.strictEqual(conn.ok, true)
    const br = await (await fetch(base + '/api/bridge/call', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({app_id: 'openminis-skills', tool: 'list_skills', arguments: {}})})).json()
    assert.strictEqual(br.ok, true)
    const nav = await (await fetch(base + '/api/voice/resolve', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({text: '去 True Spectral 的增强页'})})).json()
    assert.strictEqual(nav.action, 'navigate')
    const mic = await (await fetch(base + '/api/mic/assign', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({app_id: 'true-spectral'})})).json()
    assert.strictEqual(mic.holder.id, 'true-spectral')
    assert.ok(seenAuth.length >= 4 && seenAuth.every(a => a === 'Bearer ' + token), 'bearer token not forwarded')
    console.log('ok gate_ui_tests_passed')
  } finally {
    child.kill()
    mockHub.close()
  }
}

main().catch(err => { console.error(err); process.exit(1) })
