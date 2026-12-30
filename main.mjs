import worker from './worker.mjs'
import {plugin} from './oauth.mjs'
export default {
 async scheduled(event,env){
   if(env.GMAIL_SENDER)await (await import('./gmail.mjs')).sweep(env)
   await worker.scheduled(event,env)
 },
 async fetch(req,env,ctx){
   const p=new URL(req.url).pathname
   if(p==='/.well-known/openai-apps-challenge'&&req.method==='GET'&&env.OPENAI_DOMAIN_CHALLENGE)
     return new Response(env.OPENAI_DOMAIN_CHALLENGE,{headers:{'Content-Type':'text/plain','Cache-Control':'no-store'}})
   if(p.startsWith('/.well-known/')||['/authorize','/token','/register','/mcp','/revoke'].includes(p)){
     try{return await plugin(req,env,ctx)}catch{return new Response('Connection request failed',{status:400})}
   }
   return worker.fetch(req,env,ctx)
 }
}
