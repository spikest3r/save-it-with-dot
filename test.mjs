import test from 'node:test'
import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import {library,signed,extract} from './library.mjs'
test('signature binds the exact bytes',()=>{
 const sig='sha256='+createHmac('sha256','key').update('body').digest('hex')
 assert.ok(signed('body',sig,'key'))
 assert.ok(!signed('changed',sig,'key'))
 assert.ok(!signed('body',undefined,'key'))
})
test('links exclude tracking and temporary CDN credentials',()=>{
 assert.equal(extract({text:'https://www.instagram.com/reel/ABC/?igsh=secret'})[0].link,'https://www.instagram.com/reel/ABC/')
 assert.equal(extract({attachments:[{type:'ig_reel',payload:{url:'https://cdn.example.com/?token=private'}}]})[0].link,null)
})
test('two independent inboxes, pairing, retries and deletion',async()=>{
 const db=library(':memory:',Buffer.alloc(32),'bot')
 const dm=(id,mid,message,recipient='bot')=>db.ingest({object:'instagram',entry:[{messaging:[{sender:{id},recipient:{id:recipient},message:{mid,...message}}]}]})
 const reel=title=>({attachments:[{type:'ig_reel',payload:{title}}]})
 for(const id of ['a','b']){
  db.login(id,id+'@example.com','token-'+id)
  assert.throws(()=>db.pair(id,'other@example.com'))
  const text='connect '+db.pair(id,id+'@dotmail.com')
  dm(id,'0',{text})
  dm('intruder','1',{text})
  dm(id,'2',reel(id))
  dm(id,'2',reel(id))
  dm(id,'3',reel('wrong'),'wrong')
  dm('intruder','4',reel('spam'))
  assert.deepEqual(db.list(id).map(r=>r.data[0].title),[id])
 }
 await db.drain(async(u,refresh,data)=>{
  assert.equal(refresh,'token-'+data[0].title)
  assert.equal(u.dest,data[0].title+'@dotmail.com')
  if(u.uid==='a')throw Error('outage')
 })
 assert.equal(db.list('b')[0].status,'sent')
 assert.equal(db.list('a')[0].tries,1)
 assert.equal(db.list('a')[0].status,'pending')
 db.remove('a')
 assert.equal(db.list('a').length,0)
 assert.equal(db.list('b').length,1)
 db.close()
})

