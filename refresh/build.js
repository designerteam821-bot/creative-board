// node refresh/build.js  (env DASH_PASSWORD) — encrypts refresh/_work/data.js into data.enc and writes index.html
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const ROOT=path.join(__dirname,'..'), W=path.join(__dirname,'_work');
const pw=(process.env.DASH_PASSWORD||'').trim(); if(!pw) throw new Error('DASH_PASSWORD missing');
const data=fs.readFileSync(path.join(W,'data.js'),'utf8');
let html=fs.readFileSync(path.join(__dirname,'template.html'),'utf8');
const pulled=fs.existsSync(path.join(W,'pulled.txt'))?fs.readFileSync(path.join(W,'pulled.txt'),'utf8').trim():null;
if(pulled) html=html.replace(/pulled [^<]*/,'pulled '+pulled);
const salt=crypto.randomBytes(16), iv=crypto.randomBytes(12);
const key=crypto.pbkdf2Sync(pw,salt,250000,32,'sha256');
const c=crypto.createCipheriv('aes-256-gcm',key,iv);
const ct=Buffer.concat([c.update(data,'utf8'),c.final(),c.getAuthTag()]);
fs.writeFileSync(path.join(ROOT,'data.enc'),JSON.stringify({s:salt.toString('base64'),i:iv.toString('base64'),c:ct.toString('base64')}));
html=html.replace(/<script src="data.js"><\/script>\r?\n<script>/,'<script type="text/plain" id="app">');
if(!html.includes('id="app"')) throw new Error('no app script');
html=html.replace('<meta charset="utf-8">','<meta charset="utf-8">\n<meta name="robots" content="noindex,nofollow">');
const gateCss=`<style>
#gate{position:fixed;inset:0;background:var(--paper);display:flex;align-items:center;justify-content:center;z-index:99;padding:16px}
#gate form{width:min(360px,92vw);background:var(--card);border:1px solid var(--rule);border-radius:16px;padding:32px 28px 28px}
#gate h2{font:600 20px/1.2 Inter,"Segoe UI",sans-serif;letter-spacing:-0.02em;color:var(--ink);margin-bottom:6px}
#gate p{font-size:13px;color:var(--ink2);margin-bottom:22px;line-height:1.45}
#gate input[type=password]{width:100%;font:inherit;background:var(--card2);color:var(--ink);padding:11px 13px;border:1px solid var(--rule2);border-radius:10px;margin-bottom:12px}
#gate input[type=password]::placeholder{color:var(--ink3)}
#gate input[type=password]:focus{outline:none;border-color:var(--ink2)}
#gate .rem{display:flex;gap:8px;align-items:center;font-size:12.5px;color:var(--ink2);margin-bottom:18px;accent-color:#f3f4f6}
#gate button{width:100%;border:0;background:var(--ink);color:var(--paper);font:600 14px Inter,"Segoe UI",sans-serif;padding:11px;border-radius:10px;cursor:pointer;transition:background .15s}
#gate button:hover{background:#e5e7eb}
#gate .err{color:var(--lose);font-size:12px;min-height:16px;margin-top:10px}
body.locked{overflow:hidden}
</style>`;
html=html.replace('</head>',gateCss+'\n</head>');
const gate=`<div id="gate"><form id="gf" autocomplete="on">
<h2>Creative Board</h2><p>Winning Meta creatives across all brands. Team access only.</p>
<input type="password" id="pw" placeholder="Password" autocomplete="current-password" autofocus required>
<label class="rem"><input type="checkbox" id="rem" checked> Remember on this device</label>
<button type="submit" id="go">Open dashboard</button><div class="err" id="err"></div></form></div>
<script>
(function(){
const b64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
document.body.classList.add('locked');
async function unlock(pw,quiet){
  const r=await fetch('data.enc',{cache:'no-store'}); const e=await r.json();
  const base=await crypto.subtle.importKey('raw',new TextEncoder().encode(pw),'PBKDF2',false,['deriveKey']);
  const k=await crypto.subtle.deriveKey({name:'PBKDF2',salt:b64(e.s),iterations:250000,hash:'SHA-256'},base,{name:'AES-GCM',length:256},false,['decrypt']);
  let txt; try{txt=new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:b64(e.i)},k,b64(e.c)));}catch(_){return false;}
  const s1=document.createElement('script'); s1.textContent=txt; document.body.appendChild(s1);
  const s2=document.createElement('script'); s2.textContent=document.getElementById('app').textContent; document.body.appendChild(s2);
  document.getElementById('gate').remove(); document.body.classList.remove('locked'); return true;
}
const saved=localStorage.getItem('cb_pw');
if(saved) unlock(saved,true).then(ok=>{if(!ok)localStorage.removeItem('cb_pw');});
document.getElementById('gf').addEventListener('submit',async ev=>{
  ev.preventDefault(); const pw=document.getElementById('pw').value, btn=document.getElementById('go'), rem=document.getElementById('rem').checked;
  btn.textContent='Opening…'; document.getElementById('err').textContent='';
  const ok=await unlock(pw);
  if(ok){ if(rem) localStorage.setItem('cb_pw',pw); }
  else { btn.textContent='Open dashboard'; document.getElementById('err').textContent='Wrong password.'; }
});
})();
</script>`;
html=html.replace('</body>',gate+'\n</body>');
fs.writeFileSync(path.join(ROOT,'index.html'),html);
console.log('built', pulled||'', fs.statSync(path.join(ROOT,'data.enc')).size);
