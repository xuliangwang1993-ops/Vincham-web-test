const http = require('http')
const fs = require('fs')
const path = require('path')
const OMB = process.env.OMB_AUDIO_URL
const TOKEN = process.env.OMB_AUDIO_TOKEN
const root = __dirname
const CORS = {
  'access-control-allow-origin': 'https://vincham-web-test.onrender.com',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization',
  'access-control-max-age': '600',
}
const headers = (type) => ({...CORS, 'content-type': type})
function send(res, code, body, type='application/json') {
  res.writeHead(code, headers(type))
  res.end(body)
}
function proxyAudio(req, res) {
  const chunks=[]
  req.on('data', c=>chunks.push(c))
  req.on('end', async()=>{
    const body=Buffer.concat(chunks)
    if (body.length > 12*1024*1024) return send(res,413,JSON.stringify({error:'audio too large'}))
    try {
      const r=await fetch(OMB,{method:'POST',headers:{'content-type':req.headers['content-type']||'application/octet-stream','authorization':'Bearer '+TOKEN},body})
      const text=await r.text()
      res.writeHead(r.status,{...headers(r.headers.get('content-type')||'application/json'),'cache-control':'no-store'})
      res.end(text)
    } catch(e) { send(res,502,JSON.stringify({error:'audio proxy unavailable'})) }
  })
}
http.createServer((req,res)=>{
  if(req.method==='OPTIONS') { res.writeHead(204,CORS); return res.end() }
  if(req.method==='POST'&&req.url==='/api/transcribe') return proxyAudio(req,res)
  if(req.url==='/healthz') return send(res,200,JSON.stringify({ok:true,service:'vincham-web-test'}))
  let u=req.url.split('?')[0]
  if(u==='/')u='/index.html'
  const file=path.join(root,u)
  if(!file.startsWith(root)||!fs.existsSync(file)||fs.statSync(file).isDirectory()) return send(res,404,'Not found','text/plain')
  const ext=path.extname(file)
  const type=ext==='.html'?'text/html':ext==='.js'?'text/javascript':'application/octet-stream'
  res.writeHead(200,{...CORS,'content-type':type,'cache-control':'no-cache'})
  fs.createReadStream(file).pipe(res)
}).listen(process.env.PORT||10000,'0.0.0.0')
