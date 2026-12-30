import {createServer} from 'node:http'
import {randomBytes,createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {readdirSync,readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
const dir=join(homedir(),'Downloads')
const clients=readdirSync(dir).filter(n=>/^client_secret.*\.json$/.test(n)).map(n=>JSON.parse(readFileSync(join(dir,n))).installed).filter(c=>c?.project_id==='save-it-with-dot')
if(clients.length!==1)throw Error('Expected one desktop client for this project')
const {client_id,client_secret}=clients[0]
const sender=process.env.GMAIL_SENDER_ADDRESS
if(!sender) throw new Error('Set GMAIL_SENDER_ADDRESS to the sending Gmail address.')
const cli=(args,input)=>execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js',...args],{input,encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','ignore'],timeout:60000})
const digest=x=>createHash('sha256').update(x).digest()
const host='127.0.0.1:8798',redirect_uri='http://'+host+'/callback'
const state=randomBytes(32).toString('hex'),verifier=randomBytes(48).toString('base64url')
const scope='https://www.googleapis.com/auth/gmail.send'
const params=new URLSearchParams({client_id,redirect_uri,state,response_type:'code',scope:'openid email '+scope,login_hint:sender,access_type:'offline',prompt:'consent',code_challenge_method:'S256',code_challenge:digest(verifier).toString('base64url')})
let busy=false
const server=createServer(async(req,res)=>{
 res.setHeader('Cache-Control','no-store')
 res.setHeader('Referrer-Policy','no-referrer')
 if(req.headers.host!==host||req.method!=='GET'||busy)return res.writeHead(403).end()
 if(req.url==='/')return res.writeHead(302,{Location:'https://accounts.google.com/o/oauth2/v2/auth?'+params}).end()
 const {pathname,searchParams:p}=new URL(req.url,redirect_uri)
 if(pathname!=='/callback'||p.get('state')!==state||!p.get('code'))return res.writeHead(400).end('Authorization incomplete.')
 busy=true
 let stage='Google authorization'
 try{
   const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({client_id,client_secret,redirect_uri,code:p.get('code'),code_verifier:verifier,grant_type:'authorization_code'})})
   const {access_token:access,refresh_token,scope:granted}=await r.json()
   if(!access||!refresh_token||!granted.split(' ').includes(scope))throw Error()
   stage='sender check'
   const user=await (await fetch('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:'Bearer '+access}})).json()
   if(!user.email_verified||user.email!==sender)throw Error()
   stage='Worker secret upload'
   cli(['secret','put','GMAIL_SENDER','--name','save-it-with-dot'],JSON.stringify({sender,client_id,client_secret,refresh_token}))
   console.log('Sender connected')
   res.end('Save It With Dot Gmail sender connected. Close this tab.')
   server.close()
 }catch{busy=false;console.log('Failed at',stage);res.end('Failed at '+stage)}
})
server.listen(8798,'127.0.0.1',()=>console.log('Sender setup. Open http://127.0.0.1:8798/'))
setTimeout(()=>server.close(),900000).unref()
