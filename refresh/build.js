// node refresh/build.js  (env DASH_PASSWORD) — encrypts refresh/_work/data.js into data.enc and writes index.html
// Unchanged data: if the new payload is byte-identical to the decrypted existing data.enc, data.enc is kept as-is
// (no new random salt/IV), and the "pulled ..." label in index.html keeps the IST time the data last changed.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const ROOT=path.join(__dirname,'..'), W=path.join(__dirname,'_work');
const pw=(process.env.DASH_PASSWORD||'').trim(); if(!pw) throw new Error('DASH_PASSWORD missing');
const data=fs.readFileSync(path.join(W,'data.js'),'utf8');
let html=fs.readFileSync(path.join(__dirname,'template.html'),'utf8');
const pulled=fs.existsSync(path.join(W,'pulled.txt'))?fs.readFileSync(path.join(W,'pulled.txt'),'utf8').trim():null;
const ENC=path.join(ROOT,'data.enc'), IDX=path.join(ROOT,'index.html');
function istNow(){
  const p={}; for(const x of new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Kolkata',day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit',hour12:true}).formatToParts(new Date())) p[x.type]=x.value;
  return p.day+' '+p.month+' '+p.year+', '+p.hour+':'+p.minute+' '+p.dayPeriod.toUpperCase()+' IST';
}
function decryptExisting(){
  try{
    if(!fs.existsSync(ENC)) return null;
    const e=JSON.parse(fs.readFileSync(ENC,'utf8'));
    const buf=Buffer.from(e.c,'base64'); if(buf.length<17) return null;
    const d=crypto.createDecipheriv('aes-256-gcm',crypto.pbkdf2Sync(pw,Buffer.from(e.s,'base64'),250000,32,'sha256'),Buffer.from(e.i,'base64'));
    d.setAuthTag(buf.subarray(buf.length-16));
    return Buffer.concat([d.update(buf.subarray(0,buf.length-16)),d.final()]).toString('utf8');
  }catch(_){ return null; }
}
const prev=decryptExisting();
const unchanged=prev!==null&&prev===data;
let label;
if(unchanged){
  // keep the label already published in index.html (time the data last changed)
  const m=fs.existsSync(IDX)?fs.readFileSync(IDX,'utf8').match(/pulled ([^"<]*)/):null;
  label=m?m[1].trim():pulled;
}else label=istNow();
if(label) html=html.replace(/pulled [^"<]*/,'pulled '+label);
if(!unchanged){
  const salt=crypto.randomBytes(16), iv=crypto.randomBytes(12);
  const key=crypto.pbkdf2Sync(pw,salt,250000,32,'sha256');
  const c=crypto.createCipheriv('aes-256-gcm',key,iv);
  const ct=Buffer.concat([c.update(data,'utf8'),c.final(),c.getAuthTag()]);
  fs.writeFileSync(ENC,JSON.stringify({s:salt.toString('base64'),i:iv.toString('base64'),c:ct.toString('base64')}));
}
html=html.replace(/<script src="data.js"><\/script>\r?\n<script>/,'<script type="text/plain" id="app">');
if(!html.includes('id="app"')) throw new Error('no app script');
html=html.replace('<meta charset="utf-8">','<meta charset="utf-8">\n<meta name="robots" content="noindex,nofollow">');
const gateCss=`<style>
#gate{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;z-index:99;padding:20px;overflow:hidden;isolation:isolate;
  background:#050609;
  background-image:radial-gradient(ellipse 85% 75% at 50% 48%,#0c1018 0%,#06080d 55%,#040507 100%);
  --g-grid:rgba(255,255,255,0.042);
  --g-ring1:rgba(255,255,255,0.075);--g-ring2:rgba(255,255,255,0.042);--g-axis:rgba(255,255,255,0.055);--g-tick:rgba(255,255,255,0.22);
  --g-c1:#34d399;--g-c2:#818cf8;--g-dash:rgba(255,255,255,0.12);
  --g-card-solid:#12141a;
  --g-card:linear-gradient(180deg,rgba(22,26,37,0.70) 0%,rgba(12,15,22,0.82) 100%);
  --g-card-bd:rgba(255,255,255,0.10);
  --g-card-sh:inset 0 1px 0 rgba(255,255,255,0.15),0 36px 90px -20px rgba(0,0,0,0.82),0 0 0 1px rgba(0,0,0,0.52);
  --g-sheen:linear-gradient(90deg,transparent,rgba(255,255,255,0.42),transparent);
  --g-mark-bg:linear-gradient(180deg,rgba(255,255,255,0.10) 0%,rgba(255,255,255,0.03) 100%);
  --g-mark-bd:rgba(255,255,255,0.14);
  --g-mark-sh:inset 0 1px 0 rgba(255,255,255,0.18),0 10px 24px -8px rgba(0,0,0,0.65),0 0 24px -6px rgba(52,211,153,0.22);
  --g-inp-solid:#0c0f16;
  --g-inp:rgba(7,9,14,0.64);--g-inp-bd:rgba(255,255,255,0.11);--g-inp-hover:rgba(255,255,255,0.18);
  --g-inp-focus:rgba(52,211,153,0.58);--g-inp-ring:rgba(52,211,153,0.14);
  --g-chk-bg:rgba(255,255,255,0.04);--g-chk-bd:rgba(255,255,255,0.22);--g-chk-on:#f5f6f8;--g-chk-tick:%23090b0f;
  --g-cta-bg:#f5f6f8;--g-cta-fg:#090b0f;--g-cta-hv:#ffffff;--g-cta-sh:0 1px 0 rgba(255,255,255,0.5) inset,0 10px 26px -10px rgba(0,0,0,0.75);
  --g-div:rgba(255,255,255,0.07);--g-foot:rgba(165,172,185,0.66);
  --g-tog-bg:rgba(20,23,32,0.72);--g-tog-bd:rgba(255,255,255,0.12);--g-tog-sh:inset 0 1px 0 rgba(255,255,255,0.12),0 8px 24px rgba(0,0,0,0.45);
  --g-grain-op:0.032}
html[data-theme="light"] #gate{
  background:#eef2f8;
  background-image:radial-gradient(ellipse 80% 72% at 50% 48%,#ffffff 0%,#f3f6fb 54%,#e7edf6 100%);
  --g-grid:rgba(15,23,42,0.048);
  --g-ring1:rgba(15,23,42,0.085);--g-ring2:rgba(15,23,42,0.048);--g-axis:rgba(15,23,42,0.06);--g-tick:rgba(15,23,42,0.24);
  --g-c1:#10b981;--g-c2:#6366f1;--g-dash:rgba(15,23,42,0.14);
  --g-card-solid:#ffffff;
  --g-card:linear-gradient(180deg,rgba(255,255,255,0.76) 0%,rgba(248,250,254,0.86) 100%);
  --g-card-bd:rgba(15,23,42,0.095);
  --g-card-sh:inset 0 1px 0 rgba(255,255,255,1),0 32px 80px -24px rgba(15,23,42,0.18),0 6px 20px rgba(15,23,42,0.06);
  --g-sheen:linear-gradient(90deg,transparent,rgba(255,255,255,0.95),transparent);
  --g-mark-bg:linear-gradient(180deg,#ffffff 0%,#f1f5f9 100%);
  --g-mark-bd:rgba(15,23,42,0.11);
  --g-mark-sh:inset 0 1px 0 #ffffff,0 8px 20px -8px rgba(15,23,42,0.18),0 0 22px -6px rgba(16,185,129,0.20);
  --g-inp-solid:#f4f7fb;
  --g-inp:rgba(241,245,249,0.78);--g-inp-bd:rgba(15,23,42,0.12);--g-inp-hover:rgba(15,23,42,0.22);
  --g-inp-focus:rgba(16,185,129,0.62);--g-inp-ring:rgba(16,185,129,0.14);
  --g-chk-bg:#ffffff;--g-chk-bd:rgba(15,23,42,0.24);--g-chk-on:#111318;--g-chk-tick:%23ffffff;
  --g-cta-bg:#111318;--g-cta-fg:#ffffff;--g-cta-hv:#1f2430;--g-cta-sh:0 1px 0 rgba(255,255,255,0.16) inset,0 10px 24px -10px rgba(15,23,42,0.45);
  --g-div:rgba(15,23,42,0.08);--g-foot:rgba(71,85,105,0.78);
  --g-tog-bg:rgba(255,255,255,0.82);--g-tog-bd:rgba(15,23,42,0.11);--g-tog-sh:inset 0 1px 0 #ffffff,0 8px 20px rgba(15,23,42,0.08);
  --g-grain-op:0.020}
.gate-bg{position:absolute;inset:0;z-index:0;pointer-events:none;overflow:hidden}
.gate-blooms{position:absolute;inset:-8%;
  background:
    radial-gradient(ellipse 36% 32% at 41% 36%,rgba(52,211,153,0.21) 0%,rgba(16,185,129,0.06) 46%,transparent 74%),
    radial-gradient(ellipse 38% 34% at 60% 58%,rgba(99,102,241,0.22) 0%,rgba(79,70,229,0.06) 48%,transparent 74%),
    radial-gradient(ellipse 30% 26% at 36% 68%,rgba(148,163,184,0.10) 0%,transparent 70%)}
html[data-theme="light"] .gate-blooms{
  background:
    radial-gradient(ellipse 38% 34% at 39% 35%,rgba(16,185,129,0.17) 0%,rgba(16,185,129,0.05) 48%,transparent 74%),
    radial-gradient(ellipse 40% 36% at 61% 60%,rgba(99,102,241,0.16) 0%,rgba(99,102,241,0.04) 48%,transparent 74%),
    radial-gradient(ellipse 32% 28% at 36% 70%,rgba(56,189,248,0.10) 0%,transparent 70%)}
.gate-grid{position:absolute;inset:0;
  background-image:linear-gradient(var(--g-grid) 1px,transparent 1px),linear-gradient(90deg,var(--g-grid) 1px,transparent 1px);
  background-size:44px 44px;background-position:center center;
  -webkit-mask-image:radial-gradient(ellipse 68% 62% at 50% 50%,#000 18%,rgba(0,0,0,0.42) 55%,transparent 82%);
  mask-image:radial-gradient(ellipse 68% 62% at 50% 50%,#000 18%,rgba(0,0,0,0.42) 55%,transparent 82%)}
.gate-art{position:absolute;inset:0;width:100%;height:100%;display:block}
.gate-grain{position:absolute;inset:0;opacity:var(--g-grain-op);mix-blend-mode:overlay;
  background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.82' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")}
@media (prefers-reduced-motion:no-preference){
  @keyframes gBreathe{0%,100%{transform:translate3d(0,0,0) scale(1)}50%{transform:translate3d(0,-10px,0) scale(1.03)}}
  .gate-blooms{animation:gBreathe 16s ease-in-out infinite}
}
#gate form{position:relative;z-index:2;width:min(404px,92vw);
  background:var(--g-card-solid);background:var(--g-card);
  border:1px solid var(--g-card-bd);border-radius:22px;padding:36px 32px 26px;
  box-shadow:var(--g-card-sh);
  -webkit-backdrop-filter:blur(28px) saturate(145%);backdrop-filter:blur(28px) saturate(145%)}
#gate form::before{content:"";position:absolute;top:-1px;left:18%;right:18%;height:1px;background:var(--g-sheen);pointer-events:none}
#gate .g-mark{width:44px;height:44px;margin:0 auto 18px;border-radius:13px;display:flex;align-items:center;justify-content:center;
  background:var(--g-mark-bg);border:1px solid var(--g-mark-bd);box-shadow:var(--g-mark-sh);color:var(--ink)}
#gate h2{font:600 24px/1.15 Inter,"Segoe UI",sans-serif;letter-spacing:-0.03em;color:var(--ink);text-align:center;margin-bottom:7px}
#gate p{font-size:13.5px;color:var(--ink2);text-align:center;margin-bottom:26px;line-height:1.45}
#gate .pw-wrap{position:relative;margin-bottom:14px}
#gate .pw-ico{position:absolute;left:14px;top:50%;transform:translateY(-50%);color:var(--ink3);pointer-events:none;display:flex;align-items:center;transition:color .15s}
#gate .pw-wrap:focus-within .pw-ico{color:var(--ink2)}
#gate #pw{width:100%;height:46px;font:400 14px/1.2 Inter,"Segoe UI",sans-serif;background:var(--g-inp);color:var(--ink);
  padding:0 46px 0 40px;border:1px solid var(--g-inp-bd);border-radius:11px;margin-bottom:0;
  box-shadow:inset 0 1px 2px rgba(0,0,0,0.16);transition:border-color .15s,box-shadow .15s,background .15s}
html[data-theme="light"] #gate #pw{box-shadow:inset 0 1px 2px rgba(15,23,42,0.05)}
#gate #pw::placeholder{color:var(--ink3)}
#gate #pw:hover{border-color:var(--g-inp-hover)}
#gate #pw:focus{outline:none;border-color:var(--g-inp-focus);box-shadow:0 0 0 3px var(--g-inp-ring),inset 0 1px 2px rgba(0,0,0,0.10)}
#gate #pw:-webkit-autofill,#gate #pw:-webkit-autofill:hover,#gate #pw:-webkit-autofill:focus{
  -webkit-box-shadow:0 0 0 100px var(--g-inp-solid) inset;box-shadow:0 0 0 100px var(--g-inp-solid) inset;
  -webkit-text-fill-color:var(--ink);caret-color:var(--ink)}
#gate .pw-eye{position:absolute;right:6px;top:50%;transform:translateY(-50%);width:34px;height:34px;padding:0;
  border:0;border-radius:8px;background:transparent;color:var(--ink3);display:inline-flex;align-items:center;justify-content:center;
  cursor:pointer;transition:color .15s,background .15s}
#gate .pw-eye:hover{color:var(--ink);background:var(--hoverbg)}
#gate .pw-eye:focus-visible{outline:2px solid var(--ink2);outline-offset:1px}
#gate .pw-eye .i-eyeoff{display:none}
#gate .pw-eye[aria-pressed="true"] .i-eye{display:none}
#gate .pw-eye[aria-pressed="true"] .i-eyeoff{display:block;color:var(--ink)}
#gate .rem{display:flex;gap:10px;align-items:center;font-size:13px;color:var(--ink2);margin-bottom:20px;cursor:pointer;user-select:none}
#gate .rem:hover{color:var(--ink)}
#gate .rem input{appearance:none;-webkit-appearance:none;width:16px;height:16px;margin:0;border-radius:5px;
  border:1px solid var(--g-chk-bd);background:var(--g-chk-bg);cursor:pointer;flex:0 0 16px;
  transition:background .15s,border-color .15s,box-shadow .15s}
#gate .rem input:hover{border-color:var(--ink2)}
#gate .rem input:focus-visible{outline:2px solid var(--ink2);outline-offset:2px}
#gate .rem input:checked{background:var(--g-chk-on) center/10px 10px no-repeat url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%23090b0f' stroke-width='2.1' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M2.2 6.3 4.8 9l5-5.6'/%3E%3C/svg%3E");border-color:var(--g-chk-on)}
html[data-theme="light"] #gate .rem input:checked{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%23ffffff' stroke-width='2.1' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M2.2 6.3 4.8 9l5-5.6'/%3E%3C/svg%3E")}
#gate #go{width:100%;height:46px;border:0;border-radius:11px;display:inline-flex;align-items:center;justify-content:center;gap:8px;
  background:var(--g-cta-bg);color:var(--g-cta-fg);font:600 14px/1 Inter,"Segoe UI",sans-serif;letter-spacing:-0.01em;
  cursor:pointer;box-shadow:var(--g-cta-sh);transition:background .15s,transform .12s,box-shadow .15s}
#gate #go::after{content:"";width:15px;height:15px;flex:0 0 15px;background:currentColor;
  -webkit-mask:center/contain no-repeat url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3.2 8h9.6M9.2 4l4 4-4 4'/%3E%3C/svg%3E");
  mask:center/contain no-repeat url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3.2 8h9.6M9.2 4l4 4-4 4'/%3E%3C/svg%3E");
  transition:transform .16s ease}
#gate #go:hover{background:var(--g-cta-hv)}
#gate #go:hover::after{transform:translateX(2px)}
#gate #go:active{transform:scale(0.99)}
#gate #go:focus-visible{outline:2px solid var(--ink2);outline-offset:2px}
#gate .err{color:var(--lose);font-size:12.5px;text-align:center}
#gate .err:not(:empty){margin-top:12px}
#gate .g-foot{margin-top:22px;padding-top:16px;border-top:1px solid var(--g-div);display:flex;align-items:center;justify-content:center;gap:6px;
  font-size:11.5px;color:var(--g-foot);letter-spacing:0.005em}
#gate .gate-theme{position:fixed;top:22px;right:22px;z-index:3;width:38px;height:38px;padding:0;border-radius:999px;
  border:1px solid var(--g-tog-bd);background:var(--g-tog-bg);color:var(--ink2);box-shadow:var(--g-tog-sh);
  display:inline-flex;align-items:center;justify-content:center;cursor:pointer;
  -webkit-backdrop-filter:blur(18px) saturate(140%);backdrop-filter:blur(18px) saturate(140%);
  transition:color .15s,border-color .15s,transform .15s}
#gate .gate-theme:hover{color:var(--ink);border-color:var(--g-inp-hover);transform:translateY(-1px)}
#gate .gate-theme:focus-visible{outline:2px solid var(--ink2);outline-offset:2px}
#gate .gate-theme .i-moon{display:none}
html[data-theme="light"] #gate .gate-theme .i-sun{display:none}
html[data-theme="light"] #gate .gate-theme .i-moon{display:block}
@media (max-width:480px){
  #gate form{padding:30px 22px 22px;border-radius:20px}
  #gate h2{font-size:22px}
  #gate p{font-size:13px;margin-bottom:22px}
  #gate .gate-theme{top:16px;right:16px;width:36px;height:36px}
}
body.locked{overflow:hidden}
</style>`;
html=html.replace('</head>',gateCss+'\n</head>');
const gate=`<div id="gate"><div class="gate-bg" aria-hidden="true"><div class="gate-blooms"></div><div class="gate-grid"></div><svg class="gate-art" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" fill="none" aria-hidden="true"><defs><linearGradient id="gc1" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="var(--g-c1)" stop-opacity="0"/><stop offset="18%" stop-color="var(--g-c1)" stop-opacity="0.48"/><stop offset="50%" stop-color="var(--g-c1)" stop-opacity="0.72"/><stop offset="82%" stop-color="var(--g-c1)" stop-opacity="0.48"/><stop offset="100%" stop-color="var(--g-c1)" stop-opacity="0"/></linearGradient><linearGradient id="gc1f" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--g-c1)" stop-opacity="0.09"/><stop offset="100%" stop-color="var(--g-c1)" stop-opacity="0"/></linearGradient><linearGradient id="gc2" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="var(--g-c2)" stop-opacity="0"/><stop offset="22%" stop-color="var(--g-c2)" stop-opacity="0.34"/><stop offset="50%" stop-color="var(--g-c2)" stop-opacity="0.52"/><stop offset="78%" stop-color="var(--g-c2)" stop-opacity="0.34"/><stop offset="100%" stop-color="var(--g-c2)" stop-opacity="0"/></linearGradient><linearGradient id="gax" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="var(--g-axis)" stop-opacity="0"/><stop offset="22%" stop-color="var(--g-axis)" stop-opacity="1"/><stop offset="78%" stop-color="var(--g-axis)" stop-opacity="1"/><stop offset="100%" stop-color="var(--g-axis)" stop-opacity="0"/></linearGradient><radialGradient id="gmask" cx="50%" cy="50%" r="50%"><stop offset="55%" stop-color="#fff" stop-opacity="1"/><stop offset="100%" stop-color="#fff" stop-opacity="0"/></radialGradient><mask id="gm"><rect width="1440" height="900" fill="url(#gmask)"/></mask></defs><g mask="url(#gm)"><line x1="80" y1="450" x2="1360" y2="450" stroke="url(#gax)" stroke-width="1"/><circle cx="720" cy="450" r="268" stroke="var(--g-ring1)" stroke-width="1"/><circle cx="720" cy="450" r="388" stroke="var(--g-ring2)" stroke-width="1"/><g stroke="var(--g-tick)" stroke-width="1.2" stroke-linecap="round"><path d="M447 450h10M452 445v10"/><path d="M983 450h10M988 445v10"/><path d="M327 450h10M332 445v10"/><path d="M1103 450h10M1108 445v10"/><path d="M715 182h10M720 177v10"/><path d="M715 718h10M720 713v10"/></g><line x1="120" y1="496" x2="1320" y2="496" stroke="var(--g-dash)" stroke-width="1" stroke-dasharray="4 7"/><path d="M-20 620 C 170 605, 225 538, 340 508 C 460 476, 540 524, 720 458 C 900 392, 980 412, 1110 348 C 1225 292, 1320 264, 1460 226 L 1460 760 L -20 760 Z" fill="url(#gc1f)"/><path d="M-20 620 C 170 605, 225 538, 340 508 C 460 476, 540 524, 720 458 C 900 392, 980 412, 1110 348 C 1225 292, 1320 264, 1460 226" stroke="url(#gc1)" stroke-width="1.6" stroke-linecap="round"/><path d="M-20 558 C 180 572, 290 618, 435 588 C 565 560, 620 492, 720 504 C 845 518, 935 552, 1075 496 C 1215 440, 1315 456, 1460 398" stroke="url(#gc2)" stroke-width="1.25" stroke-linecap="round"/><circle cx="340" cy="508" r="8" fill="var(--g-c1)" fill-opacity="0.16"/><circle cx="340" cy="508" r="2.6" fill="var(--g-c1)"/><circle cx="1110" cy="348" r="8" fill="var(--g-c1)" fill-opacity="0.18"/><circle cx="1110" cy="348" r="2.6" fill="var(--g-c1)"/><circle cx="435" cy="588" r="7" fill="var(--g-c2)" fill-opacity="0.16"/><circle cx="435" cy="588" r="2.2" fill="var(--g-c2)"/><circle cx="1075" cy="496" r="7" fill="var(--g-c2)" fill-opacity="0.16"/><circle cx="1075" cy="496" r="2.2" fill="var(--g-c2)"/></g></svg><div class="gate-grain"></div></div><button type="button" class="gate-theme" id="gateTheme" aria-label="Switch to light theme" title="Switch to light theme" aria-pressed="false"><svg class="i-sun" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg><svg class="i-moon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg></button><form id="gf" autocomplete="on">
<div class="g-mark" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none"><rect x="3.5" y="13.5" width="3.8" height="7" rx="1.6" fill="currentColor" opacity="0.45"/><rect x="10.1" y="9.5" width="3.8" height="11" rx="1.6" fill="currentColor" opacity="0.78"/><rect x="16.7" y="6.5" width="3.8" height="14" rx="1.6" fill="currentColor"/><circle cx="18.6" cy="3.6" r="2.1" fill="var(--g-c1)"/></svg></div>
<h2>Meta Dashboard</h2><p>Meta creative performance &middot; Team access only</p>
<div class="pw-wrap"><span class="pw-ico" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2.5"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/></svg></span><input type="password" id="pw" placeholder="Enter team password" autocomplete="current-password" autofocus required><button type="button" class="pw-eye" id="pwEye" aria-label="Show password" aria-pressed="false" title="Show password"><svg class="i-eye" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg><svg class="i-eyeoff" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.6 10.6 0 0 1 12 19c-6.4 0-10-7-10-7a18.5 18.5 0 0 1 5.06-5.94"/><path d="M9.9 4.24A10.9 10.9 0 0 1 12 4c6.4 0 10 7 10 7a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><path d="M1 1l22 22"/></svg></button></div>
<label class="rem"><input type="checkbox" id="rem" checked> Remember on this device</label>
<button type="submit" id="go">Open dashboard</button><div class="err" id="err"></div>
<div class="g-foot"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg><span>Client-side encrypted &middot; Updated daily</span></div></form></div>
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
</script>
<script>
(function(){
  const btn=document.getElementById('gateTheme');
  function sync(){
    const light=document.documentElement.getAttribute('data-theme')==='light';
    const label=light?'Switch to dark theme':'Switch to light theme';
    [btn,document.getElementById('themeTog')].forEach(b=>{ if(!b) return; b.setAttribute('aria-label',label); b.setAttribute('title',label); b.setAttribute('aria-pressed',light?'true':'false'); });
  }
  if(btn) btn.addEventListener('click',function(){
    const next=document.documentElement.getAttribute('data-theme')==='light'?'dark':'light';
    document.documentElement.setAttribute('data-theme',next);
    try{localStorage.setItem('cb_theme',next);}catch(e){}
    sync();
  });
  sync();
})();
</script>
<script>
(function(){
  const eye=document.getElementById('pwEye'), inp=document.getElementById('pw');
  if(!eye||!inp) return;
  eye.addEventListener('click',function(){
    const show=inp.type==='password';
    inp.type=show?'text':'password';
    eye.setAttribute('aria-pressed',show?'true':'false');
    eye.setAttribute('aria-label',show?'Hide password':'Show password');
    eye.setAttribute('title',show?'Hide password':'Show password');
    try{inp.focus({preventScroll:true});}catch(e){}
  });
})();
</script>`;
html=html.replace('</body>',gate+'\n</body>');
const idxChanged=!fs.existsSync(IDX)||fs.readFileSync(IDX,'utf8')!==html;
if(idxChanged) fs.writeFileSync(IDX,html);
console.log('built', label||'', fs.statSync(ENC).size, unchanged?'data unchanged, data.enc kept':'data changed, data.enc rewritten', idxChanged?'index.html written':'index.html unchanged');
