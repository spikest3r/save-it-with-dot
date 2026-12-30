export function extract(m){
  const out=[]
  for(const a of m.attachments||[]){
    if(!['ig_reel','ig_post','share','reel'].includes(a.type)) continue
    const p=a.payload||{}
    const id=String(p.reel_video_id||p.video_id||p.id||'')
    let link=[p.permalink,p.url,m.text].map(x=>String(x||'').match(/https:\/\/(?:www\.)?instagram\.com\/(?:[\w.]+\/)?(?:reels?|p|share\/reel)\/[\w-]+\/?/i)?.[0]).find(Boolean)
    if(!link && /^\d{10,25}$/.test(id) && a.type==='ig_reel'){
      let n=BigInt(id),code=''
      while(n){code='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[Number(n%64n)]+code;n/=64n}
      link='https://www.instagram.com/reel/'+code+'/'
    }
    const isReel=['ig_reel','reel'].includes(a.type)||/\/reels?\//i.test(link||'')
    out.push({title:String(p.title||p.name||'').slice(0,3500),link:link||null,id,isReel,note:String(m.text||'').slice(0,4000)})
  }
  if(!out.length && /https:\/\/(www\.)?instagram\.com\/(reels?|p|share\/reel)\//i.test(m.text||'')) return extract({...m,attachments:[{type:'share'}]})
  return out
}

export function followup(m){
  const text=String(m.text||'').trim()
  if(!text||m.attachments?.length||/^connect\b/i.test(text))return null
  return {text:text.slice(0,4000),reply:m.reply_to?.mid||null}
}

// Resolve in message time, not arrival order. Call with a single owner's events.
export function withNotes(rows,notes){
  for(const n of notes.sort((a,b)=>a.at-b.at)){
    const candidates=rows.filter(r=>n.reply?r.mid===n.reply:
      n.at>=r.at && n.at-r.at<=60000 && !r.mid.startsWith('inbox-'))
    if(candidates.length!==1)continue
    const r=candidates[0]
    for(const item of r.data){
      if(item.note===n.text)continue
      item.note=[item.note,n.text].filter(Boolean).join('\n')
    }
    r.updated=Math.max(r.updated||r.created,n.created)
  }
  return rows
}
