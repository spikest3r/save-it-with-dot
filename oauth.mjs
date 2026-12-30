import {OAuthProvider} from '@cloudflare/workers-oauth-provider'
import {root,sql,hash,esc,page} from './worker.mjs'
import {rpc} from './push.mjs'

// Storage interface used by the Workers OAuth library. D1 keeps grant revocations
// and their dependent subscriptions together in the same database.
export function storage(env){
 return {
  async get(k,options){
   const row=await sql(env,'SELECT v FROM oauth_store WHERE k=? AND (expires IS NULL OR expires>?)',k,Date.now()).first()
   if(!row)return null
   return (options?.type||options)==='json'?JSON.parse(row.v):row.v
  },
  async put(k,v,o={}){
   if(typeof v!=='string')throw Error('Unsupported OAuth object')
   const exp=o.expirationTtl?Date.now()+o.expirationTtl*1000:o.expiration?o.expiration*1000:null
   await sql(env,'INSERT INTO oauth_store VALUES(?,?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v,meta=excluded.meta,expires=excluded.expires',k,v,JSON.stringify(o.metadata??null),exp).run()
  },
  async delete(k){await sql(env,'DELETE FROM oauth_store WHERE k=?',k).run()},
  async list({prefix='',cursor='',limit=1000}={}){
   const {results}=await sql(env,'SELECT k,meta,expires FROM oauth_store WHERE k>? AND substr(k,1,length(?))=? AND (expires IS NULL OR expires>?) ORDER BY k LIMIT ?',cursor,prefix,prefix,Date.now(),limit+1).all()
   const keys=results.slice(0,limit).map(r=>({name:r.k,metadata:JSON.parse(r.meta)??undefined,expiration:r.expires?Math.floor(r.expires/1000):undefined}))
   return {keys,list_complete:results.length<=limit,cursor:results.length>limit?keys.at(-1).name:undefined}
  }
 }
}
const allowed=uri=>/^https:\/\/chatgpt\.com\/(?:connector_platform_oauth_redirect|connector\/oauth\/[\w-]+)$/.test(uri)
async function consent(req,env){
 const api=env.OAUTH_PROVIDER
 const browser=req.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-owner=([a-f0-9]{64})(?:;|$)/)?.[1]
 const owner=browser&&hash(browser)
 if(req.method==='GET'){
  const a=await api.parseAuthRequest(req)
  if(!allowed(a.redirectUri)||!a.codeChallenge||a.codeChallengeMethod!=='S256')return new Response('Use ChatGPT to connect.',{status:400})
  if(!owner||!await sql(env,'SELECT 1 FROM accounts WHERE owner=? AND peer IS NOT NULL',owner).first())
   return page(`<h1>Link Instagram</h1><p>Send one private DM to @saveitwithdot, then return here to approve access. If you already paired Instagram, use your original browser.</p>
   <section><p>The operator can see your messages in Instagram. Only send a code you generated here. <a href="/privacy" target="_blank" rel="noreferrer">Privacy policy</a></p>
   <button id="begin" type="button">Get my Instagram code</button>
   <div id="pairPanel" hidden><p>Send this exact line to @saveitwithdot within 10 minutes.</p><code id="prompt"></code><p><button type="button" id="setup">Copy &amp; open Instagram ↗</button></p><p id="copyState" role="status"></p></div>
   <p id="waiting" data-pair data-consent role="status"></p></section><a target="_blank" rel="noopener noreferrer" href="/">Open my library separately ↗</a><script src="/setup.js" defer></script>`)
  const info=await api.describeConsent(a)
  const tx=await api.beginConsent(a)
  const res=page(`<h1>Connect to ChatGPT?</h1><section>Allow ${esc(info.clientName||a.clientId)} to read this Instagram library and subscribe to new reels, creator captions and private notes. Only continue if you started this connection in ChatGPT. <p>Return to <b>chatgpt.com</b></p><form action="/authorize" method="post"><input name="handle" type="hidden" value="${esc(tx.handle)}"><input type=hidden name=scope value="reels.read">${a.scope.includes('offline_access')?'<input type=hidden name=scope value="offline_access">':''}<button name=decision value=approve>Allow access</button> <button name=decision value=deny>Cancel</button></form></section>`)
  for(const [k,v] of tx.headers)res.headers.set(k,v)
  res.headers.set('Content-Type','text/html; charset=utf-8')
  return res
 }
 if(req.method!=='POST'||req.headers.get('origin')!==root||!owner||!await sql(env,'SELECT 1 FROM accounts WHERE owner=? AND peer IS NOT NULL',owner).first())return new Response(null,{status:403})
 const f=await req.clone().formData(),handle=f.get('handle')
 if(f.get('decision')!=='approve')return new Response(null,{status:302,headers:(await api.denyConsent(req,handle)).headers})
 const ok=await api.approveConsent(req,handle,{scope:f.getAll('scope')})
 if(!allowed(ok.request.redirectUri))return new Response(null,{status:403})
 const {redirectTo}=await api.completeAuthorization({request:ok.request,userId:owner,props:{owner},metadata:{},scope:ok.request.scope})
 ok.headers.set('Location',redirectTo)
 return new Response(null,{status:302,headers:ok.headers})
}
const provider=new OAuthProvider({
 apiRoute:'/mcp',apiHandler:{fetch:rpc},defaultHandler:{fetch:consent},
 authorizeEndpoint:'/authorize',tokenEndpoint:'/token',clientRegistrationEndpoint:'/register',
 resourceMetadata:{resource:root+'/mcp'},scopesSupported:['reels.read','offline_access'],requiredScopes:['reels.read'],
 allowTokenExchangeGrant:false,allowPlainPKCE:false,clientRegistrationTTL:2592000
})
export async function plugin(req,env,ctx){
 if(new URL(req.url).origin!==root)return new Response(null,{status:404})
 if(req.method==='POST'&&new URL(req.url).pathname==='/register'){
   if(env.PAIR_LIMIT&&!(await env.PAIR_LIMIT.limit({key:hash(req.headers.get('CF-Connecting-IP')||'local')})).success)return new Response(null,{status:429})
   const c=await req.clone().json()
   if(!c.redirect_uris?.length||!c.redirect_uris.every(allowed))return Response.json({error:'invalid_redirect_uri'},{status:400})
 }
 return provider.fetch(req,{...env,OAUTH_KV:storage(env)},ctx)
}
