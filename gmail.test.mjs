import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {hash} from './worker.mjs'
import worker from './worker.mjs'
import {sweep} from './gmail.mjs'
import {createHmac} from 'node:crypto'
test('Gmail verification, cross-library isolation, webhook delivery, retries and stop',async t=>{
 const db=new DatabaseSync(':memory:')
 for(const file of ['schema.sql','push.sql','gmail.sql'])db.exec(readFileSync(file,'utf8'))
 const env={DATA_KEY:'13'.repeat(32),IG_ID:'bot',META_SECRET:'meta',GMAIL_SENDER:JSON.stringify({sender:'demo@gmail.com',refresh_token:'fake'}),DB:{prepare:q=>({bind:(...a)=>{
   const s=db.prepare(q)
   return {run:()=>({meta:s.run(...a)}),first:()=>s.get(...a),all:()=>({results:s.all(...a)})}
 }})}}
 const origin='https://example.com'
 const call=(cookie,path,f)=>worker.fetch(new Request(origin+path,{method:f?'POST':'GET',headers:{origin,cookie:'__Host-owner='+cookie},body:f?new URLSearchParams(f):undefined}),env)
 const mail=[]
 let fail=false
 t.mock.method(globalThis,'fetch',async(url,options)=>{
   if(url.includes('oauth2.'))return Response.json({access_token:'access',expires_in:3600})
   if(fail)return Response.json({error:{}},{status:503})
   const [headers,body]=Buffer.from(JSON.parse(options.body).raw,'base64url').toString().split('\r\n\r\n')
   mail.push({headers,body:Buffer.from(body,'base64').toString()})
   return Response.json({id:'sent'})
 })
 assert.match(await (await call('','/')).text(),/Verify Gmail/)
 assert.equal((await call('anon','/mail/start',{email:'a@gmail.com'})).status,403)
 for(const key of ['a','b']){
   const peer=createHmac('sha256',Buffer.from(env.DATA_KEY,'hex')).update('peer:'+key).digest('hex')
   db.prepare('INSERT INTO accounts VALUES(?,?,NULL,0)').run(hash(key),peer)
   const setupPage=await (await call(key,'/')).text()
   assert.match(setupPage,/Get reels in your chat[\s\S]+Optional Gmail delivery/)
   assert.equal((setupPage.match(/id="setup"/g)||[]).length,1)
   assert.equal((await call(key,'/mail/start',{email:key+'@gmail.com'})).status,303)
   const code=mail.at(-1).body.match(/\d{6}/)[0]
   assert.equal((await call(key,'/mail/verify',{code:'000000'})).status,200)
   assert.equal((await call(key,'/mail/verify',{code})).status,303)
   assert.match(await (await call(key,'/')).text(),/Copy setup/)
 }
 const route=db.prepare('SELECT route FROM mail_routes WHERE owner=?').get(hash('a')).route
 const body=JSON.stringify({object:'instagram',entry:[{messaging:[{sender:{id:'a'},recipient:{id:'bot'},timestamp:Date.now(),message:{mid:'1',text:'question',attachments:[{type:'ig_reel',payload:{title:'abc '.repeat(55),permalink:'https://www.instagram.com/reel/test/'}}]}}]}]})
 const hook=()=>worker.fetch(new Request(origin+'/webhook',{method:'POST',headers:{'x-hub-signature-256':'sha256='+createHmac('sha256','meta').update(body).digest('hex')},body}),env,{waitUntil:p=>jobs.push(p)})
 const jobs=[]
 assert.equal((await hook()).status,200)
 await hook()
 db.exec('UPDATE mail_jobs SET due=0')
 fail=true
 await sweep(env)
 assert.equal(db.prepare('SELECT status FROM mail_jobs').get().status,'pending')
 fail=false
 db.exec('UPDATE mail_jobs SET due=0')
 await Promise.all([sweep(env),sweep(env)])
 assert.equal(mail.length,3)
 assert.ok(mail[2].headers.includes('To: a@gmail.com'))
 assert.ok(mail[2].headers.includes('SaveItWithDot-'+route))
 assert.equal(JSON.parse(mail[2].body).caption.join(''),'abc '.repeat(55))
 assert.equal(JSON.parse(mail[2].body).note,'question')
 assert.match(await (await call('a','/mail/test',{})).text(),/Gmail accepted test/)
 assert.equal(mail.length,4)
 assert.match(JSON.parse(mail[3].body).caption,/Connection test/)
 assert.ok(mail[3].headers.includes('To: a@gmail.com'))
 await call('a','/mail/stop',{})
 assert.equal(db.prepare('SELECT count(*) n FROM mail_jobs').get().n,0)
 assert.equal(db.prepare('SELECT owner FROM mail_routes').get().owner,hash('b'))
 await Promise.all(jobs)
 assert.equal(mail.length,4)
 db.close()
})
