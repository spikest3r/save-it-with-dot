import {Miniflare} from 'miniflare'
import {build} from 'esbuild'
import {readFileSync} from 'node:fs'
import {createHash,randomBytes} from 'node:crypto'
import assert from 'node:assert/strict'
const source=await build({entryPoints:['main.mjs'],format:'esm',bundle:true,write:false,platform:'neutral',mainFields:['main'],conditions:['workerd','worker','import'],external:['node:*','cloudflare:*']})
const mf=new Miniflare({modules:true,script:source.outputFiles[0].text,compatibilityDate:'2026-01-01',compatibilityFlags:['nodejs_compat','global_fetch_strictly_public'],d1Databases:['DB'],
 bindings:{DATA_KEY:'12'.repeat(32),REVIEW_PASSWORD:'fixture-only',OPENAI_DOMAIN_CHALLENGE:'local-test-only'},
 outboundService:async req=>{
   assert.equal(req.url,'https://connectors.api.openai.com/fixture')
   const body=await req.json()
   assert.equal(body.type,'verification')
   return Response.json({challenge:body.challenge})
 }})
const root='https://save-it-with-dot.tonghezhang0.workers.dev'
const get=async (p,init={})=>mf.dispatchFetch(root+p,{redirect:'manual',...init})
const post=(p,body,headers={})=>get(p,{method:'POST',headers:{origin:root,'Content-Type':'application/json',...headers},body:JSON.stringify(body)})
const sha=s=>createHash('sha256').update(s)
try{
 const challenge=await get('/.well-known/openai-apps-challenge')
 assert.equal(challenge.status,200)
 assert.equal(await challenge.text(),'local-test-only')
 for(const path of ['/','/support','/terms','/privacy','/data-deletion','/review']){
   const response=await get(path)
   assert.equal(response.status,200,path)
   assert.doesNotMatch(await response.text(),/Claude/i)
 }
 const db=await mf.getD1Database('DB')
 for(const file of ['schema.sql','push.sql'])await db.exec(readFileSync(file,'utf8').trim())
 const review=password=>get('/review',{method:'POST',headers:{origin:root,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({password}).toString()})
 assert.equal((await review('wrong')).status,403)
 const demo=await review('fixture-only')
 assert.equal(demo.status,303)
 const demoCookie=demo.headers.get('set-cookie').split(';')[0]
 const demoHtml=await (await get('/',{headers:{cookie:demoCookie}})).text()
 for(const sample of ['Cedar Ramen','Try the miso bowl.','lakeside walk','Send a sample reel'])assert.ok(demoHtml.includes(sample))
 assert.ok(!demoHtml.includes('telescope'))
 const cookie=demoCookie
 await db.prepare('INSERT INTO accounts(owner,peer) VALUES(?,?)').bind(sha('b'.repeat(64)).digest('hex'),'test').run()
 const redirect_uri='https://chatgpt.com/connector_platform_oauth_redirect'
 const metadata=await get('/.well-known/oauth-authorization-server')
 console.log('discovery',metadata.status)
 assert.equal(metadata.status,200)
 const reg=await post('/register',{client_name:'Test client',redirect_uris:[redirect_uri],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']})
 console.log('reg',reg.status)
 assert.equal(reg.status,201)
 const {client_id}=await reg.json()
 const verifier=randomBytes(40).toString('base64url')
 const scope='reels.read offline_access',resource=root+'/mcp'
 const authorize='/authorize?'+new URLSearchParams({client_id,redirect_uri,response_type:'code',scope,resource,state:'test',code_challenge_method:'S256',code_challenge:sha(verifier).digest('base64url')})
 const first=await get(authorize)
 assert.match(await first.text(),/Get my Instagram code/)
 assert.equal(first.headers.get('set-cookie'),null)
 const script=await (await get('/setup.js')).text()
 new Function(script)
 const a=await get(authorize,{headers:{cookie}})
 const html=await a.text()
 console.log('consent',a.status,html.includes('Allow access'))
 const handle=html.match(/name="handle" type="hidden" value="([^"]+)"/)?.[1]
 assert.ok(handle)
 const jar=cookie+'; '+a.headers.get('set-cookie').split(';')[0]
 const submit=(p,body)=>get(p,{method:'POST',headers:{origin:root,cookie:jar,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body).toString()})
 const approval=await submit('/authorize',[['handle',handle],['decision','approve'],['scope','reels.read'],['scope','offline_access']])
 console.log('approval',approval.status)
 const code=new URL(approval.headers.get('location')).searchParams.get('code')
 const t=await submit('/token',{grant_type:'authorization_code',code,code_verifier:verifier,client_id,redirect_uri,resource})
 console.log('token',t.status)
 const {access_token}=await t.json()
 assert.ok(access_token)
 for(const method of ['initialize','server/discover','events/list','tools/list','tools/call']){
 const response=await post('/mcp',{jsonrpc:'2.0',id:1,method,params:{name:'recent_reels'}},{authorization:'Bearer '+access_token})
 const data=await response.json()
 console.log(method,response.status,Object.keys(data.result||{}),data.error?.message)
 assert.ok(data.result)
 if(['initialize','server/discover'].includes(method))assert.ok(data.result.capabilities.events)
 if(method==='events/list')assert.equal(data.result.events[0].name,'reel.saved')
 if(method==='tools/list'){
   assert.deepEqual(data.result.tools.map(t=>t.name),['recent_reels'])
   assert.equal(data.result.tools[0].annotations.readOnlyHint,true)
 }
 if(method==='tools/call'){
   const records=JSON.parse(data.result.content[0].text)
   assert.equal(records.length,2)
   assert.match(records[0].title,/Cedar Ramen/)
   assert.equal(records[0].note,'Try the miso bowl.')
   assert.match(records[1].title,/lakeside walk/)
   assert.equal(records[1].note,'Weekend idea')
   assert.ok(!JSON.stringify(records).includes('telescope'))
 }
 }
 assert.equal((await db.prepare("SELECT n FROM rpc_counts WHERE method='events/list'").first()).n,1)
 const params={name:'reel.saved',arguments:{},delivery:{mode:'webhook',url:'https://connectors.api.openai.com/fixture',secret:'whsec_'+randomBytes(32).toString('base64')}}
 const subscribe=await post('/mcp',{jsonrpc:'2.0',id:2,method:'events/subscribe',params},{authorization:'Bearer '+access_token})
 assert.ok((await subscribe.json()).result?.id)
 assert.equal((await db.prepare('SELECT count(*) n FROM reel_subs').first()).n,1)
 console.log('Worker callback verification passed')
}finally{await mf.dispose()}
