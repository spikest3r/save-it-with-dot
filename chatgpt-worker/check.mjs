import {Miniflare} from 'miniflare'
import {readFileSync} from 'node:fs'
import {randomBytes,createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const live=process.argv.includes('--live')
const root='https://save-it-with-dot.tonghezhang0.workers.dev'
const mf=live?null:new Miniflare({modules:true,script:readFileSync('chatgpt-worker/main.mjs','utf8'),compatibilityDate:'2026-01-01',compatibilityFlags:['nodejs_compat','global_fetch_strictly_public'],d1Databases:['DB'],bindings:{DATA_KEY:'12'.repeat(32),REVIEW_PASSWORD:'fixture-only',CHATGPT_ENABLED:'true'},outboundService:async req=>{
 assert.equal(req.url,'https://connectors.api.openai.com/fixture')
 const payload=await req.json()
 return Response.json({challenge:payload.challenge})
}})
const get=(p,options={})=>(live?fetch:mf.dispatchFetch.bind(mf))(root+p,{redirect:'manual',...options})
const send=(p,body,cookie='')=>get(p,{method:'POST',headers:{origin:root,cookie,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body).toString()})
const post=(p,body,headers={})=>get(p,{method:'POST',headers:{origin:root,'Content-Type':'application/json',...headers},body:JSON.stringify(body)})
let cookie,fixture=false
try{
 if(!live){
 const db=await mf.getD1Database('DB')
 for(const f of ['schema.sql','push.sql'])await db.exec(readFileSync(f,'utf8').trim())
 await db.exec("CREATE TABLE sessions(token TEXT PRIMARY KEY, owner TEXT REFERENCES accounts(owner) ON DELETE CASCADE, pairing TEXT UNIQUE, label TEXT NOT NULL DEFAULT 'Browser', created INTEGER NOT NULL, expires INTEGER NOT NULL);\nCREATE TABLE deliveries(sub TEXT NOT NULL REFERENCES reel_subs(id) ON DELETE CASCADE, item TEXT NOT NULL, at INTEGER NOT NULL, due INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending', PRIMARY KEY(sub,item));")
 }
 for(const p of ['/','/chatgpt','/support','/privacy','/terms','/review','/data-deletion']){
 const r=await get(p), html=await r.text()
 if(r.status!==200||/claude|anthropic/i.test(html))throw Error('Check '+p+' status '+r.status+' old branding '+/claude|anthropic/i.test(html))
 if(p==='/'&&!html.includes('Connect ChatGPT'))throw Error('missing setup')
 }
 console.log('Public pages OK')
 assert.equal((await get('/claude')).headers.get('location')?.endsWith('/chatgpt'),true)
 const demo=await send('/review',{username:'reviewer',password:live?readFileSync('reviewer.secret','utf8').trim():'fixture-only'})
 assert.equal(demo.status,303)
 cookie=demo.headers.get('set-cookie').split(';')[0]
 const home=await (await get('/',{headers:{cookie}})).text()
 fixture=home.includes('fictional reels')&&home.includes('Cedar Ramen')&&home.includes('Send a sample reel')
 assert.ok(fixture,'Missing reviewer fixture')
 const redirect_uri='https://chatgpt.com/connector_platform_oauth_redirect'
 const reg=await post('/register',{client_name:'Save It With Dot QA',redirect_uris:[redirect_uri],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']})
 assert.equal(reg.status,201)
 const {client_id}=await reg.json()
 const verifier=randomBytes(40).toString('base64url')
 const scope='reels.read offline_access',resource=root+'/mcp'
 const path='/authorize?'+new URLSearchParams({client_id,redirect_uri,response_type:'code',scope,resource,state:'test',code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')})
 const response=await get(path,{headers:{cookie}})
 const html=await response.text()
 const handle=html.match(/name="handle"[^>]*value="([^"]+)"/)?.[1]
 assert.ok(handle,'Check consent form')
 const jar=cookie+'; '+response.headers.get('set-cookie').split(';')[0]
 const approval=await send('/authorize',[['handle',handle],['decision','approve'],['scope','reels.read'],['scope','offline_access']],jar)
 const code=new URL(approval.headers.get('location')).searchParams.get('code')
 const t=await send('/token',{grant_type:'authorization_code',code,code_verifier:verifier,client_id,redirect_uri,resource})
 const {access_token}=await t.json()
 assert.ok(access_token)
 console.log('Reviewer login, DCR and OAuth PKCE OK')
 async function rpc(method,params={}){
 const response=await post('/mcp',{jsonrpc:'2.0',id:1,method,params},{authorization:'Bearer '+access_token})
 const data=await response.json()
 if(!data.result||data.result.isError)throw Error(method+' failed '+response.status)
 return data.result
 }
 assert.ok((await rpc('initialize')).capabilities.events)
 assert.ok((await rpc('server/discover')).capabilities.events)
 assert.equal((await rpc('events/list')).events[0].name,'reel.saved')
 assert.deepEqual((await rpc('tools/list')).tools.map(t=>t.name).sort(),['recent_reels','search_reels'])
 const query=async q=>(await rpc('tools/call',q?{name:'search_reels',arguments:{query:q}}:{name:'recent_reels',arguments:{}})).structuredContent.reels
 assert.equal((await query()).length,4)
 assert.match((await query('ramen'))[0].caption,/Cedar Ramen/)
 assert.equal((await query('Cedar'))[0].note,'Try the miso bowl.')
 assert.equal((await query('lakeside'))[0].note,'Weekend idea')
 assert.equal((await query('telescope')).length,0)
 console.log('Five sample lookups and event discovery OK')
 if(!live){
 const sub=await rpc('events/subscribe',{name:'reel.saved',arguments:{},delivery:{mode:'webhook',url:'https://connectors.api.openai.com/fixture',secret:'whsec_'+randomBytes(32).toString('base64')}})
 assert.ok(sub.id)
 console.log('Simulated subscription verified')
 }
 assert.equal((await send('/sample-event',{},cookie)).status,303)
 assert.match((await query())[0].caption,/Sample reel/)
 console.log('Sample event saved')
}finally{
 if(fixture)assert.equal((await send('/delete',{confirm:'on'},cookie)).status,303)
 await mf?.dispose()
}
