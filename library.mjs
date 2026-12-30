import { DatabaseSync } from 'node:sqlite'
import {randomBytes,createCipheriv,createDecipheriv,createHmac,timingSafeEqual,createHash} from 'node:crypto'
import {Buffer} from 'node:buffer'

export const token=()=>randomBytes(24).toString('base64url')
export const hash=s=>createHash('sha256').update(s).digest('hex')
export function signed(body,sig,secret){
  const expected=Buffer.from('sha256='+createHmac('sha256',secret).update(body).digest('hex'))
  return typeof sig==='string' && Buffer.byteLength(sig)===expected.length && timingSafeEqual(expected,Buffer.from(sig))
}
import {extract,followup,withNotes} from './shares.mjs'
export {extract}
export function library(path,key,recipient){
  if(key.length!==32) throw Error('Use a 32-byte data key')
  const db=new DatabaseSync(path)
  db.exec(`PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS users(uid TEXT PRIMARY KEY, email TEXT, secret TEXT, dest TEXT, ig TEXT UNIQUE, pairing TEXT UNIQUE, expires INTEGER);
  CREATE TABLE IF NOT EXISTS saves(uid TEXT REFERENCES users ON DELETE CASCADE, mid TEXT, data TEXT, created INTEGER, status TEXT DEFAULT 'pending', tries INTEGER DEFAULT 0, retry INTEGER DEFAULT 0, PRIMARY KEY(uid,mid));
  CREATE TABLE IF NOT EXISTS inbox_verified(uid TEXT PRIMARY KEY REFERENCES users ON DELETE CASCADE, handle TEXT UNIQUE, verified INTEGER);
  CREATE TABLE IF NOT EXISTS message_times(uid TEXT REFERENCES users ON DELETE CASCADE,mid TEXT,at INTEGER,PRIMARY KEY(uid,mid));
  CREATE TABLE IF NOT EXISTS notes(uid TEXT REFERENCES users ON DELETE CASCADE,mid TEXT,at INTEGER,created INTEGER,data TEXT,PRIMARY KEY(uid,mid));
  CREATE INDEX IF NOT EXISTS due ON saves(status,retry);`)
  const sql=q=>db.prepare(q)
  function seal(uid,s){
    const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv)
    c.setAAD(Buffer.from(uid))
    return Buffer.concat([iv,c.update(s),c.final(),c.getAuthTag()]).toString('base64')
  }
  function open(uid,s){
    const b=Buffer.from(s,'base64'),c=createDecipheriv('aes-256-gcm',key,b.subarray(0,12))
    c.setAAD(Buffer.from(uid));c.setAuthTag(b.subarray(-16))
    return Buffer.concat([c.update(b.subarray(12,-16)),c.final()]).toString()
  }
  const user=id=>sql('SELECT * FROM users WHERE uid=?').get(id)
  function ingest(body){
    if(body.object!=='instagram')return
    for(const e of body.entry||[])for(const x of e.messaging||[]){
      const m=x.message,ig=x.sender?.id
      if(!m?.mid||m.is_echo||!ig||ig===recipient||x.recipient?.id!==recipient)continue
      const pair=/^connect ([a-f0-9]{24})$/i.exec(m.text?.trim()||'')
      if(pair){
        sql('UPDATE OR IGNORE users SET ig=?, pairing=NULL WHERE pairing=? AND expires>? AND ig IS NULL').run(ig,hash(pair[1].toLowerCase()),Date.now())
        continue
      }
      const u=sql('SELECT uid FROM users WHERE ig=?').get(ig)
      if(!u) continue
      if(m.is_deleted){
        for(const table of ['notes','message_times','saves'])sql('DELETE FROM '+table+' WHERE uid=? AND mid=?').run(u.uid,m.mid)
        continue
      }
      const at=Number(x.timestamp)||Date.now()
      const items=extract(m)
      if(!items.length){
        const note=followup(m)
        if(note)sql('INSERT OR IGNORE INTO notes VALUES(?,?,?,?,?)').run(u.uid,m.mid,at,Date.now(),seal(u.uid,JSON.stringify(note)))
        continue
      }
      sql('INSERT OR IGNORE INTO message_times VALUES(?,?,?)').run(u.uid,m.mid,at)
      if(items.length===1&&items[0].link){
        const code=items[0].link.split('/').filter(Boolean).at(-1)
        const prev=sql('SELECT data FROM saves WHERE uid=? AND mid=?').get(u.uid,'inbox-'+hash('https://www.instagram.com/reel/'+code+'/'))
        if(prev){
          const original=JSON.parse(open(u.uid,prev.data))[0]
          items[0].title=items[0].title||original.title
          items[0].link=original.link
          items[0].note=items[0].note||original.note
          sql('UPDATE OR IGNORE saves SET mid=?,data=? WHERE uid=? AND mid=?').run(m.mid,seal(u.uid,JSON.stringify(items)),u.uid,'inbox-'+hash(original.link))
          continue
        }
      }
      if(items.length)sql('INSERT OR IGNORE INTO saves(uid,mid,data,created) VALUES(?,?,?,?)').run(u.uid,m.mid,seal(u.uid,JSON.stringify(items)),Date.now())
    }
  }
  function list(id){
    const rows=sql('SELECT s.*,coalesce(t.at,s.created) AS at FROM saves s LEFT JOIN message_times t USING(uid,mid) WHERE s.uid=? ORDER BY s.created DESC').all(id).map(r=>({...r,data:JSON.parse(open(id,r.data))}))
    const notes=sql('SELECT * FROM notes WHERE uid=?').all(id).map(n=>({...n,...JSON.parse(open(id,n.data))}))
    return withNotes(rows,notes)
  }
  let busy=false
  async function drain(send){
    if(busy)return
    busy=true
    try{
      for(let i=0;i<50;i++){
        const row=sql("SELECT * FROM saves WHERE status='pending' AND uid IN (SELECT uid FROM users WHERE dest IS NOT NULL) AND retry<=? ORDER BY created LIMIT 1").get(Date.now())
        if(!row)break
        const {uid,mid,tries}=row,u=user(uid)
        try{
          await send(u,open(uid,u.secret),list(uid).find(r=>r.mid===mid).data,new Date(row.created).toISOString())
          sql("UPDATE saves SET status='sent' WHERE uid=? AND mid=?").run(uid,mid)
        }catch{
          sql("UPDATE saves SET status=?,tries=tries+1,retry=? WHERE uid=? AND mid=?").run(tries>=6?'failed':'pending',Date.now()+15000*2**tries,uid,mid)
        }
      }
    }finally{busy=false}
  }
  return {user,ingest,drain,
    login(id,email,refresh){
      sql('INSERT INTO users(uid,email,secret) VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE SET secret=excluded.secret,email=excluded.email').run(id,email,seal(id,refresh))
    },
    bindVerified(uid,peer,proof,when){
      return sql('UPDATE OR IGNORE users SET ig=?,pairing=NULL WHERE uid=? AND ig IS NULL AND pairing=? AND expires>=? AND expires<=? AND uid IN (SELECT uid FROM inbox_verified)').run(peer,uid,proof,when,when+601000).changes===1
    },
    verifiedHandle(uid){return sql('SELECT handle FROM inbox_verified WHERE uid=?').get(uid)?.handle},
    ownerLibrary(handle){return sql('SELECT uid FROM inbox_verified WHERE handle=?').get(handle)?.uid},
    importLink(uid,url,title){
      if(!sql('SELECT uid FROM inbox_verified WHERE uid=?').get(uid))throw Error('No verified conversation')
      const match=/^https:\/\/(?:www\.)?instagram\.com\/(reels?|p|share\/reel)\/([\w-]+)\/?(?:[?#].*)?$/i.exec(url)
      if(!match)throw Error('Expected an Instagram reel or post link')
      const link='https://www.instagram.com/'+(match[1]==='reels'?'reel':match[1])+'/'+match[2]+'/'
      const data=JSON.stringify([{link,title:String(title||'').slice(0,3500),note:'From Instagram inbox'}])
      sql("INSERT INTO saves(uid,mid,data,created,status) VALUES(?,?,?,?,'local') ON CONFLICT(uid,mid) DO UPDATE SET data=excluded.data").run(uid,'inbox-'+hash(link),seal(uid,data),Date.now())
    },
    pairLocal(id){
      const code=randomBytes(12).toString('hex')
      sql('UPDATE users SET pairing=?,expires=? WHERE uid=? AND ig IS NULL AND dest IS NULL').run(hash(code),Date.now()+600000,id)
      return code
    },
    pair(id,dest){
      if(!/^(?!\.)(?!.*\.\.)[a-z0-9.-]{1,30}(?<!\.)@(?:[a-z0-9-]+\.)?dotmail\.com$/.test(dest))throw Error('Invalid Dot')
      const code=randomBytes(12).toString('hex')
      sql('UPDATE users SET dest=?,pairing=?,expires=? WHERE uid=? AND ig IS NULL').run(dest,hash(code),Date.now()+600000,id)
      return code
    },
    list,
    retry:id=>sql("UPDATE saves SET status='pending',tries=0,retry=0 WHERE uid=? AND status='failed'").run(id),
    remove:id=>sql('DELETE FROM users WHERE uid=?').run(id),
    close:()=>db.close()}
}




