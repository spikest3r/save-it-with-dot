import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {createHmac,randomBytes} from 'node:crypto'
import {rpc,dispatch} from './push.mjs'
import {encrypt} from './worker.mjs'
test('verify callback, filter by grant, sign, retry, deduplicate, unsubscribe',async t=>{
 const db=new DatabaseSync(':memory:')
 for(const file of ['schema.sql','push.sql'])db.exec(readFileSync(file,'utf8'))
 const env={DATA_KEY:'12'.repeat(32),OAUTH_KV:{get:async()=>true},DB:{prepare:q=>({bind:(...args)=>{
   const s=db.prepare(q)
   return {run:()=>({meta:s.run(...args)}),first:()=>s.get(...args),all:()=>({results:s.all(...args)})}
 }})}}
 db.exec("INSERT INTO accounts(owner,peer) VALUES('A','x'),('B','y'); INSERT INTO oauth_store(k,v) VALUES('grant:A:g','ok')")
 const key=randomBytes(32)
 const delivery={mode:'webhook',secret:'whsec_'+key.toString('base64'),url:'https://connectors.api.openai.com/test'}
 const invoke=async(method,params={name:'reel.saved',arguments:{},delivery})=>(await rpc(new Request('https://test.invalid/mcp',{method:'POST',body:JSON.stringify({id:1,method,params})}),env,{props:{owner:'A'},auth:{userId:'A',token:'A:g:x',scope:['reels.read']}})).json()
 const original=global.fetch
 t.after(()=>{global.fetch=original;db.close()})
 let verified=0,events=[]
 global.fetch=async(url,{headers,body,redirect})=>{
   assert.equal(redirect,'manual')
   const hmac=createHmac('sha256',key).update(headers['webhook-id']+'.'+headers['webhook-timestamp']+'.'+body).digest('base64')
   assert.equal(headers['webhook-signature'],'v1,'+hmac)
   const obj=JSON.parse(body)
   if(obj.type==='verification'){verified++;return Response.json({challenge:obj.challenge})}
   events.push(obj);return new Response(null,{status:events.length===1?503:202})
 }
 const bad=await invoke('events/subscribe',{name:'reel.saved',delivery:{...delivery,url:'http://localhost'}})
 assert.equal(bad.error.code,-32015)
 assert.equal((await invoke('events/subscribe',{name:'reel.saved',delivery:{...delivery,url:'https://connectors.api.openai.com.example.org/test'}})).error.code,-32015)
 const sub=await invoke('events/subscribe')
 assert.ok(sub.result.id)
 assert.equal((await invoke('events/subscribe')).result.id,sub.result.id)
 assert.equal(verified,1)
 const at=Date.now()
 db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?)').run('A','1',at,at,'reel',await encrypt(env.DATA_KEY,'A1',[{title:'ramen',note:'8 pm',link:'https://www.instagram.com/reel/demo/'}]))
 for(const id of ['B','A','A'])await dispatch(env,id,at,new Set(['1.0']),async()=>{})
 db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?)').run('A','2',at+100,at+100,'note',await encrypt(env.DATA_KEY,'A2',{text:'late reply',reply:'1'}))
 await dispatch(env,'A',at,new Set(['1.0']),async()=>{})
 assert.equal(events.length,2)
 assert.equal(events[0].eventId,events[1].eventId)
 assert.equal(events[0].data.note,'8 pm')
 await invoke('events/unsubscribe')
 assert.equal(db.prepare('SELECT count(*) n FROM reel_subs').get().n,0)
})
