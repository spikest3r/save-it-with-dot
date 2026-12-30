import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {encrypt} from './worker.mjs'
import {pilot,retryPilot,encodePilot} from './mail-pilot.mjs'
test('Gmail wrapping cannot split caption or note at spaces',()=>{
 const payload={caption:'This long caption with spaces and café '.repeat(10),note:'Where is this\n📍 "test"'}
 const wire=encodePilot(payload)
 assert.deepEqual(JSON.parse(wire.replaceAll(' ','\r\n')),payload)
})

test('owner-only pilot takes one fresh captioned share even with concurrent duplicates',async t=>{
 const db=new DatabaseSync(':memory:')
 for(const file of ['schema.sql','mail-pilot.sql'])db.exec(readFileSync(file,'utf8'))
 const env={DATA_KEY:'34'.repeat(32),DB:{prepare:q=>({bind:(...a)=>{
   const s=db.prepare(q)
   return {run:()=>({meta:s.run(...a)}),first:()=>s.get(...a),all:()=>({results:s.all(...a)})}
 }})}}
 const now=Date.now(), out=[]
 db.exec("INSERT INTO accounts(owner) VALUES('A'),('B')")
 db.prepare("INSERT INTO mail_pilot(owner,started,expires) VALUES('A',?,?)").run(now,now+60000)
 const emit=(owner,mid)=>pilot(env,owner,now,new Set([mid+'.0']),async(subject,body)=>out.push([subject,JSON.parse(body)]),async()=>{})
 const link='https://www.instagram.com/reel/test/'
 for(const [owner,mid,at,note] of [['B','other',now,'private'],['A','past',now-1,'old'],['A','new',now,'']]){
  db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?)').run(owner,mid,at,now,'reel',await encrypt(env.DATA_KEY,owner+mid,[{link,title:'café',note}]))
  await emit(owner,mid)
 }
 assert.equal(out.length,0)
 db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?)').run('A','note',now+1,now+1,'note',await encrypt(env.DATA_KEY,'Anote',{text:'Where?',reply:'new'}))
 await Promise.all([emit('A','new'),emit('A','new')])
 assert.equal(out.length,1)
 assert.equal(out[0][0],'SaveItWithDot-Reel-Pilot-Q7K82')
 assert.equal(out[0][1].caption,'café')
 assert.equal(out[0][1].note,'Where?')
 assert.equal(db.prepare('SELECT status FROM mail_pilot').get().status,'accepted')
 env.GMAIL_PILOT=JSON.stringify({owner:'A',until:now+60000,sender:'demo@gmail.com',to:'test@gmail.com',access:'fake'})
 let calls=0
 t.mock.method(globalThis,'fetch',async(url,options)=>{
   calls++
   const raw=Buffer.from(JSON.parse(options.body).raw,'base64url').toString()
   assert.match(raw,/From: Save It With Dot <demo@gmail\.com>/)
   assert.deepEqual(JSON.parse(Buffer.from(raw.split('\r\n\r\n')[1],'base64').toString()),out[0][1])
   return calls===1?Response.json({error:{errors:[{reason:'forbidden'}]}},{status:403}):Response.json({id:'ok'})
 })
 await retryPilot(env)
 assert.equal(calls,0)
 db.exec("UPDATE mail_pilot SET status='retry'")
 await retryPilot(env)
 assert.equal(db.prepare('SELECT status FROM mail_pilot').get().status,'http_403_forbidden')
 db.exec("UPDATE mail_pilot SET status='retry'")
 await Promise.all([retryPilot(env),retryPilot(env)])
 assert.equal(calls,2)
 assert.equal(db.prepare('SELECT status FROM mail_pilot').get().status,'accepted')
 db.close()
})
