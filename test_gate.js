const assert = require('assert')
const {spawn} = require('child_process')

const port = 18993
const base = `http://127.0.0.1:${port}`
const child = spawn(process.execPath, ['server.js'], {
  cwd: __dirname,
  env: {...process.env, PORT: String(port)},
  stdio: ['ignore', 'inherit', 'inherit'],
})

function fail(message) {
  console.error(message)
  child.kill()
  process.exit(1)
}

async function waitReady() {
  for (let i = 0; i < 40; i++) {
    try {
      if ((await fetch(base + '/healthz')).ok) return
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  fail('server did not start')
}

async function main() {
  await waitReady()
  const catalog = await (await fetch(base + '/api/catalog')).json()
  assert.ok(catalog.count >= 30)
  assert.strictEqual(catalog.source, '参考目录')
  const categories = new Set(catalog.services.map((service) => service.category))
  for (const name of ['生产力', '开发', '浏览器', '数据库', '通信', '内容', '自动化']) assert.ok(categories.has(name), name)
  const raw = JSON.stringify(catalog)
  assert.ok(!/unavailable|connected|127\.0\.0\.1|Bearer |cookie/i.test(raw))
  const slack = await (await fetch(base + '/api/catalog?q=slack&category=' + encodeURIComponent('通信'))).json()
  assert.ok(slack.services.some((service) => service.id === 'slack'))
  const bare = await (await fetch(base + '/api/bridge/configure', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({id: 'slack'})})).json()
  assert.strictEqual(bare.message, '需要配置')
  assert.strictEqual(bare.config_status, 'requires_user_config')
  const armed = await (await fetch(base + '/api/bridge/configure', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({id: 'slack', configured: true, label: '本地已准备'})})).json()
  assert.strictEqual(armed.config_status, 'pending_setup')
  const registered = await (await fetch(base + '/api/apps', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({app_id: 'notes', name: '笔记', url: 'https://vincham-web-test.onrender.com/app/notes', mic: true, authorized: true})})).json()
  assert.strictEqual(registered.ok, true)
  const denied = await (await fetch(base + '/api/apps', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({app_id: 'x', name: 'x', url: 'https://example.com', authorized: false})})).json()
  assert.strictEqual(denied.ok, false)
  const jump = await (await fetch(base + '/api/jump', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({app_id: 'notes', voice_session_id: 'voice-browser'})})).json()
  assert.strictEqual(jump.ok, true)
  const opened = await (await fetch(base + '/api/events', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({event: 'APP_OPENED', ticket: jump.ticket})})).json()
  assert.strictEqual(opened.event, 'APP_OPENED')
  const mic = await (await fetch(base + '/api/mic/request', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({app_id: 'notes', voice_session_id: 'voice-browser'})})).json()
  assert.strictEqual(mic.ok, true)
  const released = await (await fetch(base + '/api/mic/release', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({app_id: 'notes'})})).json()
  assert.strictEqual(released.ok, true)
  assert.strictEqual((await (await fetch(base + '/api/mic')).json()).mic, null)
  const page = await (await fetch(base + '/')).text()
  assert.ok(page.includes('桥接') && page.includes('语音跳转') && page.includes('麦克风分配') && page.includes('配置/启用'))
  console.log('ok', catalog.count)
  child.kill()
}

main().catch((error) => fail(error.stack || String(error)))
