import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {createHmac} from 'node:crypto'
import worker from './worker.mjs'
import {library} from './library.mjs'
const reel=title=>({attachments:[{type:'ig_reel',payload:{title,permalink:'https://www.instagram.com/reel/Example/'}}]})
const now=Date.now()
const event=(id,mid,m,offset=0)=>({sender:{id},recipient:{id:'bot'},timestamp:now+offset,message:{mid,...m}})
const pack=(...messaging)=>({object:'instagram',entry:[{messaging}]})
test('notes stay with the right sender and reel across reordered deliveries and unsends',()=>{
 const db=library(':memory:',Buffer.alloc(32),'bot')
 for(const id of ['a','b']){
   db.login(id,'','')
   db.ingest(pack(event(id,'pair',{text:'connect '+db.pairLocal(id)})))
 }
 db.ingest(pack(event('a','n',{text:'8 pm'},1000),event('a','n',{text:'8 pm'},1000),event('b','1',reel('B')),event('a','1',{...reel('A'),text:'Tokyo'})))
 assert.equal(db.list('a')[0].data[0].note,'Tokyo\n8 pm')
 assert.equal(db.list('b')[0].data[0].note,'')
 db.ingest(pack(event('a','two',reel('Second'),500),event('a','late',{text:'late'},90000),event('a','specific',{text:'book it',reply_to:{mid:'1'}},100000)))
 assert.equal(db.list('a').find(x=>x.mid==='1').data[0].note,'Tokyo\nbook it')
 assert.equal(db.list('a').find(x=>x.mid==='two').data[0].note,'')
 db.ingest(pack(event('a','specific',{is_deleted:true})))
 assert.equal(db.list('a').find(x=>x.mid==='1').data[0].note,'Tokyo')
 db.close()
})
test('cloud pairing, integrity, encryption, reader consent, isolation, replay rejection and revocation',async()=>{
 const db=new DatabaseSync(':memory:')
 db.exec(readFileSync('schema.sql','utf8'))
 db.exec(readFileSync('push.sql','utf8'))
 const env={DATA_KEY:'12'.repeat(32),META_SECRET:'fixture',VERIFY_TOKEN:'verify',IG_ID:'bot',DB:{prepare:q=>({bind:(...args)=>{
   const s=db.prepare(q)
   return {run:()=>({meta:s.run(...args)}),first:()=>s.get(...args),all:()=>({results:s.all(...args)})}
 }})}}
 const origin='https://test.invalid'
 const call=(path,cookie='',form)=>worker.fetch(new Request(origin+path,{method:form?'POST':'GET',headers:{cookie,origin},body:form?new URLSearchParams(form):undefined}),env)
 const jobs=[]
 const hook=(body,key='fixture')=>worker.fetch(new Request(origin+'/webhook',{method:'POST',headers:{'x-hub-signature-256':'sha256='+createHmac('sha256',key).update(body).digest('hex')},body}),env,{waitUntil:p=>jobs.push(p)})
 const cookie=r=>r.headers.get('set-cookie').split(';')[0]
 const owners={},readers={}
 for(const [path,heading] of [['/privacy','Privacy policy'],['/data-deletion','Delete your data']]){
   const response=await call(path)
   assert.equal(response.status,200)
   assert.equal(response.headers.get('set-cookie'),null)
   assert.ok((await response.text()).includes('<h1>'+heading+'</h1>'))
 }
 assert.equal((await call('/feed')).status,401)
 assert.equal((await hook('{}','wrong')).status,403)
 for(const id of ['A','B']){
   const r=await call('/start','',{}),c=owners[id]=cookie(r)
   const text=(await r.text()).match(/connect [a-f0-9]{24}/)[0]
   const body=JSON.stringify(pack(event(id,'pair',{text}),event(id,'reel',{...reel('<img> '+id),text:'Private '+id}),event(id,'note',{text:'tonight'},100)))
   assert.equal((await hook(body)).status,200)
   assert.equal((await hook(body)).status,200)
   const html=await (await call('/',c)).text()
   assert.match(html,/No active subscription/)
   if(id==='A'){
     db.exec("INSERT INTO oauth_store(k,v) VALUES('grant-test','ok')")
     db.prepare("INSERT INTO reel_subs(id,owner,grant_key,destination,verified,expires,start_at) SELECT 'test',owner,'grant-test','test',?,?,? FROM accounts WHERE peer IS NOT NULL").run(now,now+60000,now)
     assert.match(await (await call('/',c)).text(),/Subscribed. Share a new reel/)
     db.exec("UPDATE reel_subs SET last_status=202,last_attempt=1")
     assert.match(await (await call('/',c)).text(),/ChatGPT accepted the last event/)
   }
   assert.ok(html.includes('&lt;img&gt; '+id)&&!html.includes('<img>'))
   assert.match(html, /id="prompt">[^<]*reel.saved[^<]*Answer questions in my note/)
   assert.doesNotMatch(html,/every 10 minutes/)
   assert.equal((await (await call('/connection',c)).json()).live,id==='A')
   assert.equal((await (await call('/connection')).json()).paired,false)
   env.PUBLIC_PLUGIN_URL='https://chatgpt.com/plugins/fixture'
   if(id==='B')assert.match(await (await call('/',c)).text(),/chatgpt.com\/plugins\/fixture/)
   delete env.PUBLIC_PLUGIN_URL
   const device=await call('/reader','',{}),d=readers[id]=cookie(device)
   assert.equal((await call('/feed',d)).status,401)
   const code=(await device.text()).match(/<code>(\w+)<\/code>/)[1]
   assert.equal((await call('/approve',c,{code})).status,403)
   assert.equal((await call('/approve',c,{code,confirm:'on'})).status,303)
   assert.equal((await call('/approve',c,{code,confirm:'on'})).status,200)
   const items=await (await call('/feed',d)).json()
   assert.equal(items.length,1)
   assert.equal(items[0].note,'Private '+id+'\ntonight')
   assert.equal((await call('/updates',c)).status,401)
   const update=await (await call('/updates',d)).text()
   assert.ok(update.includes('<small>Creator caption</small><b>&lt;img&gt; '+id+'</b>'))
   assert.ok(update.includes('<small>Your Instagram note</small><blockquote>Private '+id+'\ntonight</blockquote>'))
   const revision=update.match(/name=revision value="([a-f0-9]+)"/)[1]
   assert.equal((await call('/updates',d,{revision:'bad'})).status,409)
   assert.equal((await call('/updates',d,{revision})).status,303)
   assert.ok((await (await call('/updates',d)).text()).includes('No new updates.'))
   await hook(JSON.stringify(pack(event(id,'extra',{text:'updated note'},300))))
   assert.ok((await (await call('/updates',d)).text()).includes('updated note'))
   assert.equal((await call('/delete',d,{confirm:'on'})).status,403)
 }
 assert.ok(!JSON.stringify(db.prepare('SELECT * FROM events').all()).includes('Private'))
 await hook(JSON.stringify(pack(event('B','post',{text:'https://www.instagram.com/p/example/'}),event('B','post',{is_deleted:true}))))
 await Promise.all(jobs)
 assert.equal(jobs.length,2,'only a new reel from each sender queues push work')
 await call('/revoke-readers',owners.A,{})
 assert.equal((await call('/feed',readers.A)).status,401)
 assert.equal((await call('/feed',readers.B)).status,200)
 await call('/delete',owners.B,{confirm:'on'})
 assert.equal((await call('/feed',readers.B)).status,401)
 assert.equal(db.prepare('SELECT count(*) n FROM events').get().n,3)
 db.close()
})
