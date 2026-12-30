import {hash} from './library.mjs'
const account='17841471336046317'
export function recover(db,owner,peer,rows){
 const uid=db.ownerLibrary(owner),user=uid&&db.user(uid)
 if(!user||!peer||!/^\d+$/.test(peer)||peer===account)throw Error('identity')
 const incoming=rows.filter(m=>String(m.from?.id)===peer&&m.id&&Number.isFinite(Date.parse(m.created_time))).sort((a,b)=>Date.parse(a.created_time)-Date.parse(b.created_time))
 if(user.ig&&user.ig!==peer)throw Error('identity')
 const proof=incoming.find(m=>{
  const code=/^connect ([0-9a-f]{24})$/i.exec(m.message?.trim()||'')
  const when=Date.parse(m.created_time)
  return code&&hash(code[1].toLowerCase())===user.pairing&&when<=user.expires&&when>=user.expires-601000
 })
 if(!user.ig&&!proof)throw Error('proof')
 if(proof&&!db.bindVerified(uid,peer,user.pairing,Date.parse(proof.created_time)))throw Error('identity')
 const since=db.user(uid).expires-601000
 const messaging=[]
 for(const m of incoming){
  if(Date.parse(m.created_time)<since||/^connect /i.test(m.message||''))continue
  const attachments=(m.shares?.data||[]).map(s=>({type:['reel','ig_reel'].includes(s.type)?'ig_reel':'share',payload:{url:s.link||s.url||s.payload?.url,title:[s.name||s.title||s.payload?.title||s.payload?.name,s.description].filter(Boolean).join(' · '),id:s.id}}))
  for(const a of m.attachments?.data||[])if(a.type==='ig_reel'||a.type==='ig_post'||a.type==='share')attachments.push(a)
  messaging.push({sender:{id:peer},recipient:{id:account},timestamp:Date.parse(m.created_time),message:{mid:m.id,text:m.message||'',attachments}})
 }
 db.ingest({object:'instagram',entry:[{messaging}]})
 return db.list(uid).length
}
export async function readInbox(db,owner,token,request=fetch,observe=()=>{}){
 async function graph(id,fields,extra={}){
  if(!id||!/^[-A-Za-z0-9_=:.]+$/.test(id))throw Error('identity')
  const url=new URL('https://graph.facebook.com/v27.0/'+(id==='me'?'me/assigned_instagram_accounts':encodeURIComponent(id))+(extra.platform?'/conversations':''))
  url.search=new URLSearchParams({fields,...extra})
  const res=await request(url,{redirect:'error',signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+token}})
  const json=await res.json()
  if(!res.ok||json.error)throw Error('Meta '+(Number(json.error?.code)||res.status))
  return json
 }
 const me=await graph('me','id,username')
 if(!me.data?.some(a=>a.id===account&&a.username?.toLowerCase()==='saveitwithdot'))throw Error('identity')
 const threads=await graph(account,'participants',{platform:'instagram',limit:'25'})
 if(!owner)throw Error('identity')
 const thread=threads.data?.find(t=>t.participants?.data?.length===2&&t.participants.data.some(p=>p.username?.toLowerCase()===owner))
 if(!thread)throw Error('thread')
 const peer=thread.participants.data.find(p=>p.username?.toLowerCase()===owner)
 let result
 try{result=await graph(thread.id,'messages.limit(20){id,created_time,from,message,shares{id,name,description,type,url},attachments}')}
  catch(e){
  if(e.message!=='Meta 100')throw e
  try{result=await graph(thread.id,'messages.limit(20){id,created_time,from,message,shares{link,name}}')}
  catch(err){if(err.message!=='Meta 100')throw err;result=await graph(thread.id,'messages.limit(20){id,created_time,from,message,shares{link}}')}
 }
 const rows=result.messages?.data||[]
 for(const row of rows.filter(m=>String(m.from?.id)===String(peer.id)&&!m.message&&!m.shares?.data?.length&&!m.attachments?.data?.length).slice(0,3)){
  try{
   const detail=await graph(row.id,'id,shares{id,name,description,type,url},attachments')
   if(detail.id===row.id&&detail.shares?.data)row.shares=detail.shares
  }catch(e){if(!['Meta 100','identity'].includes(e.message))throw e}
 }
 const shape=(obj,depth=0)=>depth>6?'...':Array.isArray(obj)?obj.slice(0,2).map(x=>shape(x,depth+1)):obj&&typeof obj==='object'?Object.fromEntries(Object.entries(obj).map(([k,v])=>[k,shape(v,depth+1)])):typeof obj==='string'&&obj.startsWith('https:')?'url':typeof obj
 observe(rows.map(m=>({fields:shape(m),incoming:String(m.from?.id)===String(peer.id),text:!!m.message,when:m.created_time})))
 return recover(db,owner,String(peer.id),rows)
}




