const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const PORT=process.env.PORT||10000, OMB=process.env.OMB_CATALOG_URL||''; const root=__dirname;
const catalog=[['supabase','Supabase'],['playwright','Playwright'],['px','PX'],['iphone','iPhone'],['postiz','Postiz'],['kernel','Kernel'],['notebooklm','NotebookLM'],['composio-connect','Composio Connect']].map(([id,name])=>({id,name,source:'OpenMausBot preset',status:'unavailable',capabilities:[]}));
const state={apps:new Map(),connections:new Map(),jumps:new Map(),events:new Set(),mic:null};
const json=(res,code,x)=>{res.writeHead(code,{'content-type':'application/json','cache-control':'no-store','access-control-allow-origin':'*','access-control-allow-methods':'GET,POST,OPTIONS','access-control-allow-headers':'content-type'});res.end(JSON.stringify(x))};
const read=req=>new Promise((ok,fail)=>{let b='';req.on('data',x=>b+=x);req.on('end',()=>{try{ok(b?JSON.parse(b):{})}catch(e){fail(e)}});req.on('error',fail)});
async function catalogNow(){if(!OMB)return catalog;if(!/^https?:\/\//.test(OMB))return catalog;try{const r=await fetch(OMB);if(!r.ok)return catalog;const a=await r.json();const list=Array.isArray(a)?a:a.servers||a.data||[];return list.map(x=>({id:x.id||x.name,name:x.name||x.id,source:'OpenMausBot live',status:x.enabled===false?'disabled':'available',capabilities:x.capabilities||x.tools||[]}))}catch{return catalog}}
function token(){return crypto.randomBytes(24).toString('hex')}
async function api(req,res,u){const b=await read(req);if(u==='/api/catalog'){return json(res,200,{ok:true,services:await catalogNow()})}if(u==='/api/connect'){const s=(await catalogNow()).find(x=>x.id===b.service_id);if(!s)return json(res,404,{ok:false,error:'service_not_found'});if(s.status==='disabled')return json(res,403,{ok:false,error:'service_disabled'});state.connections.set(s.id,{...s,connected:true});return json(res,200,{ok:true,service:state.connections.get(s.id)})}if(u==='/api/apps'&&req.method==='POST'){if(!b.app_id||!b.name||!b.url)return json(res,400,{ok:false,error:'app_id_name_url_required'});if(b.authorized!==true)return json(res,403,{ok:false,error:'user_authorization_required'});state.apps.set(b.app_id,{app_id:b.app_id,name:b.name,url:b.url,mic:!!b.mic,authorized:true});return json(res,200,{ok:true,app:state.apps.get(b.app_id)})}if(u==='/api/apps'&&req.method==='GET')return json(res,200,{ok:true,apps:[...state.apps.values()]});if(u==='/api/jump'){const a=state.apps.get(b.app_id);if(!a||!a.authorized)return json(res,403,{ok:false,error:'app_not_authorized'});const t=token();state.jumps.set(t,{app_id:b.app_id,voice_session_id:b.voice_session_id,used:false});return json(res,200,{ok:true,app:{name:a.name,url:a.url},jump_url:a.url,jump_id:t.slice(0,8)})}if(u==='/api/events'){const k=b.event_token||token();if(state.events.has(k))return json(res,409,{ok:false,error:'event_replay'});state.events.add(k);return json(res,200,{ok:true,event:'APP_OPENED'})}if(u==='/api/mic/request'){const a=state.apps.get(b.app_id);if(!a||!a.authorized||!a.mic)return json(res,403,{ok:false,error:'mic_not_authorized'});if(state.mic&&state.mic.expires>Date.now())return json(res,409,{ok:false,error:'mic_busy',holder:state.mic.app_id});state.mic={app_id:b.app_id,voice_session_id:b.voice_session_id,expires:Date.now()+30000};return json(res,200,{ok:true,mic:state.mic})}if(u==='/api/mic/release'){if(!state.mic||state.mic.app_id!==b.app_id)return json(res,404,{ok:false,error:'mic_not_held'});state.mic=null;return json(res,200,{ok:true})}if(u==='/api/mic')return json(res,200,{ok:true,mic:state.mic&&state.mic.expires>Date.now()?state.mic:null});return json(res,404,{ok:false,error:'not_found'})}

function proxyAudioArk(req,res){
  const target=process.env.OMB_AUDIO_URL, tok=process.env.OMB_AUDIO_TOKEN;
  if(!target) return json(res,502,{ok:false,error:'audio_proxy_unconfigured'});
  const chunks=[]; req.on('data',c=>chunks.push(c));
  req.on('end',async()=>{
    const body=Buffer.concat(chunks);
    if(body.length>12*1024*1024) return json(res,413,{ok:false,error:'audio_too_large'});
    try{
      const headers={'content-type':req.headers['content-type']||'application/octet-stream'};
      if(tok) headers.authorization='Bearer '+tok;
      const r=await fetch(target,{method:'POST',headers,body});
      const text=await r.text();
      res.writeHead(r.status,{'content-type':r.headers.get('content-type')||'application/json','cache-control':'no-store','access-control-allow-origin':'*','access-control-allow-methods':'GET, POST, OPTIONS','access-control-allow-headers':'content-type'});
      res.end(text);
    }catch(e){ json(res,502,{ok:false,error:'audio_proxy_unavailable'}); }
  });
}
http.createServer(async(req,res)=>{if(req.method==='OPTIONS')return json(res,204,{});const u=req.url.split('?')[0];try{if(req.method==='POST'&&u==='/api/transcribe')return proxyAudioArk(req,res); if(u.startsWith('/api/'))return await api(req,res,u);if(u==='/healthz')return json(res,200,{ok:true,service:'vincham-gate'});let f=path.join(root,u==='/'?'/index.html':u);if(!f.startsWith(root)||!fs.existsSync(f))return json(res,404,{ok:false,error:'not_found'});res.writeHead(200,{'content-type':f.endsWith('.html')?'text/html':'text/javascript','cache-control':'no-store'});fs.createReadStream(f).pipe(res)}catch(e){json(res,500,{ok:false,error:'server_error'})}}).listen(PORT,'0.0.0.0');