test('Meta webhook challenge, signed delivery and rejection of altered bodies', async t=>{
 const recipient='17841471336046317'
 const env={HOST:'127.0.0.1',PORT:'0',BASE_URL:'https://test.example',IG_ID:recipient,IG_HANDLE:'saveitwithdot',META_SECRET:'fixture',VERIFY_TOKEN:'check',DATA_KEY:'01'.repeat(32),DB_PATH:':memory:',GOOGLE_ID:'fake',GOOGLE_SECRET:'fake'}
 const old={...process.env}
 Object.assign(process.env,env)
 const {server}=await import('./server.mjs')
 t.after(()=>{server.close();for(const key in env)if(key in old)process.env[key]=old[key];else delete process.env[key]})
 if(!server.listening)await new Promise(resolve=>server.once('listening',resolve))
 const url='http://127.0.0.1:'+server.address().port+'/webhook'
 const verify=token=>fetch(url+'?hub.mode=subscribe&hub.challenge=987&hub.verify_token='+token)
 assert.equal((await verify('wrong')).status,403)
 assert.equal(await (await verify('check')).text(),'987')
 const body=JSON.stringify({object:'instagram',entry:[{messaging:[{sender:{id:'test'},recipient:{id:recipient},message:{mid:'demo',attachments:[{type:'ig_reel',payload:{title:'Ramen'}}]}}]}]})
 const signature='sha256='+createHmac('sha256',env.META_SECRET).update(body).digest('hex')
 const post=data=>fetch(url,{method:'POST',body:data,headers:{'x-hub-signature-256':signature}})
 assert.equal((await post(body+' ')).status,403)
 assert.equal((await post(body)).status,200)
})
test('local saves stay per browser and never queue Gmail delivery',async()=>{
 const db=library(':memory:',Buffer.alloc(32),'bot')
 for(const id of ['alpha','beta']){
  db.login(id,'','')
  const code=db.pairLocal(id)
  const messaging=[{text:'connect '+code},{attachments:[{type:'ig_reel',payload:{title:id}}]}].map((m,i)=>({sender:{id},recipient:{id:'bot'},message:{...m,mid:String(i)}}))
  db.ingest({object:'instagram',entry:[{messaging}]})
  assert.equal(db.user(id).ig,id)
 }
 let emailAttempts=0
 await db.drain(async()=>{emailAttempts++})
 assert.equal(emailAttempts,0)
 for(const id of ['alpha','beta'])assert.deepEqual(db.list(id).map(r=>r.data[0].title),[id])
 db.close()
})
test('inbox imports are private, deduplicated and reject outside URLs',async()=>{
 const {DatabaseSync}=await import('node:sqlite')
 const {mkdtempSync,rmSync}=await import('node:fs')
 const {join}=await import('node:path')
 const {tmpdir}=await import('node:os')
 const dir=mkdtempSync(join(tmpdir(),'dot-test-'))
 const file=join(dir,'test.db'),db=library(file,Buffer.alloc(32),'bot')
 try{
 db.login('owner','','');db.login('other','','')
 const setup=new DatabaseSync(file)
 setup.prepare('INSERT INTO inbox_verified VALUES(?,?,?)').run('owner','tester',Date.now());setup.close()
 const link='https://www.instagram.com/reel/test123/'
 db.importLink('owner',link+'?igsh=private','ramen')
 db.importLink('owner',link,'ramen in Portland')
 assert.equal(db.list('owner').length,1)
 assert.equal(db.list('owner')[0].data[0].link,link)
 assert.equal(db.list('other').length,0)
 assert.throws(()=>db.importLink('other',link,'not authorized'))
 assert.throws(()=>db.importLink('owner','https://example.com/reel/test','bad'))
 }finally{db.close();rmSync(dir,{recursive:true})}
})
test('inbox recovery checks the original code time and excludes other senders',async()=>{
 const {readInbox}=await import('./inbox.mjs')
 const {DatabaseSync}=await import('node:sqlite')
 const {mkdtempSync,rmSync}=await import('node:fs')
 const {tmpdir}=await import('node:os')
 const {join}=await import('node:path')
 const dir=mkdtempSync(join(tmpdir(),'dot-inbox-')),file=join(dir,'test.db')
 const db=library(file,Buffer.alloc(32),'17841471336046317')
 try{
 db.login('owner','','')
 const setup=new DatabaseSync(file)
 setup.prepare('INSERT INTO inbox_verified VALUES(?,?,?)').run('owner','example_user',Date.now());setup.close()
 const code=db.pairLocal('owner')
 const message={id:'one',created_time:new Date().toISOString(),from:{id:'99'},message:'connect '+code}
 const reel={...message,id:'two',message:'',shares:{data:[{link:'https://www.instagram.com/reel/XYZ/',name:'Skating'}]}}
 const mock=async url=>Response.json(url.href.startsWith('https://graph.facebook.com/v27.0/me/assigned_instagram_accounts?')?{data:[{username:'saveitwithdot',id:'17841471336046317'}]}:url.pathname.endsWith('/17841471336046317/conversations')?{data:[{id:'thread',participants:{data:[{username:'saveitwithdot'},{username:'example_user',id:'99'}]}}]}:{messages:{data:[reel,message,{...reel,id:'other',from:{id:'100'}}]}})
 message.created_time=new Date(Date.now()-900000).toISOString()
 await assert.rejects(readInbox(db,'example_user','test',mock),/proof/)
 message.created_time=new Date().toISOString()
 assert.equal(await readInbox(db,'example_user','test',mock),1)
 assert.equal(await readInbox(db,'example_user','test',mock),1)
 assert.equal(db.list('owner')[0].data[0].link,'https://www.instagram.com/reel/XYZ/')
 }finally{db.close();rmSync(dir,{recursive:true})}
})

