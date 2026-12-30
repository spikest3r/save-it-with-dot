import {read,sql,hash} from './worker.mjs'
import {Buffer} from 'node:buffer'

// Gmail wraps plain text at spaces. Keep each JSON string unbreakable,
// and allow wraps only between complete fields.
export function encodePilot(payload){
 return '{\r\n'+Object.entries(payload)
   .map(([key,value])=>JSON.stringify(key)+':'+JSON.stringify(value??'').replaceAll(' ','\\u0020'))
   .join(',\r\n')+'\r\n}'
}

export async function deliverPilot(env,owner,received,keys,retry=null){
 const c=JSON.parse(env.GMAIL_PILOT)
 if(c.owner!==owner||!(c.until>Date.now()))return
 await pilot(env,owner,received,keys,async(subject,body)=>{
   if(Date.now()>=c.until)return false
   return sendMail(c,subject,body)
 },undefined,retry)
}

export async function sendMail(c,subject,body){
   const from=c.sender
   if(![from,c.to].every(s=>/^[a-z0-9.]+@gmail\.com$/.test(s))||!/^[-a-zA-Z0-9 ]+$/.test(subject))return 'invalid'
   const msg=['From: Save It With Dot <'+from+'>','To: '+c.to,'Subject: '+subject,'Date: '+new Date().toUTCString(),'MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8',
     'Content-Transfer-Encoding: base64','',Buffer.from(body).toString('base64').match(/.{1,76}/g).join('\r\n')].join('\r\n')
   const controller=new AbortController()
   const timer=setTimeout(()=>controller.abort(),12000)
   try{
   const response=await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send',{
     method:'POST',redirect:'manual',signal:controller.signal,
     headers:{Authorization:'Bearer '+c.access,'Content-Type':'application/json'},
     body:JSON.stringify({raw:Buffer.from(msg).toString('base64').replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')})
   })
   if(response.ok)return true
   if(response.status>=300&&response.status<400)return 'invalid'
   const {error}=await response.json().catch(()=>({}))
   const reason=error?.details?.[0]?.reason||error?.errors?.[0]?.reason
   return 'http_'+response.status+(/^[a-zA-Z_]{1,60}$/.test(reason)?'_'+reason:'')
   }catch(e){
     const reason=['redirect','network','header','abort','signal','fetch','internal','dns','timeout'].find(word=>String(e.message).toLowerCase().includes(word))
     return 'http_transport_'+(reason||'unknown')
   }finally{clearTimeout(timer)}
}

export async function retryPilot(env){
 if(!env.GMAIL_PILOT)return
 const {owner,until}=JSON.parse(env.GMAIL_PILOT)
 if(!(until>Date.now()))return
 const row=await sql(env,"SELECT reference FROM mail_pilot WHERE owner=? AND status='retry' AND expires>?",owner,Date.now()).first()
 if(row?.reference)await deliverPilot(env,owner,Date.now(),null,row.reference)
}

// A single explicitly armed library may send one newly shared, captioned reel.
export async function pilot(env,owner,received,keys,send,wait=ms=>new Promise(r=>setTimeout(r,ms)),retry=null){
 const ready=()=>sql(env,"SELECT started FROM mail_pilot WHERE owner=? AND started<=? AND expires>? AND status=? AND reference IS ?",owner,received,Date.now(),retry?'retry':'ready',retry).first()
 const slot=await ready()
 if(!slot)return
 if(!retry)await wait(6000)
 const rows=await read(env,owner)
 const item=rows.find(i=>(retry?hash(owner+i.key).slice(0,16)===retry:keys.has(i.key))&&i.link&&i.note?.trim()&&Date.parse(i.sharedAt)>=slot.started)
 if(!item)return
 const reference=hash(owner+item.key).slice(0,16)
 const lock=await sql(env,"UPDATE mail_pilot SET status='sending',reference=? WHERE owner=? AND started=? AND expires>? AND status=? AND reference IS ?",reference,owner,slot.started,Date.now(),retry?'retry':'ready',retry).run()
 if(!lock.meta.changes)return
 const payload={source:'SaveItWithDot',reference,link:item.link,caption:item.title,note:item.note,sharedAt:item.sharedAt}
 let status='failed'
 try{
   const result=await send('SaveItWithDot-Reel-Pilot-Q7K82',encodePilot(payload))
   if(typeof result==='string'&&result.startsWith('http_'))status=result
   else if(result)status='accepted'
 }catch(e){
   status=['AbortError','TypeError','RangeError','TimeoutError'].includes(e.name)?e.name:'exception'
 }finally{
   await sql(env,'UPDATE mail_pilot SET status=? WHERE owner=? AND reference=?',status,owner,reference).run()
 }
}
