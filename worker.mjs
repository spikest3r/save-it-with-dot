import {Buffer} from 'node:buffer'
import {pairing,startPage,delivery,setupJS} from './onboarding.mjs'
import {randomBytes,createHmac,createHash,timingSafeEqual} from 'node:crypto'
import {extract,followup,withNotes} from './shares.mjs'

const token=()=>randomBytes(32).toString('hex')
const hash=s=>createHash('sha256').update(s).digest('hex')
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const root='https://save-it-with-dot.tonghezhang0.workers.dev'
const headers={'Cache-Control':'private, no-store','Referrer-Policy':'same-origin','X-Robots-Tag':'noindex','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"}
function page(body,cookie){
 return new Response(`<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1"><title>Save it with Dot</title>
 <style>body{background:#f8f6ef;color:#15382f;font:17px/1.5 system-ui;margin:0}main{max-width:640px;margin:auto;padding:6vh 6vw}header{font-weight:750;letter-spacing:-.04em;margin-bottom:7vh}header:before{content:"";display:inline-block;border-radius:50%;background:#f16839;padding:8px;margin-right:9px}h1{font:normal clamp(42px,7vw,64px)/1.03 Georgia;letter-spacing:-.05em;margin:20px 0}section,article{background:white;padding:22px;border-radius:20px;margin:18px 0;overflow-wrap:anywhere}button,input,code{display:inline-block;max-width:90%;font:inherit;padding:12px 16px;border:1px solid #ccd5cc;border-radius:12px;margin:6px 0}button{background:#154b3b;color:white;cursor:pointer}code{background:#ffeed6;user-select:all;overflow-wrap:anywhere}small{display:block;color:#516760}a{color:#11523e}blockquote{margin:12px 0;border-left:3px solid coral;padding-left:14px;white-space:pre-wrap}footer{margin-top:48px}summary{cursor:pointer}</style>
 <main><header>Save it with Dot</header>${body}<footer><small><a href="/support">Help</a> · <a href="/terms">Terms</a> · <a href="/privacy">Privacy policy</a> · <a href="/data-deletion">Delete your data</a></small></footer></main></html>`,{headers:{...headers,'Content-Type':'text/html; charset=utf-8',...(cookie?{'Set-Cookie':cookie}:{})}})
}
const cookie=(name,t)=>'__Host-'+name+'='+t+'; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age='+(t?7776000:0)
const form=(path,label,inputs='')=>`<form method=post action="/${path}">${inputs}<button>${label}</button></form>`
const sql=(env,s,...args)=>env.DB.prepare(s).bind(...args)
async function aesKey(key,usage){
 return crypto.subtle.importKey('raw',Buffer.from(key,'hex'),'AES-GCM',false,[usage])
}
async function encrypt(key,aad,data){
 const iv=randomBytes(12)
 const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:Buffer.from(aad)},await aesKey(key,'encrypt'),Buffer.from(JSON.stringify(data)))
 return Buffer.concat([iv,Buffer.from(ciphertext)]).toString('base64')
}
async function decrypt(key,aad,data){
 const b=Buffer.from(data,'base64')
 const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:b.subarray(0,12),additionalData:Buffer.from(aad)},await aesKey(key,'decrypt'),b.subarray(12))
 return JSON.parse(Buffer.from(plain).toString())
}
async function webhook(req,env,q,now,ctx){
 if(req.method==='GET'){
   if(!env.VERIFY_TOKEN||q.get('hub.mode')!=='subscribe'||q.get('hub.verify_token')!==env.VERIFY_TOKEN)return new Response(null,{status:403})
   return new Response(q.get('hub.challenge'),{headers})
 }
 if(req.method!=='POST'||!env.META_SECRET||!env.DATA_KEY)return new Response(null,{status:503})
 const sig=req.headers.get('x-hub-signature-256')||''
 if(!/^sha256=[0-9a-f]{64}$/.test(sig))return new Response(null,{status:403})
 const raw=Buffer.from(await req.arrayBuffer())
 if(raw.length>1048576)return new Response(null,{status:413})
 if(!timingSafeEqual(Buffer.from(sig.slice(7),'hex'),createHmac('sha256',env.META_SECRET).update(raw).digest()))return new Response(null,{status:403})
 const changed=new Map()
 const payload=JSON.parse(raw)
 if(payload.object==='instagram')for(const entry of payload.entry||[])for(const x of entry.messaging||[]){
   const m=x.message,id=x.sender?.id,at=Number(x.timestamp)||now
   if(!id||id===env.IG_ID||x.recipient?.id!==env.IG_ID||!m?.mid||m.is_echo)continue
   const peer=createHmac('sha256',Buffer.from(env.DATA_KEY,'hex')).update('peer:'+id).digest('hex')
   const pair=/^connect ([0-9a-f]{24})$/i.exec(m.text?.trim()||'')
   if(pair){
     await sql(env,'UPDATE OR IGNORE accounts SET peer=?,pairing=NULL WHERE pairing=? AND expires>? AND peer IS NULL AND expires<=?',peer,hash(pair[1].toLowerCase()),now,at+610000).run()
     continue
   }
   const account=await sql(env,'SELECT owner,expires FROM accounts WHERE peer=?',peer).first()
   if(!account||at<account.expires-610000)continue
   const {owner}=account,mid=hash(m.mid)
   const items=extract(m),note=followup(m)
   if(!m.is_deleted&&!items.length&&!note)continue
   const kind=m.is_deleted?'deleted':items.length?'reel':'note'
   if(note?.reply)note.reply=hash(note.reply)
   const content=kind==='deleted'?'':await encrypt(env.DATA_KEY,owner+mid,items.length?items:note)
   const saved=await sql(env,`INSERT INTO events VALUES(?,?,?,?,?,?) ON CONFLICT(owner,mid) DO UPDATE SET kind='deleted',payload='' WHERE excluded.kind='deleted'`,owner,mid,at,now,kind,content).run()
   if(kind==='reel'&&saved.meta.changes)items.forEach((item,k)=>{
     if(!item.isReel)return
     if(!changed.has(owner))changed.set(owner,new Set())
     changed.get(owner).add(mid+'.'+k)
   })
 }
 if(ctx)for(const [owner,keys] of changed)ctx.waitUntil(import('./push.mjs').then(m=>m.dispatch(env,owner,now,keys)))
 if(ctx&&env.GMAIL_SENDER)for(const [owner,keys] of changed){
   await (await import('./gmail.mjs')).enqueue(env,owner,keys,now,ctx)
 }
 return new Response('ok')
}
export async function read(env,owner){
 const {results}=await sql(env,"SELECT * FROM events WHERE owner=? AND kind!='deleted' ORDER BY at DESC",owner).all()
 const rows=[],notes=[]
 for(const r of results){
   const data=await decrypt(env.DATA_KEY,owner+r.mid,r.payload)
   if(r.kind==='note')notes.push({...r,...data})
   else rows.push({...r,data})
 }
 return withNotes(rows,notes).flatMap(r=>r.data.map((i,k)=>({key:r.mid+'.'+k,sharedAt:new Date(r.at).toISOString(),updatedAt:new Date(r.updated||r.created).toISOString(),title:i.title,note:i.note,link:i.link})))
}
async function route(req,env,ctx){
 const url=new URL(req.url),p=url.pathname,now=Date.now()
 const fail=(status=403)=>new Response('Request unavailable',{status,headers})
 if(Number(req.headers.get('content-length'))>1048576)return fail(413)
 if(p==='/setup.js'&&req.method==='GET')return new Response(setupJS,{headers:{...headers,'Content-Type':'text/javascript; charset=utf-8'}})
 if(p==='/support'&&req.method==='GET')return page(`<h1>Get help</h1>
 <section><b>Waiting for Instagram?</b><p>DM the complete connect message from your own account to @saveitwithdot within ten minutes. Return to the same browser. If already linked, use your original browser. Never send someone else’s code.</p></section>
 <section><b>Getting reels in Dot</b><p>Connect Save It With Dot in the same browser you used to link Instagram. In your private Dot chat ask “Start live reel delivery with Save It With Dot.” Wait for confirmation and share a new reel with a note. Check the library for delivery status. The plugin reads the ten most recent saves and cannot watch videos. Pause the event task in Dot to stop replies.</p></section>
 <h2>Optional Gmail delivery</h2>
 <section><b>Waiting for a code?</b><p>Check spam in the Gmail account you entered. Look for “Save It With Dot verification code”. Enter the newest code on this site only. After ten minutes, return to your library for a new code.</p></section>
 <section><b>Missing a reel?</b><p>Check your library first. Add your note in the Instagram share box. Only new reels after email verification are forwarded. A separately sent note can arrive too late for email. Check Gmail for SaveItWithDot and check spam. The service limits delivery to 40 attempts per library per day, subject to shared capacity.</p></section>
 <section><b>Email arrived but Dot didn’t reply?</b><p>Open your private Dot chat and confirm Gmail is connected to the same inbox. Paste your library’s setup message once and check the task is active. You need a plan with Gmail event tasks. Several shares may arrive together.</p></section>
 <section><b>Stopping delivery</b><p>Choose Manage email in your library and stop delivery. Pause the matching task in Dot. If you previously connected the custom plugin, pause its separate reel.saved task to avoid duplicates. For lost browser access or help, DM <a href="https://www.instagram.com/saveitwithdot/">@saveitwithdot</a> from your linked account. Never send passwords or login codes.</p></section><a href="/">Return to library</a>`)
 if(p==='/terms'&&req.method==='GET')return page(`<h1>Terms of use</h1><section>Use your own accounts and only share content you have permission to share. The inbox operator can see DMs. Delivery depends on Instagram and ChatGPT and may be delayed or interrupted. You can disconnect in ChatGPT or <a href="/data-deletion">delete your library here</a>. Contact <a href="https://www.instagram.com/saveitwithdot/">@saveitwithdot</a> for help.</section><a href="/">Return to library</a>`)
 if(p==='/webhook')return webhook(req,env,url.searchParams,now,ctx)
 const post=req.method==='POST'
 if(!post&&req.method!=='GET')return fail(405)
 if(post&&(req.headers.get('origin')!==url.origin||!req.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')))return fail()
 const back=(path,c)=>new Response(null,{status:303,headers:{...headers,Location:path,...(c?{'Set-Cookie':c}:{})}})
 const get=name=>req.headers.get('cookie')?.split(/;\s*/).find(s=>s.startsWith('__Host-'+name+'='))?.split('=')[1]
 if(post&&env.PAIR_LIMIT&&!(await env.PAIR_LIMIT.limit({key:hash(req.headers.get('CF-Connecting-IP')||'local')})).success)return fail(429)
 const home=get('owner'),device=get('reader')
 const owner=home&&hash(home)
 const account=owner&&await sql(env,'SELECT * FROM accounts WHERE owner=?',owner).first()
 if(p==='/review'&&env.REVIEW_PASSWORD){
   if(account?.peer)return page('<h1>Library already connected</h1><p>Use a separate browser profile for the sample library.</p><a href="/">Return to library</a>')
   if(!post)return page(`<h1>Sample library</h1><p>For directory reviewers. This opens a separate library with fictional examples. No Instagram account is needed.</p>${form('review','Open sample library','<label>Reviewer password <input type="password" name="password" required autocomplete="current-password"></label>')}`)
   const supplied=String((await req.formData()).get('password')||'')
   if(!timingSafeEqual(Buffer.from(hash(supplied)),Buffer.from(hash(env.REVIEW_PASSWORD))))return fail()
   const session=token(),sample=hash(session)
   const batch=[sql(env,'INSERT INTO accounts(owner,peer,expires) VALUES(?,?,?)',sample,'sample:'+sample,now+600000)]
   for(const [i,title,note] of [[0,'Cedar Ramen · handmade noodles','Try the miso bowl.'],[1,'A lakeside walk at sunset','Weekend idea']]){
     const mid=hash('sample'+i),at=now-i*3600000
     batch.push(sql(env,'INSERT INTO events VALUES(?,?,?,?,?,?)',sample,mid,at,at,'reel',await encrypt(env.DATA_KEY,sample+mid,[{title,note,link:null}])))
   }
   await env.DB.batch(batch)
   return back('/',cookie('owner',session))
 }
 if(post&&p==='/sample-event'&&account?.peer?.startsWith('sample:')){
   const mid=token(),data=[{title:'Sample reel · A lakeside walk at sunset',note:'Weekend idea',link:null}]
   await sql(env,'INSERT INTO events VALUES(?,?,?,?,?,?)',owner,mid,now,now,'reel',await encrypt(env.DATA_KEY,owner+mid,data)).run()
   ctx.waitUntil(import('./push.mjs').then(m=>m.dispatch(env,owner,now,new Set([mid+'.0']))))
   return back('/')
 }
 const listing=/^https:\/\/chatgpt\.com\/plugins\/[\w-]+$/.test(env.PUBLIC_PLUGIN_URL||'')?env.PUBLIC_PLUGIN_URL:null
 const subscription=()=>sql(env,'SELECT last_status,last_attempt FROM reel_subs s JOIN oauth_store g ON s.grant_key=g.k WHERE s.owner=? AND s.expires>? AND (g.expires IS NULL OR g.expires>?) ORDER BY last_attempt DESC LIMIT 1',owner,now,now).first()
 if(!post&&p==='/connection')return Response.json({paired:!!account?.peer,expired:!account||account.expires<=now,live:!!account?.peer&&!!await subscription()},{headers})
 if(!post&&p==='/privacy')return page(`<h1>Privacy policy</h1>
 <section><b>Optional Gmail delivery</b><p>If you choose email, we send a verification code and, after confirmation, one email per new reel with its link, available caption and note. We encrypt your address and store a keyed address identifier, verification and delivery status. Unverified codes expire after ten minutes. The operator’s Gmail account sends mail and may retain copies in Sent. Google processes this mail. We do not request access to recipients’ inboxes. Connecting Gmail to ChatGPT separately lets ChatGPT process mail under the permissions you grant it.</p><p>Stop email in your library to remove the route and queued messages. Removing the library also removes this connection. Delete email and chat copies separately. Contact @saveitwithdot about sender copies. The sender account’s Google authorization is used only to deliver requested mail.</p></section>
 <p>Save it with Dot is operated by the owner of @saveitwithdot. For privacy or deletion requests, message <a href="https://www.instagram.com/saveitwithdot/">@saveitwithdot</a> on Instagram from the linked account.</p>
 <section><b>What we receive</b><p>Instagram sends us message events from this inbox. We use your connect code to link your Instagram account to your browser. Once linked, we save reel links, available titles or captions, and your messages to match notes and replies to reels. We do not store video files. Unmatched text is stored even when hidden from your library.</p></section>
 <section><b>Who can see your messages</b><p>The operator can read DMs on Instagram and manages the server encryption key. Cloudflare hosts the service and database. We encrypt saved message content and store hashed sender and message identifiers, timestamps and connection records. We use network information to limit repeated requests.</p>
 <p>Only send a connect code generated in your own browser. Anyone with access to that browser may see your saves. A reader you approve, such as your Dot, can read your full library until access expires or you revoke it. Dot may keep copies in chat history.</p></section>
 <section><b>Retention and control</b><p>Your browser cookie grants access for 90 days. Clearing cookies or letting access expire leaves your library stored until deleted. You can revoke readers separately or <a href="/data-deletion">delete your library and unlink Instagram</a>. Backups and copies held by Instagram or Dot have separate retention periods.</p></section><a href="/">Back to Save it with Dot</a>`)
 if(!post&&p==='/data-deletion')return page(`<h1>Delete your data</h1>
 <p>Use the browser where you connected Instagram.</p>
 <ol><li>Open <a href="/">your library</a> and expand <b>Manage library</b>.</li>
 <li>Check <b>Remove all cloud saves and unlink Instagram</b>.</li>
 <li>Select <b>Delete library</b>. This cannot be undone.</li></ol>
 <p>This deletes your active cloud library, including saved links, captions, notes and unmatched messages, and disconnects Instagram and library readers. Backup copies may persist. Delete conversations in Instagram and Dot separately.</p>
 <section><b>Lost browser access?</b><p>For privacy or deletion requests, message <a href="https://www.instagram.com/saveitwithdot/">@saveitwithdot</a> on Instagram from the linked account. Ask for library deletion and identify the linked Instagram account. We may need to verify ownership. Never send passwords or login codes.</p></section><a href="/privacy">Privacy policy</a>`)
 if(p==='/dot'||p==='/feed'||p==='/reader'||p==='/updates'){
   const r=device&&await sql(env,'SELECT * FROM devices WHERE token=? AND expires>?',hash(device),now).first()
   if(r?.owner){
     const rows=await read(env,r.owner)
     if(p==='/updates'){
       const key=hash(device)
       const revision=i=>hash(key+JSON.stringify(i))
       if(post){
         const ids=new Set((await req.formData()).getAll('revision'))
         const valid=rows.map(revision).filter(id=>ids.has(id))
         if(!valid.length||valid.length>10||valid.length!==ids.size)return fail(409)
         await sql(env,'INSERT OR IGNORE INTO reader_receipts(device,revision) VALUES '+valid.map(()=>'(?,?)').join(','),...valid.flatMap(id=>[key,id])).run()
         return back('/updates')
       }
       await sql(env,'INSERT INTO reader_checks VALUES(?,?) ON CONFLICT(device) DO UPDATE SET checked=excluded.checked',key,now).run()
       const seen=new Set((await sql(env,'SELECT revision FROM reader_receipts WHERE device=?',key).all()).results.map(x=>x.revision))
       const pending=rows.filter(i=>!seen.has(revision(i))).reverse().slice(0,10)
       return page('<h1>Reel updates</h1>'+(pending.length?cards(pending)+form('updates','Mark shown',pending.map(i=>'<input type=hidden name=revision value="'+revision(i)+'">').join('')):'<p>No new updates.</p>'))
     }
     if(p==='/feed')return Response.json(rows,{headers})
     return page('<h1>Read-only library</h1><a href="/feed">Read saved reels and notes</a>'+cards(rows))
   }
   if(p==='/feed'||p==='/updates')return fail(401)
   if(p==='/reader'&&post){
     const t=token(),code=token().slice(0,16)
     await sql(env,'INSERT INTO devices VALUES(?,NULL,?,?)',hash(t),hash(code),now+600000).run()
     return page(`<h1>Connect your Dot</h1><section>Give this code only to the owner in your private Dot chat. It expires in 10 minutes.<p><code>${code}</code></p>After the owner approves, open <a href="/dot">your read-only library</a> in this browser.</section>`,cookie('reader',t))
   }
   return page('<h1>Connect a reader</h1><p>Open this page in your own Dot’s cloud browser. A code lets you approve that browser from your library.</p>'+form('reader','Get reader code'))
 }
 if(p==='/start'&&post&&!account?.peer){
   if(!env.META_SECRET||!env.DATA_KEY)return page('<h1>Setup in progress</h1>Instagram delivery is not enabled yet.')
   const t=home||token(),code=token().slice(0,24)
   await sql(env,'INSERT INTO accounts(owner,pairing,expires) VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET pairing=excluded.pairing,expires=excluded.expires WHERE peer IS NULL',hash(t),hash(code),now+600000).run()
   return page(pairing(code),cookie('owner',t))
 }
 if(p==='/'&&!post&&!account?.peer)return page(startPage(account,env.META_SECRET,form,listing,!!env.GMAIL_SENDER))
 if(!account?.peer)return fail()
 if(post&&p.startsWith('/mail/')&&env.GMAIL_SENDER&&!account.peer.startsWith('sample:'))
   return (await import('./gmail.mjs')).manage(env,owner,p,await req.formData(),back)
 if(post&&p==='/approve'){
   const f=await req.formData(),code=String(f.get('code')).trim().toLowerCase()
   if(!/^[0-9a-f]{16}$/.test(code)||f.get('confirm')!=='on')return fail()
   const result=await sql(env,'UPDATE devices SET owner=?,code=NULL,expires=? WHERE code=? AND owner IS NULL AND expires>?',owner,now+7776000000,hash(code),now).run()
   return result.meta.changes?back('/'):page('Code expired or already used. <a href="/">Try again</a>')
 }
 if(post&&(p==='/revoke-readers'||p==='/revoke')){await sql(env,'DELETE FROM devices WHERE owner=?',owner).run();return back('/')}
 if(post&&p==='/delete'&&(await req.formData()).get('confirm')==='on'){
   await sql(env,'DELETE FROM accounts WHERE owner=?',owner).run()
   return back('/',cookie('owner',''))
 }
 if(p!=='/'||post)return fail(404)
 const n=await sql(env,'SELECT count(*) AS n,max(checked) AS checked FROM devices LEFT JOIN reader_checks ON devices.token=reader_checks.device WHERE owner=? AND expires>?',owner,now).first()
 const live=await subscription()
 const rows=await read(env,owner)
 const term=(url.searchParams.get('q')||'').trim().toLowerCase()
 return page(`<h1>Your saved reels</h1>${account.peer.startsWith('sample:')?'<section><b>Sample library</b><p>Fictional records for review. After subscribing, test your own event delivery here.</p>'+form('sample-event','Send a sample reel')+'</section>':'<p>Connected to @saveitwithdot. Add your note in the share screen for live delivery.</p>'}
 ${env.GMAIL_SENDER&&!account.peer.startsWith('sample:')?await (await import('./gmail.mjs')).panel(env,owner,form,live,delivery(live,listing)):delivery(live,listing)}
 <details><summary>Manage browser readers (${n.n})</summary>
 <p>Only for previously paired browser readers.</p>
  ${form('approve','Approve reader','<input aria-label="Reader code" name=code required placeholder="Code from Dot"><p><label><input type=checkbox name=confirm required> Allow my own Dot to read this library for 90 days</label></p>')}
 ${n.n?form('revoke-readers','Revoke all browser readers'):''}</details>
 <form><input name=q aria-label="Search" placeholder="Search titles and notes" value="${esc(term)}"><button>Find</button></form>
 ${cards(rows.filter(i=>(i.title+' '+i.note).toLowerCase().includes(term)))}
 <details><summary>Manage library</summary>${form('delete','Delete library','<label><input type=checkbox required name=confirm> Remove all cloud saves and unlink Instagram</label>')}</details>`)
}
function cards(rows){
 return rows.map(i=>`<article><small>${esc(i.sharedAt)}</small><small>Creator caption</small><b>${esc(i.title||'Instagram share')}</b>${i.note?'<small>Your Instagram note</small><blockquote>'+esc(i.note)+'</blockquote>':''}${i.link?'<p><a rel=noreferrer href="'+esc(i.link)+'">Open Instagram ↗</a></p>':''}</article>`).join('')||'<p>No matching reels yet.</p>'
}
export default {
 async fetch(req,env,ctx){try{return await route(req,env,ctx)}catch{return new Response('Temporarily unavailable',{status:503,headers})}},
 async scheduled(_,env){
   for(const s of ['DELETE FROM devices WHERE expires<?','DELETE FROM accounts WHERE peer IS NULL AND expires<?'])await sql(env,s,Date.now()).run()
 }
}

export {root,sql,hash,esc,page,token,encrypt,decrypt}
