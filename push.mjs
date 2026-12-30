import {createHmac,timingSafeEqual} from 'node:crypto'
import {Buffer} from 'node:buffer'
import {hash,token,sql,encrypt,decrypt,read} from './worker.mjs'
const name='reel.saved'
const empty={type:'object',properties:{},additionalProperties:false}
const fields=['link','caption','note','sharedAt','updatedAt']
const definition={name,description:'A new Instagram reel was saved. Includes the note available at delivery. Later edits do not trigger events.',delivery:['webhook'],inputSchema:empty,payloadSchema:{type:'object',properties:Object.fromEntries(fields.map(f=>[f,{type:'string'}])),required:fields,additionalProperties:false}}
const tool={name:'recent_reels',description:'Read the 10 newest saved Instagram reels and personal notes from your paired library.',inputSchema:empty,annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false,idempotentHint:true}}
const validSecret=s=>typeof s==='string'&&/^whsec_[A-Za-z0-9+/]{32,86}={0,2}$/.test(s)&&Buffer.from(s.slice(6),'base64').length<=64
function checkURL(s){
 const u=new URL(s)
 if(u.protocol!=='https:'||u.username||u.password||u.hash||u.port||!['connectors.api.openai.com','chatgpt.com','api.openai.com','chat.openai.com','chatgpt.openai.com'].includes(u.hostname))throw Error('callback')
}
async function send(dest,id,event,eventId){
 checkURL(dest.url)
 const body=JSON.stringify(event),time=String(Math.floor(Date.now()/1000))
 const secrets=[dest.secret]
 if(dest.old&&dest.until>Date.now())secrets.push(dest.old)
 const signature=secrets.map(k=>'v1,'+createHmac('sha256',Buffer.from(k.slice(6),'base64')).update(eventId+'.'+time+'.'+body).digest('base64')).join(' ')
 const response=await fetch(dest.url,{method:'POST',body,redirect:'manual',signal:AbortSignal.timeout(4800),headers:{'Content-Type':'application/json','webhook-id':eventId,'webhook-timestamp':time,'webhook-signature':signature,'X-MCP-Subscription-Id':id}})
 if(response.status>=300&&response.status<400)throw Error('Callback redirects are forbidden')
 return response
}
export async function rpc(req,env,ctx){
 if(req.method!=='POST')return new Response(null,{status:405})
 const {method,id,params:p={}}=await req.json()
 const count=async label=>{try{await sql(env,'INSERT INTO rpc_counts(method,n) VALUES(?,1) ON CONFLICT(method) DO UPDATE SET n=n+1',label).run()}catch{}}
 if(['initialize','server/discover','events/list','events/subscribe','events/unsubscribe','tools/list','tools/call'].includes(method))await count(method)
 const json=x=>Response.json({jsonrpc:'2.0',id,...x},{headers:{'Cache-Control':'no-store'}})
 const result=result=>json({result}),error=async(code,message,data)=>{
   if(method==='events/subscribe')await count('subscribe: '+message)
   return json({error:{code,message,data}})
 }
 if(method==='notifications/initialized')return new Response(null,{status:202})
 if(method==='initialize')return result({protocolVersion:['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(p.protocolVersion)?p.protocolVersion:'2025-03-26',serverInfo:{name:'save-it-with-dot',version:'1.0.0'},capabilities:{tools:{},events:{}}})
 if(method==='server/discover')return result({resultType:'complete',supportedVersions:['2026-07-28'],capabilities:{tools:{},events:{}}})
 if(method==='ping')return result({})
 if(method==='tools/list')return result({tools:[tool]})
 if(method==='events/list')return result({events:[definition]})
 const owner=ctx.props?.owner
 if(!owner||owner!==ctx.auth.userId||!ctx.auth.scope.includes('reels.read'))return error(-32001,'Connect your library')
 const grant='grant:'+owner+':'+ctx.auth.token.split(':')[1]
 if(!await env.OAUTH_KV.get(grant)||!await sql(env,'SELECT 1 FROM accounts WHERE owner=? AND peer IS NOT NULL',owner).first())return error(-32001,'Reconnect your library')
 if(method==='tools/call'&&p.name===tool.name)return result({content:[{type:'text',text:JSON.stringify((await read(env,owner)).slice(0,10))}]})
 if(!['events/subscribe','events/unsubscribe'].includes(method))return error(-32601,'Unknown method')
 const d=p.delivery
 if(p.name!==name||Object.keys(p.arguments||{}).length||d?.mode!=='webhook'||typeof d.url!=='string')return error(-32602,'Invalid subscription')
 const sub='sub_'+hash(JSON.stringify([owner,d.url,name,{}]))
 if(method==='events/unsubscribe'){
   await sql(env,'DELETE FROM reel_subs WHERE owner=? AND id=?',owner,sub).run()
   return result({})
 }
 if(!validSecret(d.secret)||p.ttlMs!=null&&(!Number.isSafeInteger(p.ttlMs)||p.ttlMs<=0))return error(-32602,'Invalid signing key or duration')
 const now=Date.now(),expires=now+Math.min(p.ttlMs??86400000,7*86400000)
 const old=await sql(env,'SELECT * FROM reel_subs WHERE owner=? AND id=?',owner,sub).first()
 const previous=old&&await decrypt(env.DATA_KEY,sub,old.destination)
 const dest={url:d.url,secret:d.secret}
 if(previous&&previous.secret!==d.secret){dest.old=previous.secret;dest.until=now+300000}
 else if(previous?.until>now){dest.old=previous.old;dest.until=previous.until}
 let verified=old?.verified||0
 if(verified<now-600000||previous?.secret!==dest.secret||old?.grant_key!==grant){
   let stage='url'
   try{
     stage='send'
     const challenge=token()
     const response=await send(dest,sub,{type:'verification',challenge},'verify_'+token())
     stage='challenge '+response.status
     if(!response.ok||!timingSafeEqual(Buffer.from(challenge),Buffer.from((await response.json()).challenge)))throw Error()
     verified=now
   }catch{await count(stage);return error(-32015,'CallbackEndpointError',{reason:'challenge_failed'})}
 }
 await sql(env,`INSERT INTO reel_subs(id,owner,grant_key,destination,verified,expires,start_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET grant_key=excluded.grant_key,destination=excluded.destination,verified=excluded.verified,expires=excluded.expires`,sub,owner,grant,await encrypt(env.DATA_KEY,sub,dest),verified,expires,now).run()
 await count('verified')
 return result({id:sub,refreshBefore:new Date(expires).toISOString(),cursor:null,truncated:false})
}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
export async function dispatch(env,owner,received,keys,wait=delay){
 const subs=await sql(env,'SELECT * FROM reel_subs WHERE owner=? AND expires>?',owner,Date.now()).all()
 if(!subs.results.length)return
 await wait(2200)
 const rows=await read(env,owner)
 for(const s of subs.results)for(const item of rows){
   if(received<s.start_at||!keys.has(item.key))continue
   const eventId='evt_'+hash(s.id+item.key)
   const payload={eventId,name,timestamp:item.updatedAt,data:{link:item.link||'',caption:item.title,note:item.note,sharedAt:item.sharedAt,updatedAt:item.updatedAt}}
   for(const ms of [0,800,2600]){
     if(ms)await wait(ms)
     const current=await sql(env,'SELECT s.destination FROM reel_subs s JOIN oauth_store o ON o.k=s.grant_key WHERE s.id=? AND s.owner=? AND s.expires>? AND (o.expires IS NULL OR o.expires>?)',s.id,owner,Date.now(),Date.now()).first()
     if(!current)break
     const locked=await sql(env,'INSERT INTO push_jobs VALUES(?,?,0,?,1) ON CONFLICT(sub,event) DO UPDATE SET attempts=attempts+1,due=excluded.due WHERE status=0 AND due<=? AND attempts<3',s.id,eventId,Date.now()+6500,Date.now()).run()
     if(!locked.meta.changes)break
     let status=0
     try{status=(await send(await decrypt(env.DATA_KEY,s.id,current.destination),s.id,payload,eventId)).status}catch{}
     const done=status>=200&&status<300||[410,413].includes(status)
     await sql(env,'UPDATE push_jobs SET status=?,due=0 WHERE sub=? AND event=?',done?status:0,s.id,eventId).run()
     await sql(env,'UPDATE reel_subs SET last_status=?,last_attempt=?,expires=CASE WHEN ?=410 THEN 0 ELSE expires END WHERE id=?',status,Date.now(),status,s.id).run()
     if(done)break
   }
 }
}
