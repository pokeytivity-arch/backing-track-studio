/* Transcribe a recording: audio file or microphone -> notes (Spotify Basic Pitch, Apache-2.0,
   runs in the browser) -> falling notes on a keyboard, with practice tools and MIDI export. */
(function(){
'use strict';
const $=id=>document.getElementById(id);
const NAMES_S=['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'], NAMES_F=['C','Db','D','Eb','E','F','Gb','G','Ab','A','Bb','B'];
const FLAT_KEYS=new Set(['F','Bb','Eb','Ab','Db','Gb','Dm','Gm','Cm','Fm','Bbm','Ebm']);
const MAJ=[6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88], MIN=[6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17];
const MAX_SEC=300;
let X=null; // state
const S={notes:[],dur:0,audio:null,url:null,ac:null,gain:null,mixNote:1,rate:1,tr:0,names:false,look:4,loopA:null,loopB:null,
  met:false,bpm:100,bpb:4,metOrigin:0,raf:0,sched:new Set(),metNext:0,lo:48,hi:84,title:'',a4:440,rec:null,recChunks:null,playing:false,busy:false,hands:'auto',kbd:88};
const nm=(p,flats)=>(flats?NAMES_F:NAMES_S)[((p%12)+12)%12];
const oct=p=>Math.floor(p/12)-1;
const isBlack=p=>[1,3,6,8,10].includes(((p%12)+12)%12);

/* ---------- the "working" panel ---------- */
const STAGES=[['Listening',['Hearing every note…','Taking in the whole recording…']],['Analyzing',['Separating the melody from the harmony…','Tracking each key and the sustain…','Finding where every note begins…']],['Transcribing',['Writing down each note…','Placing every note in time…','Getting the lengths right…']],['Cross-checking',['Weeding out stray notes…','Checking the notes against the recording…','Tidying the high notes…']]];
let wk={on:false,i:0,pct:0,tgt:0,tick:null,anim:null,n:0};
function work(i,pct){
  let box=$('txWork');
  if(!box){ box=document.createElement('div'); box.id='txWork'; box.className='txwork'; const m=$('txMsg'); m.parentNode.insertBefore(box,m); }
  if(!wk.on){ wk.on=true; box.hidden=false; box.innerHTML='<div class="eq"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div><div class="wmain"><ol class="wst"></ol><div class="wbar"><b></b></div><div class="wline"><span class="wsub"></span><span class="wpct"></span></div></div>'; box.querySelector('.wst').innerHTML=STAGES.map(s=>'<li>'+s[0]+'</li>').join(''); wk.tick=setInterval(()=>{ wk.n++; paintWork(); },2200);
    /* the bar moves a little every tenth of a second toward where the work really is: no jumps, never ahead of it */
    wk.anim=setInterval(()=>{ const d=wk.tgt-wk.pct; if(d<=0) return; wk.pct=Math.min(wk.tgt,wk.pct+Math.max(0.12,d*0.09)); paintWork(); },100); }
  wk.i=Math.max(wk.i,i); wk.tgt=Math.max(wk.tgt,Math.min(100,pct)); paintWork();
}
function paintWork(){
  const box=$('txWork'); if(!box||!wk.on) return;
  box.querySelectorAll('.wst li').forEach((li,k)=>{ li.className=k<wk.i?'wdone':k===wk.i?'wnow':''; });
  const subs=STAGES[wk.i][1]; box.querySelector('.wsub').textContent=subs[wk.n%subs.length];
  const sh=Math.floor(wk.pct); box.querySelector('.wpct').textContent=sh+'%'; box.querySelector('.wbar b').style.width=wk.pct.toFixed(2)+'%'; if(wk.note) box.querySelector('.wsub').textContent=wk.note;
}
function workNote(t){ wk.note=t||''; paintWork(); }
function workEnd(){ if(wk.tick) clearInterval(wk.tick); if(wk.anim) clearInterval(wk.anim); wk={on:false,i:0,pct:0,tgt:0,tick:null,anim:null,n:0}; const b=$('txWork'); if(b){ b.hidden=true; b.innerHTML=''; } }

function say(t,err){ const e=$('txMsg'); if(e){ e.textContent=t||''; e.style.color=err?'var(--danger)':''; } }

/* ---------- loading the model (only when first needed) ---------- */
function loadScript(src){ return new Promise((res,rej)=>{ const s=document.createElement('script'); s.src=src; s.onload=res; s.onerror=()=>rej(new Error('Could not load '+src)); document.head.appendChild(s); }); }
let bpP=null;
let noGL=false, proWhy='';
function useSafeMode(){
  if(!noGL){ noGL=true; const g=HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext=function(t,...a){ if(/webgl/i.test(t)) return null; return g.call(this,t,...a); }; }
  window.BP=null; bpP=null;
}
async function getModel(){
  if(!bpP) bpP=(async()=>{ if(!window.BP) await loadScript('vendor/basic-pitch.js'+(noGL?'?safe='+Date.now():'')); return new window.BP.BasicPitch(new URL('vendor/basic-pitch/model.json',location.href).href); })();
  return bpP;
}

/* ---------- audio in ---------- */
function ensureCtx(){ if(!S.ac){ const AC=window.AudioContext||window.webkitAudioContext; S.ac=new AC(); S.gain=S.ac.createGain(); S.gain.connect(S.ac.destination); } if(S.ac.state==='suspended') S.ac.resume(); return S.ac; }
async function toMono22k(buf){
  const secs=Math.min(buf.duration,MAX_SEC), sr=22050, n=Math.ceil(secs*sr);
  const off=new OfflineAudioContext(1,n,sr), src=off.createBufferSource(); src.buffer=buf; src.connect(off.destination); src.start(0);
  const out=await off.startRendering(); return out.getChannelData(0);
}

/* ---------- note finding: sensitivity + cleanup ---------- */
function sensVal(){ const e=$('txSens'); return e?+e.value/100:0.38; }
function extract(raw,s){
  const thr=Math.max(0.1,Math.min(0.6,0.475-0.35*s)), thrO=Math.max(0.3,Math.min(0.85,0.85-0.46*s)), minLen=Math.max(3,Math.round(11-8*s));
  const ev=window.BP.noteFramesToTime(window.BP.addPitchBendsToNoteEvents(raw.contours,window.BP.outputToNotesPoly(raw.frames,raw.onsets,thrO,thr,minLen,true,null,null,false)));
  const LAT=0.02; // the model reports onsets ~20 ms late (measured against the audio); undo it so notes land where they were played
  const notes=ev.map(n=>{const t=Math.max(0,n.startTimeSeconds-LAT);return {p:n.pitchMidi,t,d:n.durationSeconds+(n.startTimeSeconds-t),a:n.amplitude};}).filter(n=>n.p>=21&&n.p<=108);
  return cleanup(notes,s);
}


/* ---------- cross-check high notes against the actual recording ---------- */
// For each note from C5 up: is there really a peak of energy at that pitch in the audio right after the note starts?
// Notes the model imagined have no peak there. Stored as n.pk (ratio of energy at the pitch vs. the pitches a semitone or two either side).
function addPeaks(notes,buf){
  const ch=buf.getChannelData(0), sr=buf.sampleRate, L=Math.round(0.12*sr), win=new Float32Array(L); for(let i=0;i<L;i++) win[i]=0.5-0.5*Math.cos(2*Math.PI*i/(L-1));
  const pw=(t0,f)=>{ const i0=Math.round(t0*sr); if(i0<0||i0+L>ch.length) return null; const c=2*Math.cos(2*Math.PI*f/sr); let s1=0,s2=0; for(let i=0;i<L;i++){ const s0=ch[i0+i]*win[i]+c*s1-s2; s2=s1; s1=s0; } return (s1*s1+s2*s2-c*s1*s2)/L; };
  return notes.map(n=>{
    if(n.p<72) return n;
    const f=440*Math.pow(2,(n.p-69)/12), e=pw(n.t+0.01,f); if(e==null) return n;
    let nb=0,k=0; for(const st of [-2,-1,1,2]){ const x=pw(n.t+0.01,f*Math.pow(2,st/12)); if(x!=null){ nb+=x; k++; } }
    return Object.assign({},n,{pk:e/((k?nb/k:0)+1e-12)});
  });
}

/* ---------- piano-model cleanup: only weed out stray high notes and overtone ghosts ---------- */
function cleanupPro(notes,s){
  if(notes.length<12) return notes;
  const as=notes.map(n=>n.a).sort((x,y)=>x-y), med=as[Math.floor(as.length/2)]||0.5;
  const k=0.75+0.5*(1-s);                       // higher sensitivity keeps more
  const by=notes.slice().sort((x,y)=>x.t-y.t);
  const near=(n,span,pr)=>by.some(o=>o!==n&&Math.abs(o.t-n.t)<span&&Math.abs(o.p-n.p)<=pr);
  const HARM=[12,19,24,28,31,34];
  return notes.filter(n=>{
    if(n.pk!=null&&n.p>=72){ const need=1.5+3.5*(1-s); if(n.pk<need&&!(n.a>=med*1.5&&n.d>=0.4)) return false; }
    // overtone ghost: a clearly louder note 12/19/24/28/31 semitones below starting at the same moment
    if(n.p>=60 && by.some(o=>o!==n&&Math.abs(o.t-n.t)<0.06&&HARM.includes(n.p-o.p)&&o.a>n.a*1.15)) return false;
    if(n.p>=96) return n.a>=med*1.1*k&&n.d>=0.15;
    if(n.p>=84) return !(n.a<med*0.9*k&&(n.d<0.25||!near(n,0.8,9)));
    if(n.p>=79) return !(n.a<med*0.75*k&&n.d<0.2&&!near(n,0.6,9));
    return true;
  });
}

function keyPcs(notes){
  if(notes.length<8) return null; const h=new Array(12).fill(0); notes.forEach(n=>h[n.p%12]+=n.d*(0.5+n.a));
  let best=null; for(let r=0;r<12;r++){ for(const [prof,minor] of [[MAJ,0],[MIN,1]]){ let sx=0,sy=0,sxx=0,syy=0,sxy=0; for(let i=0;i<12;i++){ const x=h[(i+r)%12],y=prof[i]; sx+=x;sy+=y;sxx+=x*x;syy+=y*y;sxy+=x*y; } const d=Math.sqrt((sxx-sx*sx/12)*(syy-sy*sy/12)), c=d?(sxy-sx*sy/12)/d:0; if(!best||c>best.c) best={c,r,minor}; } }
  if(best.c<0.5) return null;
  const sc=best.minor?[0,2,3,5,7,8,10,11]:[0,2,4,5,7,9,11]; return new Set(sc.map(i=>(i+best.r)%12));
}
function cleanup(notes,s){
  const minD=0.17-0.1*s, minA=0.34-0.3*s;
  let n=notes.filter(x=>x.d>=minD).sort((a,b)=>a.t-b.t||a.p-b.p);
  // overtone ghosts: short notes an octave, twelfth or two octaves above a stronger note that starts together
  n=n.filter(x=>!(x.d<0.3&&n.some(m=>m!==x&&Math.abs(m.t-x.t)<0.06&&m.d>x.d*1.5&&m.a>=x.a*0.8&&[12,19,24,28,31].includes(x.p-m.p))));
  // merge repeats: the same pitch re-found after a tiny gap, without a stronger new onset, is one note
  // (a piano note that rings on is often "heard" again as it fades: a re-trigger that is weaker than the note before it, or that starts almost at once, is the same note)
  const last={}, out=[], merge=S.merge!==false, gapMax=0.1+0.12*(1-s);
  for(const x of n){ const l=last[x.p]; if(merge&&l){ const gap=x.t-(l.t+l.d), onset=x.t-l.t; if((gap<gapMax&&x.a<=l.a*(0.92+1.2*(1-s)))||onset<0.12||(gap<0.07&&x.a<=l.a*2.2)){ l.d=Math.max(l.d,x.t+x.d-l.t); continue; } } const c={...x}; last[x.p]=c; out.push(c); }
  // drop weak notes
  let r=out.filter(x=>x.a>=minA||x.d>=0.4);
  // key-aware: short, quiet notes outside the key are most likely mistakes
  const pcs=keyPcs(r); if(pcs) r=r.filter(x=>pcs.has(x.p%12)||x.d>=0.25||x.a>=0.5);
  return r.sort((a,b)=>a.t-b.t||a.p-b.p);
}

/* ---------- careful analysis: listen several times and keep what the passes agree on ---------- */
function resample(mono,ratio){ // ratio>1: faster and higher; the model sees the same music shifted by 12*log2(ratio) semitones
  const n=Math.floor(mono.length/ratio), out=new Float32Array(n); for(let i=0;i<n;i++){ const x=i*ratio, i0=x|0, f=x-i0, a=mono[i0], b=mono[Math.min(i0+1,mono.length-1)]; out[i]=a+(b-a)*f; } return out;
}
async function runPass(bp,audio,label,onP){
  const frames=[],onsets=[],contours=[]; say('Listening… '+label+' 0%');
  await bp.evaluateModel(audio,(f,o,c)=>{ for(const x of f) frames.push(Float32Array.from(x)); for(const x of o) onsets.push(Float32Array.from(x)); for(const x of c) contours.push(x); },p=>{ if(onP) onP(p); else say('Listening… '+label+' '+Math.round(p*100)+'%'); });
  return {frames,onsets,contours};
}
function fuse(base,others){
  const n=base.frames.length, cnt=1+others.length;
  const F=base.frames.map(a=>Float32Array.from(a)), O=base.onsets.map(a=>Float32Array.from(a));
  others.forEach(({r,ratio})=>{ const L=r.frames.length; if(!L) return;
    for(let j=0;j<n;j++){ const x=j/ratio, i0=Math.min(L-1,Math.floor(x)), i1=Math.min(L-1,i0+1), fr=Math.max(0,Math.min(1,x-Math.floor(x)));
      const fa=r.frames[i0], fb=r.frames[i1], oa=r.onsets[i0], ob=r.onsets[i1], Fj=F[j], Oj=O[j];
      for(let p=0;p<Fj.length;p++){ Fj[p]+=fa[p]*(1-fr)+fb[p]*fr; Oj[p]+=oa[p]*(1-fr)+ob[p]*fr; } } });
  for(let j=0;j<n;j++){ const Fj=F[j], Oj=O[j]; for(let p=0;p<Fj.length;p++){ Fj[p]/=cnt; Oj[p]/=cnt; } }
  return {frames:F,onsets:O,contours:base.contours};
}

/* ---------- hosted piano model (server route /api/transcribe) ---------- */
function wav16k(buf){
  const secs=Math.min(buf.duration,MAX_SEC), sr=16000, n=Math.ceil(secs*sr);
  const off=new OfflineAudioContext(1,n,sr), src=off.createBufferSource(); src.buffer=buf; src.connect(off.destination); src.start(0);
  return off.startRendering().then(out=>{
    const d=out.getChannelData(0), ab=new ArrayBuffer(44+d.length*2), v=new DataView(ab), w=(o,t)=>{ for(let i=0;i<t.length;i++) v.setUint8(o+i,t.charCodeAt(i)); };
    w(0,'RIFF'); v.setUint32(4,36+d.length*2,true); w(8,'WAVEfmt '); v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,1,true); v.setUint32(24,sr,true); v.setUint32(28,sr*2,true); v.setUint16(32,2,true); v.setUint16(34,16,true); w(36,'data'); v.setUint32(40,d.length*2,true);
    for(let i=0;i<d.length;i++){ const x=Math.max(-1,Math.min(1,d[i])); v.setInt16(44+i*2,x<0?x*0x8000:x*0x7fff,true); }
    return new Blob([ab],{type:'audio/wav'});
  });
}
function parseMidi(ab){
  const v=new DataView(ab); let p=0; const u32=()=>{ const x=v.getUint32(p); p+=4; return x; }, u16=()=>{ const x=v.getUint16(p); p+=2; return x; };
  if(u32()!==0x4d546864) throw new Error('not midi'); u32(); u16(); const nt=u16(); const div=u16();
  const tempos=[[0,500000]], evs=[];
  for(let t=0;t<nt;t++){
    if(u32()!==0x4d54726b) break; const len=u32(), end=p+len; let tick=0, run=0;
    const vlq=()=>{ let x=0,b; do{ b=v.getUint8(p++); x=(x<<7)|(b&127); }while(b&128); return x; };
    while(p<end){
      tick+=vlq(); let st=v.getUint8(p);
      if(st===0xff){ p++; const ty=v.getUint8(p++), l=vlq(); if(ty===0x51&&l===3) tempos.push([tick,(v.getUint8(p)<<16)|(v.getUint8(p+1)<<8)|v.getUint8(p+2)]); p+=l; continue; }
      if(st===0xf0||st===0xf7){ p++; p+=vlq(); continue; }
      if(st&128){ run=st; p++; } else st=run;
      const hi=st&0xf0, a=v.getUint8(p++), b=(hi===0xc0||hi===0xd0)?0:v.getUint8(p++);
      if(hi===0x90||hi===0x80) evs.push({tick,on:hi===0x90&&b>0,p:a,vel:b});
    }
    p=end;
  }
  tempos.sort((x,y)=>x[0]-y[0]);
  const sec=tick=>{ let s=0,lt=0,tp=500000; for(const [tt,tv] of tempos){ if(tt>tick) break; s+=(tt-lt)*tp/1e6/div; lt=tt; tp=tv; } return s+(tick-lt)*tp/1e6/div; };
  evs.sort((x,y)=>x.tick-y.tick); const open={}, notes=[];
  for(const e of evs){
    if(e.on){ if(open[e.p]){ const o=open[e.p]; notes.push({p:e.p,t:sec(o.tick),d:Math.max(0.03,sec(e.tick)-sec(o.tick)),a:o.vel/127}); } open[e.p]={tick:e.tick,vel:e.vel}; }
    else if(open[e.p]){ const o=open[e.p]; delete open[e.p]; notes.push({p:e.p,t:sec(o.tick),d:Math.max(0.03,sec(e.tick)-sec(o.tick)),a:o.vel/127}); }
  }
  notes.sort((x,y)=>x.t-y.t||x.p-y.p); return notes.filter(n=>n.p>=21&&n.p<=108);
}
async function proTranscribe(buf,onProg){
  /* the true stages, each with its own share of the bar:
     preparing 0–3 · sending (real bytes) 3–15 · handing over 15–20 · waking the model 20–28 · the model at work 28–97 (its own count) · reading the notes 97–100 */
  const dur=Math.min(buf.duration,MAX_SEC); let R=0.5; try{ R=+localStorage.getItem('tx-rate')||0.5; }catch(_){}
  const ease=(a,b,t,tau)=>a+(b-a)*(1-Math.exp(-t/tau));
  let tgt=0, note='Preparing the recording…', tk=null; const go=(p,n)=>{ tgt=Math.max(tgt,p); if(n) note=n; onProg(tgt,note); };
  go(1,'Preparing the recording…');
  const wav=await wav16k(buf); go(3);
  const fail=async r=>{ let j={}; try{ j=await r.json(); }catch(_){} const err=new Error(j.error||('status '+r.status)); err.code=j.error; err.up=j.status; err.detail=j.detail; return err; };
  /* sending: the bar follows the bytes as they leave */
  const sent=await new Promise((res,rej)=>{ const x=new XMLHttpRequest(); x.open('POST','/api/transcribe'); x.setRequestHeader('content-type','audio/wav'); x.responseType='text';
    const mb=(wav.size||wav.byteLength||0)/1048576;
    x.upload.onprogress=e=>{ if(e.lengthComputable) go(3+12*e.loaded/e.total,'Sending the recording… '+(e.loaded/1048576).toFixed(1)+' of '+(e.total/1048576).toFixed(1)+' MB'); };
    let t1=0; x.upload.onload=()=>{ t1=Date.now(); go(15,'Handing it to the piano model…'); tk=setInterval(()=>go(ease(15,19.5,(Date.now()-t1)/1000,5)),250); };
    x.onload=()=>{ if(tk){ clearInterval(tk); tk=null; } res({ok:x.status>=200&&x.status<300,status:x.status,json:async()=>JSON.parse(x.responseText||'{}')}); };
    x.onerror=()=>{ if(tk){ clearInterval(tk); tk=null; } rej(Object.assign(new Error('network'),{code:'network'})); }; x.send(wav); });
  if(!sent.ok) throw await fail(sent);
  const {id}=await sent.json(); if(!id) throw Object.assign(new Error('no id'),{code:'no_id'});
  go(20,'Waking the piano model…');
  const t0=Date.now(); let tStart=0, last=null, rate=0, phase='starting', sec='';
  const map=p=>28+69*p/100;
  tk=setInterval(()=>{ const now=Date.now();
    if(phase==='starting') go(ease(20,27.5,(now-t0)/1000,40));
    else if(phase==='processing'){
      const el=(now-tStart)/1000, guess=Math.min(50,100*el/Math.max(8,R*dur));          /* from how long this kind of work took before */
      let p=guess;
      if(last){ const r=rate||(last.p/Math.max(1,(last.t-tStart)/1000)); p=Math.min(last.p+r*(now-last.t)/1000, last.p+Math.max(4,r*6)); p=Math.max(p,last.p); }
      go(map(Math.min(96,p)),'Listening to the piano…'+sec); } },250);
  try{
    for(let i=0;i<400;i++){
      await new Promise(res=>setTimeout(res,1500));
      const q=await fetch('/api/transcribe?id='+encodeURIComponent(id));
      if(!q.ok) throw await fail(q);
      if((q.headers.get('content-type')||'').includes('midi')){
        if(tStart&&dur>2){ try{ localStorage.setItem('tx-rate',String(Math.max(0.05,Math.min(5,((Date.now()-tStart)/1000)/dur)))); }catch(_){} }
        clearInterval(tk); tk=null; go(97,'Reading the notes…'); const ab=await q.arrayBuffer(); go(100); return parseMidi(ab); }
      const j=await q.json();
      if(j.status==='starting') { phase='starting'; continue; }
      if(phase!=='processing'){ phase='processing'; tStart=Date.now(); go(28,'Listening to the piano…'); }
      if(j.n!=null&&j.total) sec=' section '+Math.min(j.n+1,j.total)+' of '+j.total;
      if(j.pct!=null){ const now=Date.now(); if(last&&j.pct>last.p){ const r=(j.pct-last.p)/Math.max(0.5,(now-last.t)/1000); rate=rate?rate*0.5+r*0.5:r; } if(!last||j.pct>last.p) last={p:j.pct,t:now}; go(map(j.pct)); }
    }
    throw Object.assign(new Error('timeout'),{code:'timeout'});
  } finally { if(tk) clearInterval(tk); }
}

/* Videos and unusual files: if the browser will not decode the file directly, play it silently and record its sound as it plays. */
async function soundFromPlayback(blob,ctx){
  const url=URL.createObjectURL(blob), v=document.createElement('video'); v.src=url; v.playsInline=true; v.preload='auto'; v.setAttribute('playsinline','');
  try{
    await new Promise((res,rej)=>{ v.onloadedmetadata=res; v.onerror=()=>rej(new Error('This file could not be opened. Try an mp3, m4a, wav, ogg, mp4 or mov file.')); setTimeout(()=>rej(new Error('This file took too long to open. Try a shorter file.')),20000); });
    const dur=Math.min(isFinite(v.duration)&&v.duration>0?v.duration:MAX_SEC,MAX_SEC);
    const src=ctx.createMediaElementSource(v), sp=ctx.createScriptProcessor(4096,2,1), mute=ctx.createGain(); mute.gain.value=0; src.connect(sp); sp.connect(mute); mute.connect(ctx.destination);
    const chunks=[]; let n=0; sp.onaudioprocess=e=>{ const a=e.inputBuffer.getChannelData(0), b=e.inputBuffer.numberOfChannels>1?e.inputBuffer.getChannelData(1):a, o=new Float32Array(a.length); for(let i=0;i<a.length;i++) o[i]=(a[i]+b[i])/2; chunks.push(o); n+=o.length; };
    if(ctx.state!=='running') await ctx.resume();
    try{ await v.play(); }catch(_){ throw new Error('Your browser needs a tap to read this video. Press Upload file and choose it again.'); }
    await new Promise(res=>{ const t=setInterval(()=>{ const c=v.currentTime; say('Reading the sound from your video… '+fmt(c)+' of '+fmt(dur)); if(v.ended||c>=dur){ clearInterval(t); res(); } },500); v.onended=()=>{ clearInterval(t); res(); }; });
    v.pause(); sp.disconnect(); src.disconnect();
    if(n<ctx.sampleRate) throw new Error('No sound could be read from this file.');
    const out=ctx.createBuffer(1,n,ctx.sampleRate), d=out.getChannelData(0); let k=0; chunks.forEach(c=>{ d.set(c,k); k+=c.length; }); return out;
  } finally { try{ URL.revokeObjectURL(url); }catch(_){} v.removeAttribute('src'); try{ v.load(); }catch(_){} }
}
async function transcribeBlob(blob,title){
  if(S.busy) return; S.busy=true; clearCurrent(true); setBusy(true);
  try{
    work(0,1); say('');
    const ab=await blob.arrayBuffer(), ctx=ensureCtx();
    let buf; try{ buf=await new Promise((res,rej)=>{ const p=ctx.decodeAudioData(ab.slice(0),res,()=>rej(new Error('decode'))); if(p&&p.catch) p.catch(()=>{}); }); }
    catch(_){ say('Opening this file another way…'); buf=await soundFromPlayback(blob,ctx); }
    const long=buf.duration>MAX_SEC;
    proWhy='';
    if(!$('txPro')||$('txPro').checked){
      try{
        work(0,2);
        const pn=await proTranscribe(buf,(p,m)=>{ work(p<28?0:p<60?1:p<97?2:3,p); workNote(m); });
        work(3,100); await new Promise(r=>setTimeout(r,500));
        if(pn.length>3){ S.raw=null; const pv=addPeaks(pn,buf), cl=cleanupPro(pv,sensVal()); await showResult({blob,notes:cl,dur:buf.duration,title,long,fresh:true,pro:true}); S.baseNotes=pv; saveItem({blob,notes:cl,dur:buf.duration,title:title||'Recording',pro:true}); return; }
      }catch(e){ console.log('piano model unavailable',e); const why=!e||!e.code?'could not be reached':e.code==='daily_limit'?'has reached today\'s limit on this device':e.code==='access'?'needs the access code':e.code==='not_configured'?'is not switched on yet (no token on the server)':e.up===401||e.up===403?'refused the token (check REPLICATE_API_TOKEN)':e.up===402?'needs billing: add a card and credit in Replicate':e.up===429?'is busy or rate-limited, try again in a minute':'failed ('+e.code+(e.up?' '+e.up:'')+(e.detail?': '+String(e.detail).slice(0,120):'')+')'; proWhy='The piano model '+why+'.'; say(proWhy+' Using the built-in note finder instead…',true); await new Promise(r=>setTimeout(r,1500)); }
      S.pro=false;
    }
    workNote(''); work(0,3);
    const bp=await getModel(); work(0,6);
    const mono=await toMono22k(buf); work(1,10);
    const careful=!!$('txCareful')&&$('txCareful').checked, passes=careful?[0,0.3,-0.3]:[0];
    const PP=k=>p=>{ const v=10+68*(k+p)/passes.length; work(v<40?1:2,v); workNote('Listening'+(passes.length>1?' (pass '+(k+1)+' of '+passes.length+')':'')+'… '+Math.round(p*100)+'%'); };
    let base; try{ base=await runPass(bp,mono,careful?'pass 1 of '+passes.length:'',PP(0)); }catch(e){ if(/shader|webgl|context/i.test(String(e&&e.message))){ say('Your graphics card rejected the note finder. Switching to a slower safe mode…'); useSafeMode(); const bp2=await getModel(); base=await runPass(bp2,mono,''); } else throw e; }
    let raw=base;
    if(careful){ const others=[]; for(let k=1;k<passes.length;k++){ const ratio=Math.pow(2,passes[k]/12), r=await runPass(bp,resample(mono,ratio),'pass '+(k+1)+' of '+passes.length,PP(k)); others.push({r,ratio}); } say('Comparing the passes…'); raw=fuse(base,others); }
    work(3,80); workNote('Writing down each note…'); await new Promise(r=>setTimeout(r,30)); S.raw=raw; S.sens=sensVal(); const notes=extract(S.raw,S.sens); work(3,100); await new Promise(r=>setTimeout(r,400));
    await showResult({blob,notes,dur:buf.duration,title,long,fresh:true,pro:false});
    saveItem({blob,notes,dur:buf.duration,title:title||'Recording'});
  }catch(e){ say(e&&e.message?e.message:'Something went wrong while reading the audio.',true); }
  finally{ workEnd(); S.busy=false; setBusy(false); }
}


function clearCurrent(quiet){
  try{ localStorage.removeItem('tx-last'); }catch(_){}
  stopPlay(); if(S.audio){ try{ S.audio.pause(); }catch(_){} S.audio=null; } if(S.url){ URL.revokeObjectURL(S.url); S.url=null; }
  S.notes=[]; S.baseNotes=null; S.raw=null; S.pro=false; S.itemId=null; S.dur=0; S.loopA=S.loopB=null; S.title='';
  const set=(id,f)=>{ const e=$(id); if(e) f(e); };
  set('txTitle',e=>e.textContent=''); set('txKey',e=>e.textContent='Key: –'); set('txTime',e=>e.textContent='0:00 / 0:00'); set('txSeek',e=>{ e.max='0'; e.value='0'; });
  ['txPlay','txBack','txMidi','txWav','txAsk'].forEach(id=>set(id,e=>e.disabled=true));
  if(!quiet) say('Removed. Upload a file or record to start again.'); try{ draw(0); }catch(_){}
}

function showResult({blob,notes,dur,title,long,fresh,pro}){
  S.pro=!!pro;
  if(!fresh) S.raw=null; S.baseNotes=notes; S.itemId=null; loadPiano();
  if(S.url) URL.revokeObjectURL(S.url);
  S.url=URL.createObjectURL(blob); S.notes=notes; S.dur=dur; S.title=title||'Recording';
  stopPlay(); if(S.audio){ S.audio.pause(); }
  S.audio=new Audio(S.url); S.audio.preservesPitch=true; S.audio.mozPreservesPitch=true; S.audio.webkitPreservesPitch=true; S.audio.preload='auto';
  S.audio.onended=()=>{ if(S.playing) pausePlay(); };
  S.loopA=S.loopB=null; S.metOrigin=0; applyMix(); S.audio.playbackRate=S.rate;
  setNorm(); assignHands(); fitRange(); const key=detectKey(); $('txKey').textContent=key?('Key: '+key.label):'Key: –';
  $('txTitle').textContent=S.title+' · '+notes.length+' notes'+(long?' (first 5 minutes only)':'');
  $('txSeek').max=String(Math.floor(S.dur*100)); $('txSeek').value='0'; $('txTime').textContent='0:00 / '+fmt(S.dur); $('txPlay').disabled=false; $('txBack').disabled=false; $('txMidi').disabled=!notes.length; $('txWav').disabled=!notes.length; $('txAsk').disabled=!notes.length; $('txClearLoop').disabled=false;
  say((proWhy?proWhy+' ':'')+(notes.length?'Done. Press Play: the notes fall onto the keys in time with the recording.':'I could not find clear notes in this audio. Try a recording with less noise, or a single instrument.'),!!proWhy);
  draw(0);
}

/* ---------- saved library (in this browser only, IndexedDB) ---------- */
let dbP=null;
function db(){ if(!dbP) dbP=new Promise((res,rej)=>{ const r=indexedDB.open('bts-transcribe',1); r.onupgradeneeded=()=>r.result.createObjectStore('items',{keyPath:'id'}); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); }); return dbP; }
const tx=(mode,fn)=>db().then(d=>new Promise((res,rej)=>{ const t=d.transaction('items',mode), st=t.objectStore('items'), q=fn(st); t.oncomplete=()=>res(q&&q.result); t.onerror=()=>rej(t.error); }));
async function saveItem(it){ try{ const id=Date.now()+'-'+Math.random().toString(36).slice(2,6); S.itemId=id; try{ localStorage.setItem('tx-last',id); }catch(_){} await tx('readwrite',st=>st.put({id,when:Date.now(),title:it.title,dur:it.dur,notes:it.notes,blob:it.blob})); renderLib(); }catch(e){ say('Done, but this browser would not save it to your library (private browsing?).',true); } }
async function renderLib(){
  const box=$('txLib'); if(!box) return; let items=[]; try{ items=(await tx('readonly',st=>st.getAll()))||[]; }catch(e){ box.textContent='Your library is not available in this browser mode.'; return; }
  items.sort((a,b)=>b.when-a.when); box.textContent='';
  if(!items.length){ box.innerHTML='<span class="help">Nothing saved yet. Every transcription you make is saved here, in this browser only.</span>'; return; }
  items.forEach(it=>{ const row=document.createElement('div'); row.className='txitem';
    const t=document.createElement('span'); t.className='txt'; t.textContent=it.title+' · '+it.notes.length+' notes · '+fmt(it.dur)+' · '+new Date(it.when).toLocaleDateString();
    const o=document.createElement('button'); o.className='btn sm'; o.textContent='Open'; o.onclick=()=>{ try{ localStorage.setItem('tx-last',it.id); }catch(_){} showResult({pro:it.pro,blob:it.blob,notes:it.notes,dur:it.dur,title:it.title}); say('Opened "'+it.title+'" from your library.'); };
    const r=document.createElement('button'); r.className='btn sm'; r.textContent='Rename'; r.onclick=async()=>{ const n=window.prompt('Name for this transcription',it.title); if(n&&n.trim()){ it.title=n.trim().slice(0,80); await tx('readwrite',st=>st.put(it)); renderLib(); } };
    const x=document.createElement('button'); x.className='btn sm'; x.textContent='Delete'; x.onclick=async()=>{ if(window.confirm('Delete "'+it.title+'" from your library?')){ await tx('readwrite',st=>st.delete(it.id)); try{ if(localStorage.getItem('tx-last')===it.id) localStorage.removeItem('tx-last'); }catch(_){} if(S.itemId===it.id) clearCurrent(); renderLib(); } };
    row.append(t,o,r,x); box.appendChild(row); });
}
function setBusy(b){ ['txFile','txRec'].forEach(i=>{ const e=$(i); if(e) e.disabled=b&&i!=='txRec'; }); $('txFileBtn').disabled=b; }

/* ---------- microphone ---------- */
async function toggleRec(){
  if(S.rec){ S.rec.stop(); return; }
  try{
    const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}});
    S.recChunks=[]; const mr=new MediaRecorder(stream); S.rec=mr;
    mr.ondataavailable=e=>{ if(e.data&&e.data.size) S.recChunks.push(e.data); };
    mr.onstop=()=>{ stream.getTracks().forEach(t=>t.stop()); const blob=new Blob(S.recChunks,{type:mr.mimeType||'audio/webm'}); S.rec=null; $('txRec').textContent='● Record with the microphone'; $('txRec').classList.remove('on'); transcribeBlob(blob,'My recording'); };
    mr.start(); $('txRec').textContent='■ Stop and transcribe'; $('txRec').classList.add('on'); say('Recording… play or sing, then press Stop.');
  }catch(e){ S.rec=null; say('The microphone is not available. Allow microphone access in your browser, or choose an audio file instead.',true); }
}

/* ---------- key detection ---------- */
function detectKey(){
  if(!S.notes.length) return null; const h=new Array(12).fill(0); S.notes.forEach(n=>h[n.p%12]+=n.d*(0.5+n.a));
  const corr=(prof,r)=>{ let sx=0,sy=0,sxx=0,syy=0,sxy=0; for(let i=0;i<12;i++){ const x=h[(i+r)%12],y=prof[i]; sx+=x;sy+=y;sxx+=x*x;syy+=y*y;sxy+=x*y; } const c=sxy-sx*sy/12, d=Math.sqrt((sxx-sx*sx/12)*(syy-sy*sy/12)); return d?c/d:0; };
  let best=null; for(let r=0;r<12;r++){ for(const [prof,mode] of [[MAJ,'major'],[MIN,'minor']]){ const c=corr(prof,r); if(!best||c>best.c) best={c,r,mode}; } }
  const k=(NAMES_S[best.r]); const flatsTonic=NAMES_F[best.r]; const useFlat=FLAT_KEYS.has(flatsTonic+(best.mode==='minor'?'m':'')); const tonic=useFlat?flatsTonic:k;
  const rel=best.mode==='major'?nm((best.r+9)%12,useFlat)+' minor':nm((best.r+3)%12,useFlat)+' major';
  S.flats=useFlat; return {label:tonic+' '+best.mode+' (same notes as '+rel+')'};
}

/* ---------- note range for the keyboard ---------- */
const KB={61:[36,96],76:[28,103],88:[21,108]};
function syncKb(){ document.querySelectorAll('#txKbSeg button').forEach(b=>b.setAttribute('aria-pressed',String(+b.dataset.k===S.kbd))); }
function fitRange(){
  if(S.kbd&&KB[S.kbd]){ S.lo=KB[S.kbd][0]; S.hi=KB[S.kbd][1]; return; }
  if(!S.notes.length){ S.lo=36; S.hi=95; return; }
  const ps=S.notes.map(n=>n.p).sort((a,b)=>a-b), lo=ps[Math.floor(ps.length*0.01)], hi=ps[Math.ceil(ps.length*0.99)-1];
  let a=Math.floor(lo/12)*12, b=Math.ceil((hi+1)/12)*12-1; while(b-a<59){ if(a>21) a-=12; if(b-a<59&&b<108) b+=12; if(a<=21&&b>=108) break; } S.lo=Math.max(21,a); S.hi=Math.min(108,b);
}

/* ---------- playback ---------- */
const cur=()=>S.audio?S.audio.currentTime:0;
function applyMix(){ const m=S.mixNote; if(S.audio) S.audio.volume=Math.min(1,Math.max(0,1-m*1.0)); if(S.gain) S.gain.gain.value=Math.min(1,m*1.2+0.0001); }
function freq(p){ return S.a4*Math.pow(2,(p-69)/12); }
let pianoReady=false;
function loadPiano(){ try{ if(typeof BANK==='undefined'||typeof loadBank!=='function') return; if(BANK.ready){ pianoReady=true; return; } loadBank(S.ac).then(()=>{ pianoReady=!!BANK.ready; }); }catch(_){} }
// one piano note, from the Studio's own recorded piano samples (nearest sample, pitch-shifted), into any context
// a little room around the piano, so notes sit in a space instead of sounding dry and clipped
function makeFx(ac,dest){
  const inp=ac.createGain(), conv=ac.createConvolver(), wet=ac.createGain(), sr=ac.sampleRate, len=Math.floor(sr*1.7), buf=ac.createBuffer(2,len,sr);
  for(let c=0;c<2;c++){ const d=buf.getChannelData(c); for(let i=0;i<len;i++) d[i]=(Math.random()*2-1)*Math.pow(1-i/len,2.6); }
  conv.buffer=buf; wet.gain.value=0.13; inp.connect(dest); inp.connect(conv); conv.connect(wet); wet.connect(dest); return inp;
}
function pianoNote(ac,dest,midi,at,dur,vel,a4){
  const keys=BANK.keys.piano, buf=BANK.buf.piano; let k=keys[0]; for(const x of keys) if(Math.abs(x-midi)<Math.abs(k-midi)) k=x;
  const src=ac.createBufferSource(); src.buffer=buf[k]; src.playbackRate.value=Math.pow(2,(midi-k)/12)*(a4/440);
  const v=Math.max(0.05,Math.min(1,vel)), g=ac.createGain(), lp=ac.createBiquadFilter(); lp.type='lowpass'; lp.frequency.value=1800+6000*Math.min(1,v*1.6);
  const hold=Math.max(0.3,dur), end=Math.min(at+hold+0.9,at+2.8);   // let the note ring and fade like a real piano instead of cutting off
  g.gain.setValueAtTime(0.9*(0.25+0.75*v),at); g.gain.setValueAtTime(0.9*(0.25+0.75*v),Math.min(at+hold,end-0.05)); g.gain.exponentialRampToValueAtTime(0.0001,end);
  let out=g; if(ac.createStereoPanner){ const pn=ac.createStereoPanner(); pn.pan.value=Math.max(-0.55,Math.min(0.55,(midi-62)/70)); g.connect(pn); out=pn; }
  src.connect(lp); lp.connect(g); out.connect(dest); src.start(at); src.stop(end+0.05);
}
function playNote(p,at,dur,vel){
  const m=p+S.tr;
  if(pianoReady&&BANK.ready&&BANK.keys.piano){ if(!S.fx) S.fx=makeFx(S.ac,S.gain); pianoNote(S.ac,S.fx,m,at,dur/S.rate,vel,S.a4); return; }
  const ac=S.ac, o=ac.createOscillator(), o2=ac.createOscillator(), g=ac.createGain();
  o.type='triangle'; o2.type='sine'; const f=freq(m); o.frequency.value=f; o2.frequency.value=f*2;
  const v=0.08+0.22*Math.min(1,vel), end=at+Math.max(0.12,dur/S.rate); g.gain.setValueAtTime(0,at); g.gain.linearRampToValueAtTime(v,at+0.01); g.gain.exponentialRampToValueAtTime(v*0.35,at+Math.min(0.4,(end-at)*0.6)); g.gain.exponentialRampToValueAtTime(0.0001,end+0.12);
  const g2=ac.createGain(); g2.gain.value=0.25; o.connect(g); o2.connect(g2); g2.connect(g); g.connect(S.gain); o.start(at); o2.start(at); o.stop(end+0.15); o2.stop(end+0.15);
}
// Save the notes as a clean piano WAV file (transposition and tuning applied)
async function saveWav(){
  if(!S.notes.length) return; const btn=$('txWav'); btn.disabled=true; const old=btn.textContent; btn.textContent='Making the audio file…';
  try{
    const ac=ensureCtx(); if(typeof loadBank==='function') await loadBank(ac); if(!(BANK.ready&&BANK.keys.piano)) throw new Error('The piano sounds did not load. Reload and try again.');
    const sr=44100, len=Math.ceil((S.dur+3)*sr), off=new OfflineAudioContext(2,len,sr), mast=off.createGain(); mast.gain.value=0.7; mast.connect(off.destination); const fxIn=makeFx(off,mast);
    S.notes.forEach(n=>pianoNote(off,fxIn,n.p+S.tr,n.t,n.d,velOf(n.a),S.a4));
    const r=await off.startRendering(); let L=r.getChannelData(0), R=r.getChannelData(1), end=L.length; while(end>sr&&Math.abs(L[end-1])<0.0005&&Math.abs(R[end-1])<0.0005) end--;
    end=Math.min(L.length,end+Math.round(sr*0.3)); let pk=0; for(let i=0;i<end;i++){ pk=Math.max(pk,Math.abs(L[i]),Math.abs(R[i])); } const gn=pk>0?0.89/pk:1; const data=new DataView(new ArrayBuffer(44+end*4)); const w=(o,t)=>{ for(let i=0;i<t.length;i++) data.setUint8(o+i,t.charCodeAt(i)); };
    w(0,'RIFF'); data.setUint32(4,36+end*4,true); w(8,'WAVEfmt '); data.setUint32(16,16,true); data.setUint16(20,1,true); data.setUint16(22,2,true); data.setUint32(24,sr,true); data.setUint32(28,sr*4,true); data.setUint16(32,4,true); data.setUint16(34,16,true); w(36,'data'); data.setUint32(40,end*4,true);
    for(let i=0;i<end;i++){ data.setInt16(44+i*4,Math.max(-1,Math.min(1,L[i]*gn))*32767,true); data.setInt16(46+i*4,Math.max(-1,Math.min(1,R[i]*gn))*32767,true); }
    const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([data.buffer],{type:'audio/wav'})); a.download=(S.title||'recording').replace(/[^\w\- ]+/g,'')+' (piano).wav'; document.body.appendChild(a); a.click(); setTimeout(()=>{ URL.revokeObjectURL(a.href); a.remove(); },2000);
    say('Saved a clean piano version of the notes as a WAV file.');
  }catch(e){ say(e&&e.message?e.message:'Could not make the audio file.',true); }
  finally{ btn.disabled=false; btn.textContent=old; }
}
// move the sensitivity slider: look again at the original analysis when it is still here, otherwise just tidy harder
function applySens(){
  if(!S.audio) return; const s=sensVal(); let notes;
  if(S.pro){ notes=cleanupPro(S.baseNotes||S.notes,s); } else if(S.raw){ notes=extract(S.raw,s); } else { notes=cleanup(S.baseNotes||S.notes,s); }
  S.notes=notes; setNorm(); stopPlay(); resetSched(); assignHands(); fitRange(); const key=detectKey(); $('txKey').textContent=key?('Key: '+key.label):'Key: –';
  $('txTitle').textContent=S.title+' · '+notes.length+' notes'; $('txMidi').disabled=!notes.length; $('txWav').disabled=!notes.length; $('txAsk').disabled=!notes.length; draw(cur());
  say(notes.length+' notes at this sensitivity.'+(S.raw||S.pro&&S.baseNotes?'':' (On a reopened recording the slider can only remove notes.)'));
  if(S.itemId){ const id=S.itemId; tx('readwrite',st=>{ const q=st.get(id); q.onsuccess=()=>{ if(q.result){ q.result.notes=notes; st.put(q.result); } }; }).catch(()=>{}); }
}

// take the part of the recording the student is stuck on to Class
function askClass(){
  if(!S.notes.length||!window.CLASS) return; const t=cur(), flats=!!S.flats;
  const name=n=>nm(n.p+S.tr,flats)+oct(n.p+S.tr), inRange=(a,b)=>S.notes.filter(n=>n.t<b&&n.t+n.d>a);
  let a,b,what;
  if(S.loopA!=null&&S.loopB!=null&&S.loopB>S.loopA){ a=S.loopA; b=S.loopB; what='the section from '+fmt(a)+' to '+fmt(b)+' (my loop)'; }
  else { a=Math.max(0,t-0.05); b=t+0.6; what='the moment at '+fmt(t); }
  let ns=inRange(a,b).sort((x,y)=>x.t-y.t||x.p-y.p).slice(0,40);
  if(!ns.length){ say('I could not find notes there. Move to a spot where notes are falling, or set a loop around the part you want to ask about.',true); return; }
  const list=ns.map(name).join(' '), key=($('txKey').textContent||'').replace(/^Key:\s*/,'');
  const range=S.loopA!=null&&S.loopB!=null;
  const q=range?`I'm breaking down "${S.title}" in the Transcription Studio and I'm stuck on ${what}. The notes there, in order, are: ${list}. The key looks like ${key}. What chords or run is this, and how do I play and practice it?`
               :`I'm breaking down "${S.title}" in the Transcription Studio. At ${fmt(t)} these notes sound together: ${list}. The key looks like ${key}. What chord or run is this, and how do I play it?`;
  const heard='Transcription Studio transcription of "'+S.title+'" (notes found by software, so a few may be wrong). Key: '+key+'. '+what+': '+list;
  window.CLASS.askAbout(q,{heard,fresh:false});
}
function click(at,accent){ const ac=S.ac, o=ac.createOscillator(), g=ac.createGain(); o.frequency.value=accent?1500:1000; g.gain.setValueAtTime(0.0001,at); g.gain.exponentialRampToValueAtTime(accent?0.6:0.4,at+0.002); g.gain.exponentialRampToValueAtTime(0.0001,at+0.05); o.connect(g); g.connect(S.ac.destination); o.start(at); o.stop(at+0.06); }
function resetSched(){ S.sched.clear(); S.metNext=null; S.offs=[]; }
function setNorm(){ const a=S.notes.map(n=>n.a).sort((x,y)=>x-y); S.aNorm=a.length?Math.max(0.2,a[Math.floor(a.length*0.95)]||a[a.length-1]):1; }
const velOf=a=>Math.max(0.12,Math.min(1,Math.pow(a/(S.aNorm||1),0.85)));
function scheduleAhead(t){
  const ac=S.ac, ahead=0.3*S.rate, now=ac.currentTime;
  // Notes keep the exact times found in the recording (no quantizing). To land them on the recording's own beat, lock the audio element's clock to the audio-context clock.
  S.offs=S.offs||[]; S.offs.push(now-t/S.rate); if(S.offs.length>30) S.offs.shift(); const off=Math.min(...S.offs), nudge=(S.nudge||0)/1000;
  if(S.mixNote>0.02){ for(let i=0;i<S.notes.length;i++){ const n=S.notes[i]; if(n.t>t+ahead) break; if(n.t<t-0.25||S.sched.has(i)) continue; S.sched.add(i); const when=Math.max(now,off+n.t/S.rate+nudge); playNote(n.p,when,n.d,velOf(n.a)); } }
  if(S.met){ const sp=60/S.bpm; if(S.metNext==null){ S.metNext=Math.max(0,Math.ceil((t-S.metOrigin)/sp-1e-6)); }
    while(S.metOrigin+S.metNext*sp<=t+ahead){ const bt=S.metOrigin+S.metNext*sp; if(bt>=t-0.02) click(now+Math.max(0,(bt-t)/S.rate),S.metNext%S.bpb===0); S.metNext++; } }
}
function startPlay(){ if(!S.audio) return; ensureCtx(); applyMix(); S.audio.playbackRate=S.rate; resetSched(); S.audio.play().then(()=>{ S.playing=true; $('txPlay').textContent='❚❚ Pause'; bgTick.start(); loop(); }).catch(()=>say('Press Play again to start the sound.',true)); }
function pausePlay(){ if(S.audio) S.audio.pause(); S.playing=false; bgTick.stop(); $('txPlay').textContent='▶ Play'; cancelAnimationFrame(S.raf); draw(cur()); }
function stopPlay(){ if(S.audio&&S.playing) pausePlay(); }
function seek(t){ if(!S.audio) return; S.audio.currentTime=Math.max(0,Math.min(S.dur,t)); resetSched(); draw(cur()); $('txSeek').value=String(Math.floor(cur()*100)); $('txTime').textContent=fmt(cur())+' / '+fmt(S.dur); }
const fmt=t=>{ t=Math.max(0,t); const m=Math.floor(t/60), s=Math.floor(t%60); return m+':'+String(s).padStart(2,'0'); };
// Scheduling runs on a worker timer, not requestAnimationFrame, so playback keeps going (in time) when you switch tabs.
const bgTick=(()=>{ let w=null,iv=null; const run=()=>{ if(!S.playing||!S.audio) return; const t=cur();
    if(S.loopA!=null&&S.loopB!=null&&S.loopB>S.loopA&&t>=S.loopB){ seek(S.loopA); return; }
    scheduleAhead(t); };
  const mk=()=>{ try{ const u=URL.createObjectURL(new Blob(["let i=null;onmessage=e=>{clearInterval(i);i=null;if(e.data==='start')i=setInterval(()=>postMessage(0),25);};"],{type:'text/javascript'})); w=new Worker(u); w.onmessage=run; }catch(_){ w=null; } };
  return { start(){ if(!w&&!iv) mk(); if(w) w.postMessage('start'); else { clearInterval(iv); iv=setInterval(run,25); } }, stop(){ if(w) w.postMessage('stop'); if(iv){ clearInterval(iv); iv=null; } } };
})();
function loop(){
  const t=cur();
  draw(t); $('txSeek').value=String(Math.floor(t*100)); $('txTime').textContent=fmt(t)+' / '+fmt(S.dur);
  if(S.playing) S.raf=requestAnimationFrame(loop);
}
document.addEventListener('visibilitychange',()=>{ if(!document.hidden&&S.playing){ cancelAnimationFrame(S.raf); loop(); } });


/* ---------- left and right hand (two colours, like the Studio keyboard) ---------- */
const LH_COL='#4fc6e0', RH_COL='#ec6ce0';
function assignHands(){
  const N=S.notes; if(!N.length) return;
  if(S.hands==='c4'){ N.forEach(n=>n.h=n.p<60?0:1); return; }
  let lc=48, rc=72; const groups=[]; let g=null;
  N.forEach(n=>{ if(g&&n.t-g.t<0.07){ g.n.push(n); } else { g={t:n.t,n:[n]}; groups.push(g); } });
  groups.forEach(gr=>{
    const ns=gr.n.slice().sort((a,b)=>a.p-b.p);
    if(ns.length>=2){
      // look for a clear gap between the hands inside the middle of the keyboard
      let best=-1,gap=0,bs=-1e9; for(let i=0;i<ns.length-1;i++){ const d=ns[i+1].p-ns[i].p, mid=(ns[i].p+ns[i+1].p)/2; if(mid<45||mid>75) continue; const lo=ns.slice(0,i+1).reduce((a,n)=>a+n.p,0)/(i+1), hi=ns.slice(i+1).reduce((a,n)=>a+n.p,0)/(ns.length-i-1), sc=d-Math.abs(lo-lc)*0.15-Math.abs(hi-rc)*0.15; if(sc>bs){ bs=sc; gap=d; best=i; } }
      if(best>=0&&gap>=5){ ns.forEach((n,i)=>n.h=i<=best?0:1); }
      else{ const m=ns.reduce((a,n)=>a+n.p,0)/ns.length, h=Math.abs(m-lc)<=Math.abs(m-rc)?0:1; ns.forEach(n=>n.h=h); }
    } else { const n=ns[0]; n.h=n.p<=47?0:n.p>=73?1:(Math.abs(n.p-lc)<=Math.abs(n.p-rc)-1?0:1); }
    ns.forEach(n=>{ if(n.h===0) lc=lc*0.8+n.p*0.2; else rc=rc*0.8+n.p*0.2; });
    lc=Math.min(lc,60); rc=Math.max(rc,60);
  });
}
const noteHue=(n)=>HUES[((n.p+S.tr)%12+12)%12];
function hsl2hex(h,sat,l){ sat/=100; l/=100; const k=n=>(n+h/30)%12, a=sat*Math.min(l,1-l), f=n=>l-a*Math.max(-1,Math.min(k(n)-3,Math.min(9-k(n),1))); return '#'+[f(0),f(8),f(4)].map(v=>Math.round(v*255).toString(16).padStart(2,'0')).join(''); }
/* lighter or darker of a #rrggbb colour (f>0 toward white, f<0 toward black) */
function shade(hex,f){ const n=parseInt(hex.slice(1),16); let r=n>>16&255, gg=n>>8&255, b=n&255; const m=v=>Math.round(f>=0?v+(255-v)*f:v*(1+f)); return '#'+[m(r),m(gg),m(b)].map(v=>Math.max(0,Math.min(255,v)).toString(16).padStart(2,'0')).join(''); }
const LH_OLD='#1c7ed6', RH_OLD='#f76707';
const handCol=h=>S.view==='classic'?(h===0?LH_OLD:RH_OLD):(h===0?LH_COL:RH_COL);
function noteFill(n){ if(S.hands==='note') return hsl2hex(noteHue(n),85,55); return handCol(n.h); }
/* ---------- chord name for the toolbar pill ---------- */
const CHQ=[['',[0,4,7]],['m',[0,3,7]],['7',[0,4,7,10]],['maj7',[0,4,7,11]],['m7',[0,3,7,10]],['m7♭5',[0,3,6,10]],['dim',[0,3,6]],['dim7',[0,3,6,9]],['aug',[0,4,8]],['sus2',[0,2,7]],['sus4',[0,5,7]],['7sus4',[0,5,7,10]],['7sus2',[0,2,7,10]],['6',[0,4,7,9]],['m6',[0,3,7,9]],['add9',[0,2,4,7]],['9',[0,2,4,7,10]],['maj9',[0,2,4,7,11]],['m9',[0,2,3,7,10]],['m(maj7)',[0,3,7,11]]];
function chordAt(t){ const w=new Array(12).fill(0); let bass=null;
  for(const n of S.notes){ if(n.t>t+0.06) break; if(n.t+n.d<t-0.05) continue; const p=n.p+S.tr; w[((p%12)+12)%12]+=0.5+(n.a||0)/(S.aNorm||1); if(bass==null||p<bass) bass=p; }
  const pcs=[]; for(let i=0;i<12;i++) if(w[i]>0) pcs.push(i); if(pcs.length<3) return null;
  const b=((bass%12)+12)%12; let best=null;
  for(const r of pcs) for(const [q,iv] of CHQ){ const set=iv.map(x=>(x+r)%12); let s=0; for(const pc of set){ if(w[pc]>0) s+=2; else s-=(pc===(r+7)%12?0.4:1.6); } for(const pc of pcs) if(!set.includes(pc)) s-=1.2; if(r===b) s+=0.8; s-=iv.length*0.05; if(!best||s>best.s) best={s,r,q}; }
  if(!best||best.s<4) return null; const fl=!!S.flats; return nm(best.r,fl)+best.q+(b!==best.r?'/'+nm(b,fl):''); }
/* ---------- the slim toolbar over the falling notes ---------- */
const TB={};
function tbUpd(t){ const bar=$('txBar'); if(!bar) return;
  const time=fmt(t)+'<span class="tbtot"> / '+fmt(S.dur)+'</span>'; if(TB.time!==time){ TB.time=time; $('tbTime').innerHTML=time; }
  const pct=S.dur?Math.max(0,Math.min(100,t/S.dur*100)):0; if(Math.abs((TB.pct||0)-pct)>0.05||!S.dur){ TB.pct=pct; $('tbProg').style.width=pct+'%'; }
  const pl=!!S.playing; if(TB.pl!==pl){ TB.pl=pl; $('tbPlay').innerHTML=pl?ICON.pause:ICON.play; $('tbPlay').setAttribute('aria-label',pl?'Pause':'Play'); }
  $('tbPlay').disabled=!S.audio;
  let ch=S.notes.length?chordAt(t):null; if(ch) TB.lastCh=ch; else if(!S.notes.length||!S.playing&&t<0.05) TB.lastCh=null; ch=TB.lastCh||'–'; if(TB.ch!==ch){ TB.ch=ch; $('tbChord').textContent=ch; }
  const kt=($('txKey')&&$('txKey').textContent||'').replace(/^Key:\s*/,''), km=/^(\S+)\s+(major|minor)/.exec(kt), key='Key: '+(km?km[1]+(km[2]==='minor'?'m':''):'–'); if(TB.key!==key){ TB.key=key; $('tbKey').textContent=key; }
  const lp=S.loopA!=null; $('tbLoop').setAttribute('aria-pressed',String(lp)); $('tbLoop').title=S.loopA==null?'Loop: set the start here':S.loopB==null?'Loop: set the end here':'Loop on (tap to clear)';
  const sp=Math.round(S.rate*100); $('tbSpeedV').textContent=sp===100?'':sp+'%';
  const mx=+(($('txMix')||{}).value||100); $('tbMixV').textContent=mx>=99?'':mx<=1?'Rec':'Mix';
  const kb=S.kbd===0?'Fit':String(S.kbd||88); $('tbKbdV').textContent=kb;
}
const ICON={
  menu:'<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2.2" class="f"/><circle cx="15" cy="12" r="2.2" class="f"/><circle cx="8" cy="18" r="2.2" class="f"/></svg>',
  speed:'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 12l4.5-4.5"/><path d="M12 5v1.5M5 12h1.5M17.5 12H19M7 7l1 1"/></svg>',
  wave:'<svg viewBox="0 0 24 24"><path d="M3 12h1M6.5 8v8M10 4v16M13.5 7v10M17 9.5v5M20.5 11v2"/></svg>',
  loop:'<svg viewBox="0 0 24 24"><path d="M17 3l3 3-3 3"/><path d="M4 12V9a3 3 0 013-3h13"/><path d="M7 21l-3-3 3-3"/><path d="M20 12v3a3 3 0 01-3 3H4"/></svg>',
  kbd:'<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M8.2 4v16M12 4v16M15.8 4v16"/><rect x="6.6" y="4" width="3.2" height="9" rx=".6" class="f"/><rect x="14.2" y="4" width="3.2" height="9" rx=".6" class="f"/></svg>',
  play:'<svg viewBox="0 0 24 24"><path d="M7 4.5v15l12.5-7.5z" class="f"/></svg>',
  pause:'<svg viewBox="0 0 24 24"><rect x="6" y="4.5" width="4" height="15" rx="1.2" class="f"/><rect x="14" y="4.5" width="4" height="15" rx="1.2" class="f"/></svg>',
  full:'<svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
  close:'<svg viewBox="0 0 24 24"><path d="M5.5 5.5l13 13M18.5 5.5l-13 13"/></svg>'
};
function tbInit(){ const st=document.querySelector('#txCard .txstage'); if(!st||$('txBar')) return;
  const bar=document.createElement('div'); bar.className='txbar'; bar.id='txBar';
  bar.innerHTML='<div class="tbl"><button type="button" id="tbMenu" aria-label="Settings" title="Settings (the Console)">'+ICON.menu+'</button><button type="button" id="tbSpeed" aria-label="Speed" title="Speed: 100%, 75%, 50%">'+ICON.speed+'<small id="tbSpeedV"></small></button><button type="button" id="tbMix" aria-label="Sound" title="Sound: piano notes, both, or the recording">'+ICON.wave+'<small id="tbMixV"></small></button><button type="button" id="tbLoop" aria-label="Loop" aria-pressed="false">'+ICON.loop+'</button><button type="button" id="tbKbd" aria-label="Keyboard size" title="Keyboard: 88, 76, 61 keys or fit the notes">'+ICON.kbd+'<small id="tbKbdV"></small></button></div>'
    +'<div class="tbr"><span class="tbpill tbch" id="tbChord" title="Chord now">–</span><span class="tbpill" id="tbKey">Key: –</span><button type="button" id="tbPlay" aria-label="Play" disabled>'+ICON.play+'</button><span class="tbtime" id="tbTime">0:00 / 0:00</span><button type="button" id="tbFull" aria-label="Full screen" title="Full screen">'+ICON.full+'</button></div>'
    +'<div class="tbprog" id="tbSeek" role="slider" aria-label="Position" tabindex="0"><b id="tbProg"></b></div>';
  st.insertBefore(bar,st.firstChild);
  $('tbMenu').onclick=()=>{ if(window.APPSHELL&&APPSHELL.isPhone()&&!st.classList.contains('fs')){ APPSHELL.toggleCon('txConP'); return; } const con=$('txConP'); if(con){ if(st.classList.contains('fs')) fullView(false); setTimeout(()=>con.scrollIntoView({behavior:'smooth',block:'start'}),st.classList.contains('fs')?120:0); } else $('txMenuBtn').click(); };
  $('tbPlay').onclick=()=>{ if(S.audio) S.playing?pausePlay():startPlay(); };
  $('tbSpeed').onclick=()=>{ const sp=Math.round(S.rate*100), nx=sp>75?75:sp>50?50:100; if(S.setRate) S.setRate(nx); tbUpd(cur()); };
  $('tbMix').onclick=()=>{ const m=$('txMix'); const v=+m.value, nx=v>=99?50:v>1?0:100; m.value=String(nx); m.dispatchEvent(new Event('input')); tbUpd(cur()); };
  $('tbLoop').onclick=()=>{ if(S.loopA==null) $('txSetA').click(); else if(S.loopB==null) $('txSetB').click(); else $('txClearLoop').click(); tbUpd(cur()); };
  $('tbKbd').onclick=()=>{ const order=[88,76,61,0], i=order.indexOf(S.kbd), nx=order[(i+1)%order.length]; $('txKbd').value=String(nx); $('txKbd').dispatchEvent(new Event('change')); tbUpd(cur()); };
  $('tbFull').onclick=()=>fullView(!st.classList.contains('fs'));
  const sk=$('tbSeek'); let drag=false; const at=e=>{ const r=sk.getBoundingClientRect(); if(S.dur) seek((e.clientX-r.left)/r.width*S.dur); tbUpd(cur()); };
  sk.addEventListener('pointerdown',e=>{ if(!S.audio) return; drag=true; try{ sk.setPointerCapture(e.pointerId); }catch(_){} at(e); }); sk.addEventListener('pointermove',e=>{ if(drag) at(e); }); sk.addEventListener('pointerup',()=>drag=false); sk.addEventListener('pointercancel',()=>drag=false);
  sk.addEventListener('keydown',e=>{ if(!S.audio) return; if(e.key==='ArrowRight'||e.key==='ArrowLeft'){ e.preventDefault(); e.stopPropagation(); seek(cur()+(e.key==='ArrowRight'?5:-5)); tbUpd(cur()); } });
  document.addEventListener('fullscreenchange',()=>{ if(!document.fullscreenElement&&st.classList.contains('fs')) fullView(false,true); });
  document.addEventListener('keydown',e=>{ if(e.key==='Escape'&&st.classList.contains('fs')) fullView(false); });
  tbUpd(cur());
}
function fullView(on,fromBrowser){ const st=document.querySelector('#txCard .txstage'); if(!st) return; st.classList.toggle('fs',on); document.body.classList.toggle('tx-fs',on);
  $('tbFull').innerHTML=on?ICON.close:ICON.full; $('tbFull').setAttribute('aria-label',on?'Close full screen':'Full screen'); $('tbFull').title=on?'Close full screen':'Full screen';
  try{ if(on){ if(st.requestFullscreen&&!document.fullscreenElement) st.requestFullscreen().then(()=>{ try{ screen.orientation&&screen.orientation.lock&&screen.orientation.lock('landscape').catch(()=>{}); }catch(_){} }).catch(()=>{}); } else if(!fromBrowser&&document.fullscreenElement){ document.exitFullscreen().catch(()=>{}); } }catch(_){}
  setTimeout(()=>draw(cur()),60); }
/* ---------- falling notes ---------- */
const HUES=[210,255,300,345,25,50,95,150,175,190,230,280];
const STARS=Array.from({length:140},(_,i)=>{ const r=k=>{ const x=Math.sin(i*127.1+k*311.7)*43758.5453; return x-Math.floor(x); }; return [r(1),r(2),0.35+r(3)*1.05,0.12+r(4)*0.45,0.4+r(5)*1.2]; });
/* the previous display, kept so the two can be compared */
function drawClassic(t){
  { const em=$('txEmpty'); if(em) em.hidden=!!(S.audio||(S.notes&&S.notes.length)); }
  const cv=$('txCanvas'); if(!cv) return; const dpr=Math.min(3,Math.max(1,window.devicePixelRatio||1)), H=cv.clientHeight; let W=cv.clientWidth; if(!W||!H) return;
  if(cv.width!==Math.round(W*dpr)||cv.height!==Math.round(H*dpr)){ cv.width=Math.round(W*dpr); cv.height=Math.round(H*dpr); }
  const g=cv.getContext('2d'); g.setTransform(dpr,0,0,dpr,0,0); g.imageSmoothingEnabled=true; g.imageSmoothingQuality='high';
  const snap=v=>Math.round(v*dpr)/dpr;
  const bgG=g.createLinearGradient(0,0,0,H); bgG.addColorStop(0,'#070b1c'); bgG.addColorStop(.55,'#0d1433'); bgG.addColorStop(1,'#151d44'); g.fillStyle=bgG; g.fillRect(0,0,W,H);
  { const ph=(t||0)*0.07; [[.22,'91,140,255',.20],[.72,'255,120,60',.13],[.5,'190,90,255',.10]].forEach(([fx,rgb,a],i)=>{ const cx=W*(fx+0.08*Math.sin(ph*6.28+i*2.1)), cy=H*(0.18+0.06*Math.cos(ph*6.28+i)), R=Math.max(W,H)*0.55; const rg=g.createRadialGradient(cx,cy,0,cx,cy,R); rg.addColorStop(0,'rgba('+rgb+','+a+')'); rg.addColorStop(1,'rgba('+rgb+',0)'); g.fillStyle=rg; g.fillRect(0,0,W,H); }); }
  const PAD=0, W0=W;
  const whites=[]; for(let p=S.lo;p<=S.hi;p++) if(!isBlack(p)) whites.push(p);
  const kw=W/whites.length, KH=Math.max(70,Math.min(kw*5.2,H*0.3)), fallH=snap(H-KH), lo=S.lo, hi=S.hi;
  const pos={}; whites.forEach((p,i)=>{ const x0=snap(i*kw), x1=snap((i+1)*kw); pos[p]={x:x0,w:x1-x0}; });
  for(let p=lo;p<=hi;p++) if(isBlack(p)){ const left=pos[p-1]; const bw=kw*0.62; const cx=left?left.x+left.w:0; pos[p]={x:snap(cx-bw/2),w:snap(bw)}; }
  const rr=(x,y,w,h,r)=>{ g.beginPath(); if(g.roundRect) g.roundRect(x,y,w,h,r); else g.rect(x,y,w,h); };
  // octave guide lines (a faint line at every C)
  g.lineWidth=1; for(const p of whites){ g.strokeStyle=p%12===0?'rgba(255,255,255,.10)':'rgba(255,255,255,.035)'; const x=pos[p].x+0.5; g.beginPath(); g.moveTo(x,0); g.lineTo(x,fallH); g.stroke(); }
  const look=S.look, pps=fallH/look, active=new Map();
  // loop band
  if(S.loopA!=null){ const ya=fallH-(S.loopA-t)*pps, yb=S.loopB!=null?fallH-(S.loopB-t)*pps:null; g.fillStyle='rgba(255,212,59,.14)'; if(yb!=null){ g.fillRect(0,Math.min(ya,yb),W,Math.abs(ya-yb)); } g.fillStyle='rgba(255,212,59,.9)'; g.fillRect(0,ya-1,W,2); if(yb!=null) g.fillRect(0,yb-1,W,2); }
  // beat lines when metronome is on
  if(S.met){ const sp=60/S.bpm; let k=Math.ceil((t-S.metOrigin)/sp); for(;;k++){ const bt=S.metOrigin+k*sp; if(bt>t+look) break; const y=snap(fallH-(bt-t)*pps)+0.5; g.strokeStyle=k%S.bpb===0?'rgba(255,255,255,.28)':'rgba(255,255,255,.09)'; g.beginPath(); g.moveTo(0,y); g.lineTo(W,y); g.stroke(); } }
  const flats=!!S.flats;
  // find the notes sounding now first, so their glow sits behind the bars
  for(let i=0;i<S.notes.length;i++){ const n=S.notes[i]; if(n.t>t) break; if(n.t+n.d<t) continue; const p=n.p+S.tr; if(pos[p]) active.set(p,n); }
  for(const [p,n] of active){ const b=pos[p], c=noteFill(n); const gl=g.createRadialGradient(b.x+b.w/2,fallH,0,b.x+b.w/2,fallH,Math.max(60,kw*5)); gl.addColorStop(0,c+'99'); gl.addColorStop(1,c+'00'); g.fillStyle=gl; g.fillRect(b.x-kw*5,fallH-Math.max(60,kw*5),kw*10+b.w,Math.max(60,kw*5)); }
  for(const [p,n] of active){ const b=pos[p], c=noteFill(n); const bm=g.createLinearGradient(0,fallH,0,fallH*0.15); bm.addColorStop(0,c+'55'); bm.addColorStop(1,c+'00'); g.fillStyle=bm; g.fillRect(b.x,fallH*0.15,b.w,fallH*0.85); }
  // the falling notes: glossy, rounded 3D bars
  for(let i=0;i<S.notes.length;i++){ const n=S.notes[i]; if(n.t>t+look) break; const end=n.t+n.d; if(end<t) continue; const p=n.p+S.tr; if(p<lo||p>hi||!pos[p]) continue;
    const y2=fallH-(n.t-t)*pps, y1=fallH-(end-t)*pps, bx=pos[p], h=Math.max(6,y2-y1), on=n.t<=t&&end>=t, c=noteFill(n), black=isBlack(p);
    const w=Math.max(4,bx.w-(black?2:3)), x=bx.x+(bx.w-w)/2, r=Math.min(w/2,10), yy=Math.min(y1,fallH-6);
    const hh=Math.min(h,fallH-yy), cB=on?shade(c,.18):c;
    g.save();
    /* a soft shadow under the bar and a coloured glow round it */
    g.shadowColor='rgba(0,0,0,.55)'; g.shadowBlur=10; g.shadowOffsetY=4; rr(x,yy,w,hh,r); g.fillStyle=shade(cB,-.35); g.fill();
    g.shadowColor=c; g.shadowBlur=on?30:14; g.shadowOffsetY=0; rr(x,yy,w,hh,r); g.fill();
    g.shadowBlur=0;
    /* the body: rounded like a tube, dark at the edges and bright down the middle */
    const body=g.createLinearGradient(x,0,x+w,0); body.addColorStop(0,shade(cB,-.38)); body.addColorStop(.22,cB); body.addColorStop(.45,shade(cB,.32)); body.addColorStop(.62,cB); body.addColorStop(1,shade(cB,-.45));
    rr(x,yy,w,hh,r); g.fillStyle=body; g.fill();
    /* light from above, fading down the bar */
    const top=g.createLinearGradient(0,yy,0,yy+Math.min(hh,40)); top.addColorStop(0,'rgba(255,255,255,.38)'); top.addColorStop(1,'rgba(255,255,255,0)'); rr(x,yy,w,hh,r); g.fillStyle=top; g.fill();
    /* a glassy shine down the left side */
    if(w>6&&hh>8){ const sw=Math.max(2,w*0.22); rr(x+w*0.16,yy+Math.min(4,hh*0.15),sw,Math.max(2,hh-Math.min(8,hh*0.3)),sw/2); const sh=g.createLinearGradient(0,yy,0,yy+hh); sh.addColorStop(0,'rgba(255,255,255,.75)'); sh.addColorStop(.6,'rgba(255,255,255,.28)'); sh.addColorStop(1,'rgba(255,255,255,.05)'); g.fillStyle=sh; g.fill(); }
    /* a crisp rim */
    rr(x+.5,yy+.5,w-1,hh-1,Math.max(0,r-.5)); g.strokeStyle=on?'rgba(255,255,255,.85)':'rgba(255,255,255,.35)'; g.lineWidth=on?1.6:1; g.stroke();
    g.restore();
    if(S.names&&h>15&&w>13){ g.fillStyle='#fff'; g.font=`700 ${Math.min(12,w*0.6)}px Inter,system-ui,sans-serif`; g.textAlign='center'; g.fillText(nm(p,flats),x+w/2,Math.min(y2-4,fallH-4)); } }
  // sparks where a note meets its key
  for(const [p,n] of active){ const b=pos[p], c=noteFill(n); for(let k=0;k<7;k++){ const ph=((t*1.7+k*0.37+p*0.13)%1), a=1-ph, sx=b.x+b.w/2+Math.sin(k*2.3+p+t*3)*b.w*0.9, sy=fallH-ph*Math.max(26,kw*3.2); g.fillStyle=c; g.globalAlpha=a*0.9; g.beginPath(); g.arc(sx,sy,1.1+1.2*a,0,6.3); g.fill(); } g.globalAlpha=1; }
  // keyboard: clean white keys with soft shading, short black keys, pressed keys take the note colour
  const fs=Math.max(8,Math.min(12,kw*0.5));
  for(const p of whites){ const b=pos[p], on=active.has(p); const x=b.x+0.5, w=b.w-1;
    const kg=g.createLinearGradient(0,fallH,0,fallH+KH); if(on){ const c=noteFill(active.get(p)); kg.addColorStop(0,shade(c,.25)); kg.addColorStop(.6,c); kg.addColorStop(1,shade(c,-.25)); } else { kg.addColorStop(0,'#dfe4ee'); kg.addColorStop(0.08,'#ffffff'); kg.addColorStop(0.8,'#f4f6fa'); kg.addColorStop(1,'#c9cfdb'); }
    const dy=on?2:0; g.beginPath(); if(g.roundRect) g.roundRect(x,fallH+4+dy,w,KH-4-dy,[0,0,5,5]); else g.rect(x,fallH+4+dy,w,KH-4-dy); g.fillStyle=kg; g.fill(); g.strokeStyle=on?'rgba(0,0,0,.3)':'#aab1c0'; g.lineWidth=1; g.stroke();
    if(on){ g.save(); g.globalCompositeOperation='lighter'; const ig=g.createRadialGradient(b.x+b.w/2,fallH+KH*0.35,0,b.x+b.w/2,fallH+KH*0.35,b.w); ig.addColorStop(0,'rgba(255,255,255,.35)'); ig.addColorStop(1,'rgba(255,255,255,0)'); g.fillStyle=ig; g.fillRect(x,fallH+4,w,KH-4); g.restore(); }
    else { g.fillStyle='rgba(0,0,0,.06)'; g.fillRect(x+w-2,fallH+4,2,KH-6); }
    g.textAlign='center'; if(on){ g.fillStyle='#fff'; g.font=`700 ${fs}px Inter,Arial,sans-serif`; g.fillText(nm(p,flats),b.x+b.w/2,fallH+KH-7); }
    if(p%12===0){ g.fillStyle=on?'#fff':'#8a93a6'; g.font=`600 ${Math.max(8,fs-2)}px Inter,Arial,sans-serif`; g.textAlign='center'; g.fillText('C'+oct(p),b.x+b.w/2,fallH+KH-(on?fs+10:7)); } }
  for(let p=lo;p<=hi;p++){ if(!isBlack(p)) continue; const b=pos[p], on=active.has(p), bh=KH*0.62;
    g.save(); g.shadowColor='rgba(0,0,0,.55)'; g.shadowBlur=6; g.shadowOffsetX=1.5; g.shadowOffsetY=3;
    const kg=g.createLinearGradient(0,fallH,0,fallH+bh); if(on){ const c=noteFill(active.get(p)); kg.addColorStop(0,shade(c,.2)); kg.addColorStop(1,shade(c,-.3)); } else { kg.addColorStop(0,'#3a4054'); kg.addColorStop(.75,'#141824'); kg.addColorStop(1,'#05070c'); }
    g.beginPath(); if(g.roundRect) g.roundRect(b.x,fallH+4,b.w,bh,[0,0,4,4]); else g.rect(b.x,fallH+4,b.w,bh); g.fillStyle=kg; g.fill(); g.restore(); g.strokeStyle='#05070c'; g.lineWidth=1; g.stroke();
    { const gl=g.createLinearGradient(0,fallH+4,0,fallH+4+bh*0.7); gl.addColorStop(0,on?'rgba(255,255,255,.45)':'rgba(255,255,255,.28)'); gl.addColorStop(1,'rgba(255,255,255,0)'); g.fillStyle=gl; if(g.roundRect){ g.beginPath(); g.roundRect(b.x+2,fallH+5,b.w-4,bh*0.7,[0,0,3,3]); g.fill(); } else g.fillRect(b.x+2,fallH+5,b.w-4,bh*0.7);
      g.fillStyle=on?'rgba(255,255,255,.35)':'rgba(255,255,255,.14)'; g.fillRect(b.x+3,fallH+4+bh-7,b.w-6,3); }
    if(on){ g.fillStyle='#fff'; g.font=`700 ${Math.max(7,fs-2)}px Inter,Arial,sans-serif`; g.textAlign='center'; g.fillText(nm(p,flats),b.x+b.w/2,fallH+bh-5); } }
  // the line where notes land
  { const lg=g.createLinearGradient(0,fallH-6,0,fallH+1); lg.addColorStop(0,'rgba(255,255,255,0)'); lg.addColorStop(1,'rgba(255,255,255,.75)'); g.fillStyle=lg; g.fillRect(0,fallH-6,W,7);
    const felt=g.createLinearGradient(0,fallH,0,fallH+4); felt.addColorStop(0,'#8b1a2b'); felt.addColorStop(1,'#3a0812'); g.fillStyle=felt; g.fillRect(0,fallH,W,4);
    for(const [p,n] of active){ const b=pos[p], c=noteFill(n); g.save(); g.shadowColor=c; g.shadowBlur=22; g.fillStyle=shade(c,.45); g.fillRect(b.x-2,fallH-2,b.w+4,4); g.restore(); } }
  if(!S.notes.length){ g.fillStyle='rgba(255,255,255,.72)'; g.font='600 15px Inter,system-ui,sans-serif'; g.textAlign='center'; g.fillText('Upload a file or record with the microphone',W0/2,fallH/2); }
  /* three-part layout: the keyboard strip is shown in its own Keyboard panel, and the Display shows only the falling notes */
  /* the falling notes run straight into the keyboard: one picture */
}


function draw(t){
  if(S.view==='classic'){ drawClassic(t); tbUpd(t); return; }
  { const em=$('txEmpty'); if(em) em.hidden=!!(S.audio||(S.notes&&S.notes.length)); }
  const cv=$('txCanvas'); if(!cv) return; const dpr=Math.min(3,Math.max(1,window.devicePixelRatio||1)), H=cv.clientHeight; let W=cv.clientWidth; if(!W||!H) return;
  if(cv.width!==Math.round(W*dpr)||cv.height!==Math.round(H*dpr)){ cv.width=Math.round(W*dpr); cv.height=Math.round(H*dpr); }
  const g=cv.getContext('2d'); g.setTransform(dpr,0,0,dpr,0,0); g.imageSmoothingEnabled=true; g.imageSmoothingQuality='high';
  const snap=v=>Math.round(v*dpr)/dpr;
  const whites=[]; for(let p=S.lo;p<=S.hi;p++) if(!isBlack(p)) whites.push(p);
  const kw=W/whites.length, KH=Math.max(70,Math.min(kw*5.4,H*0.3)), fallH=snap(H-KH), lo=S.lo, hi=S.hi;
  /* a black night sky with faint, slowly drifting stars */
  g.fillStyle='#000'; g.fillRect(0,0,W,H);
  for(const [sx,sy,sr,sa,sv] of STARS){ const y=((sy*fallH+(t||0)*sv*6)%fallH); g.globalAlpha=sa; g.fillStyle='#fff'; g.beginPath(); g.arc(sx*W,y,sr,0,6.3); g.fill(); } g.globalAlpha=1;
  const pos={}; whites.forEach((p,i)=>{ const x0=snap(i*kw), x1=snap((i+1)*kw); pos[p]={x:x0,w:x1-x0}; });
  for(let p=lo;p<=hi;p++) if(isBlack(p)){ const left=pos[p-1]; const bw=kw*0.6; const cx=left?left.x+left.w:0; pos[p]={x:snap(cx-bw/2),w:snap(bw)}; }
  const rr=(x,y,w,h,r)=>{ g.beginPath(); if(g.roundRect) g.roundRect(x,y,w,h,r); else g.rect(x,y,w,h); };
  // a thin line at every C
  g.lineWidth=1; g.strokeStyle='rgba(255,255,255,.17)'; for(const p of whites){ if(p%12) continue; const x=pos[p].x+0.5; g.beginPath(); g.moveTo(x,0); g.lineTo(x,fallH); g.stroke(); }
  const look=S.look, pps=fallH/look, active=new Map();
  // loop band
  if(S.loopA!=null){ const ya=fallH-(S.loopA-t)*pps, yb=S.loopB!=null?fallH-(S.loopB-t)*pps:null; g.fillStyle='rgba(255,212,59,.12)'; if(yb!=null){ g.fillRect(0,Math.min(ya,yb),W,Math.abs(ya-yb)); } g.fillStyle='rgba(255,212,59,.9)'; g.fillRect(0,ya-1,W,2); if(yb!=null) g.fillRect(0,yb-1,W,2); }
  // beat lines when metronome is on
  if(S.met){ const sp=60/S.bpm; let k=Math.ceil((t-S.metOrigin)/sp); for(;;k++){ const bt=S.metOrigin+k*sp; if(bt>t+look) break; const y=snap(fallH-(bt-t)*pps)+0.5; g.strokeStyle=k%S.bpb===0?'rgba(255,255,255,.22)':'rgba(255,255,255,.07)'; g.beginPath(); g.moveTo(0,y); g.lineTo(W,y); g.stroke(); } }
  const flats=!!S.flats;
  for(let i=0;i<S.notes.length;i++){ const n=S.notes[i]; if(n.t>t) break; if(n.t+n.d<t) continue; const p=n.p+S.tr; if(pos[p]) active.set(p,n); }
  // a faint coloured beam rising from each key that sounds
  for(const [p,n] of active){ const b=pos[p], c=noteFill(n); const bm=g.createLinearGradient(0,fallH,0,0); bm.addColorStop(0,c+'40'); bm.addColorStop(.5,c+'12'); bm.addColorStop(1,c+'00'); g.fillStyle=bm; g.fillRect(b.x-b.w*0.6,0,b.w*2.2,fallH); }
  // the falling notes: slim neon bars with a soft glow
  for(let i=0;i<S.notes.length;i++){ const n=S.notes[i]; if(n.t>t+look) break; const end=n.t+n.d; if(end<t) continue; const p=n.p+S.tr; if(p<lo||p>hi||!pos[p]) continue;
    const y2=fallH-(n.t-t)*pps, y1=fallH-(end-t)*pps, bx=pos[p], black=isBlack(p), on=n.t<=t&&end>=t, c=noteFill(n);
    const w=Math.max(3,bx.w*(black?0.92:0.74)), x=bx.x+(bx.w-w)/2, r=Math.min(w/2,7), yy=Math.max(-10,y1), hh=Math.max(5,Math.min(y2,fallH)-yy);
    if(hh<=0) continue;
    g.save(); g.shadowColor=c; g.shadowBlur=on?22:11; rr(x,yy,w,hh,r);
    const body=g.createLinearGradient(x,0,x+w,0); body.addColorStop(0,shade(c,-.12)); body.addColorStop(.5,on?shade(c,.28):shade(c,.1)); body.addColorStop(1,shade(c,-.12)); g.fillStyle=body; g.fill(); g.restore();
    if(on){ rr(x+.5,yy+.5,w-1,hh-1,Math.max(0,r-.5)); g.strokeStyle='rgba(255,255,255,.7)'; g.lineWidth=1; g.stroke(); }
    if(S.names&&hh>15&&w>11){ g.fillStyle='rgba(0,0,0,.72)'; g.font=`800 ${Math.min(11,w*0.62)}px Inter,system-ui,sans-serif`; g.textAlign='center'; g.fillText(nm(p,flats),x+w/2,Math.min(y2,fallH)-4); } }
  // keyboard: white keys, slim dark keys, the key being played lights up in its note colour
  const ky=fallH+2;
  g.fillStyle='#0b0b0d'; g.fillRect(0,fallH,W,KH);
  const fs=Math.max(8,Math.min(13,kw*0.52));
  for(const p of whites){ const b=pos[p], on=active.has(p); const x=b.x+0.5, w=Math.max(1,b.w-1);
    const kg=g.createLinearGradient(0,ky,0,H); if(on){ const c=noteFill(active.get(p)); kg.addColorStop(0,shade(c,.15)); kg.addColorStop(1,shade(c,.32)); } else { kg.addColorStop(0,'#e4e5ea'); kg.addColorStop(.06,'#f7f7f9'); kg.addColorStop(1,'#ececef'); }
    g.beginPath(); if(g.roundRect) g.roundRect(x,ky,w,H-ky,[0,0,4,4]); else g.rect(x,ky,w,H-ky); g.fillStyle=kg; g.fill();
    if(p%12===0&&kw>=9){ g.fillStyle=on?'rgba(255,255,255,.95)':'#5d626e'; g.font=`800 ${Math.max(7,fs-1)}px Inter,Arial,sans-serif`; g.textAlign='left'; g.fillText('C'+oct(p),b.x+Math.max(2,kw*0.14),H-Math.max(6,KH*0.07)); }
    else if(on&&S.names){ g.fillStyle='#fff'; g.font=`800 ${fs}px Inter,Arial,sans-serif`; g.textAlign='center'; g.fillText(nm(p,flats),b.x+b.w/2,H-8); } }
  for(let p=lo;p<=hi;p++){ if(!isBlack(p)) continue; const b=pos[p], on=active.has(p), bh=KH*0.6;
    const kg=g.createLinearGradient(0,ky,0,ky+bh); if(on){ const c=noteFill(active.get(p)); kg.addColorStop(0,shade(c,.05)); kg.addColorStop(1,shade(c,-.2)); } else { kg.addColorStop(0,'#2a2b30'); kg.addColorStop(.85,'#17181c'); kg.addColorStop(1,'#0c0c0f'); }
    g.save(); g.shadowColor='rgba(0,0,0,.45)'; g.shadowBlur=4; g.shadowOffsetY=2; g.beginPath(); if(g.roundRect) g.roundRect(b.x,ky-1,b.w,bh,[0,0,3,3]); else g.rect(b.x,ky-1,b.w,bh); g.fillStyle=kg; g.fill(); g.restore();
    if(!on){ g.fillStyle='rgba(255,255,255,.07)'; g.fillRect(b.x+b.w*0.18,ky,Math.max(1,b.w*0.16),bh*0.85); } }
  // the bright line where notes land, with a glowing cap and sparks on each key that sounds
  { const hz=g.createLinearGradient(0,fallH-22,0,fallH); hz.addColorStop(0,'rgba(255,255,255,0)'); hz.addColorStop(1,'rgba(220,235,255,.22)'); g.fillStyle=hz; g.fillRect(0,fallH-22,W,22);
    g.save(); g.shadowColor='rgba(225,240,255,.95)'; g.shadowBlur=12; g.fillStyle='#f4f8ff'; g.fillRect(0,fallH-1,W,2.2); g.restore(); }
  for(const [p,n] of active){ const b=pos[p], c=noteFill(n), cx=b.x+b.w/2;
    g.save(); g.shadowColor=c; g.shadowBlur=26; g.fillStyle=shade(c,.35); rr(b.x+b.w*0.08,fallH-Math.max(8,kw*0.8),b.w*0.84,Math.max(8,kw*0.8)+2,Math.min(6,b.w/2)); g.fill(); g.restore();
    const fl=g.createRadialGradient(cx,fallH-2,0,cx,fallH-2,Math.max(10,kw*1.3)); fl.addColorStop(0,'rgba(255,255,255,.95)'); fl.addColorStop(.35,c+'aa'); fl.addColorStop(1,c+'00'); g.fillStyle=fl; g.fillRect(cx-kw*1.5-10,fallH-kw*1.5-12,kw*3+20,kw*1.5+16);
    for(let k=0;k<6;k++){ const ph=((t*1.9+k*0.41+p*0.13)%1), a=1-ph, sx=cx+Math.sin(k*2.3+p+t*3)*b.w*0.7, sy=fallH-3-ph*Math.max(18,kw*2.4); g.fillStyle='#fff'; g.globalAlpha=a*0.85; g.beginPath(); g.arc(sx,sy,0.7+0.9*a,0,6.3); g.fill(); } g.globalAlpha=1; }
  if(!S.notes.length){ g.fillStyle='rgba(255,255,255,.6)'; g.font='600 15px Inter,system-ui,sans-serif'; g.textAlign='center'; g.fillText('Upload a file or record with the microphone',W/2,fallH/2); }
  tbUpd(t);
}

/* ---------- MIDI export (format 0) ---------- */
function vlq(n){ const b=[n&0x7f]; while((n>>=7)>0) b.unshift((n&0x7f)|0x80); return b; }
function midiBytes(){
  const PPQ=480, TPS=PPQ*2, ev=[]; S.notes.forEach(n=>{ const p=Math.max(0,Math.min(127,n.p+S.tr)), v=Math.max(24,Math.min(127,Math.round(30+velOf(n.a)*97))); ev.push({t:Math.round(n.t*TPS),o:1,p,v}); ev.push({t:Math.round((n.t+n.d)*TPS),o:0,p,v:0}); });
  ev.sort((a,b)=>a.t-b.t||a.o-b.o); const tr=[0,0xFF,0x51,3,0x07,0xA1,0x20, 0,0xFF,0x58,4,4,2,24,8, 0,0xC0,0, 0,0xB0,7,110, 0,0xB0,91,76, 0,0xB0,93,24];   // acoustic piano, with reverb (CC91) and a touch of chorus (CC93) for players that honour them let last=0;
  for(const e of ev){ tr.push(...vlq(e.t-last),e.o?0x90:0x80,e.p,e.v); last=e.t; } tr.push(0,0xFF,0x2F,0);
  const hdr=[0x4d,0x54,0x68,0x64,0,0,0,6,0,0,0,1,PPQ>>8,PPQ&255], len=tr.length, th=[0x4d,0x54,0x72,0x6b,(len>>>24)&255,(len>>>16)&255,(len>>>8)&255,len&255];
  return new Uint8Array([...hdr,...th,...tr]);
}
function downloadMidi(){
  if(!S.notes.length) return; const blob=new Blob([midiBytes()],{type:'audio/midi'}), a=document.createElement('a'); a.href=URL.createObjectURL(blob);
  a.download=(S.title||'transcription').replace(/[^\w\- ]+/g,'').trim().replace(/\s+/g,'-').slice(0,50)+'.mid'; document.body.appendChild(a); a.click(); setTimeout(()=>{ URL.revokeObjectURL(a.href); a.remove(); },500);
  say('Saved as a MIDI file'+(S.tr?' (transposed '+(S.tr>0?'+':'')+S.tr+')':'')+'. Open it in MuseScore, a notation app or your DAW.');
}

/* ---------- wiring ---------- */
function updLegend(){ const l=$('txLegend'); if(!l) return; l.innerHTML=S.hands==='note'?'':'<i style="background:'+handCol(0)+'"></i> Left hand <i style="background:'+handCol(1)+'"></i> Right hand'; }
function init(){
  if(!$('txCanvas')||X) return; X=1;
  $('txFileBtn').onclick=()=>$('txFile').click();
  { const card=$('txCard'); if(card){ card.addEventListener('dragover',e=>e.preventDefault()); card.addEventListener('drop',e=>{ e.preventDefault(); const f=e.dataTransfer&&e.dataTransfer.files&&e.dataTransfer.files[0]; if(f&&!S.busy) transcribeBlob(f,f.name.replace(/\.[^.]+$/,'')); }); } }
  $('txFile').onchange=e=>{ const f=e.target.files&&e.target.files[0]; if(f) transcribeBlob(f,f.name.replace(/\.[^.]+$/,'')); e.target.value=''; };
  $('txRec').onclick=toggleRec;
  $('txPlay').onclick=()=>S.playing?pausePlay():startPlay();
  $('txBack').onclick=()=>seek(S.loopA!=null?S.loopA:cur()-5);
  $('txSeek').oninput=e=>seek(+e.target.value/100);
  const setRate=p=>{ p=Math.max(25,Math.min(150,Math.round(p/5)*5)); S.rate=p/100; $('txSpeed').textContent=p+'%'; if(S.audio) S.audio.playbackRate=S.rate; resetSched(); };
  S.setRate=setRate; $('txSpDn').onclick=()=>setRate(S.rate*100-5); $('txSpUp').onclick=()=>setRate(S.rate*100+5); setRate(100);
  try{ const raw=localStorage.getItem('tx-kbd5'), k=+raw; if(raw!==null&&(KB[k]||k===0)){ S.kbd=k; } }catch(_){}
  $('txKbd').value=String(S.kbd); syncKb();
  fitRange();
  { const menu=$('txMenu'), mb=$('txMenuBtn'); const tog=o=>{ menu.classList.toggle('on',o); menu.setAttribute('aria-hidden',o?'false':'true'); mb.setAttribute('aria-expanded',o?'true':'false'); };
    mb.onclick=()=>tog(!menu.classList.contains('on')); $('txMenuX').onclick=()=>tog(false);
    $('txQFile').onclick=()=>$('txFileBtn').click(); $('txQRec').onclick=()=>$('txRec').click();
    ['txFileBtn','txRec'].forEach(id=>$(id).addEventListener('click',()=>{ if(matchMedia('(max-width:900px)').matches) setTimeout(()=>tog(false),150); }));
    window.TXMENU={close:()=>{ if(menu.classList.contains('on')){ tog(false); return true; } return false; },open:()=>tog(true)}; }
  $('txKbd').onchange=e=>{ S.kbd=+e.target.value||0; try{ localStorage.setItem('tx-kbd5',e.target.value); }catch(_){} syncKb(); fitRange(); draw(cur()); };
  document.querySelectorAll('#txKbSeg button').forEach(b=>b.onclick=()=>{ $('txKbd').value=b.dataset.k; $('txKbd').dispatchEvent(new Event('change')); });
  $('txHands').onchange=e=>{ S.hands=e.target.value; try{ localStorage.setItem('tx-hands',S.hands); }catch(_){} assignHands(); draw(cur()); updLegend(); };
  try{ const hv=localStorage.getItem('tx-hands'); if(['auto','c4','note'].includes(hv)){ S.hands=hv; $('txHands').value=hv; } }catch(_){}
  updLegend();
  $('txLook').onchange=e=>{ S.look=+e.target.value; draw(cur()); };
  const setTr=n=>{ n=Math.max(-12,Math.min(12,n)); S.tr=n; $('txTr').textContent=(n>0?'+':'')+n; resetSched(); draw(cur()); };
  $('txTrDn').onclick=()=>setTr((S.tr||0)-(window.TRSTEP?TRSTEP.get():1)); $('txTrUp').onclick=()=>setTr((S.tr||0)+(window.TRSTEP?TRSTEP.get():1)); setTr(0);
  if(window.TRSTEP){ const lab=()=>{ const n=TRSTEP.name().toLowerCase(); $('txTrDn').setAttribute('aria-label','Down a '+n); $('txTrUp').setAttribute('aria-label','Up a '+n); $('txTrDn').title='Down a '+n; $('txTrUp').title='Up a '+n; }; $('txTrUp').after(TRSTEP.gear(lab)); lab(); }
  $('txMix').oninput=e=>{ S.mixNote=+e.target.value/100; applyMix(); };
  $('txNames').onchange=e=>{ S.names=e.target.checked; draw(cur()); };
  try{ S.nudge=+localStorage.getItem('tx-nudge')||0; $('txNudge').value=S.nudge; }catch(_){}
  $('txNudge').onchange=e=>{ S.nudge=Math.max(-250,Math.min(250,+e.target.value||0)); e.target.value=S.nudge; try{ localStorage.setItem('tx-nudge',S.nudge); }catch(_){} resetSched(); };
  $('txA4').onchange=e=>{ S.a4=+e.target.value; };
  $('txSetA').onclick=()=>{ S.loopA=cur(); if(S.loopB!=null&&S.loopB<=S.loopA) S.loopB=null; say('Loop start set at '+fmt(S.loopA)+'. Now set the end.'); draw(cur()); };
  $('txSetB').onclick=()=>{ if(S.loopA==null){ say('Set the loop start first.',true); return; } if(cur()<=S.loopA){ say('Move forward, then set the loop end.',true); return; } S.loopB=cur(); say('Looping '+fmt(S.loopA)+' to '+fmt(S.loopB)+'.'); draw(cur()); };
  $('txClearLoop').onclick=()=>{ S.loopA=S.loopB=null; say('Loop cleared.'); draw(cur()); };
  $('txMet').onchange=e=>{ S.met=e.target.checked; resetSched(); draw(cur()); };
  $('txBpm').onchange=e=>{ S.bpm=Math.max(30,Math.min(240,+e.target.value||100)); e.target.value=S.bpm; resetSched(); };
  $('txBpb').onchange=e=>{ S.bpb=+e.target.value; resetSched(); };
  $('txBeat1').onclick=()=>{ S.metOrigin=cur(); resetSched(); say('Beat 1 is now at '+fmt(cur())+'.'); draw(cur()); };
  $('txMidi').onclick=downloadMidi; $('txWav').onclick=saveWav; $('txAsk').onclick=askClass;
  S.merge=true;
  $('txSens').onchange=applySens; $('txSens').oninput=()=>{ $('txSensV').textContent=String(Math.round(sensVal()*100)); };
  $('txCanvas').addEventListener('click',()=>{ if(S.audio) S.playing?pausePlay():startPlay(); });
  /* the space bar plays and pauses the Transcription Studio while you are in it, and nothing else */
  window.addEventListener('keydown',e=>{ if(e.code!=='Space'&&e.key!==' ') return; if(e.ctrlKey||e.metaKey||e.altKey) return;
    const h=document.getElementById('suiteHub'); if(h&&h.classList.contains('on')) return; if(document.body.dataset.dest!=='plus') return;
    const t=e.target, tg=t&&t.tagName; if(/INPUT|SELECT|TEXTAREA/.test(tg)||(t&&t.isContentEditable)||document.querySelector('dialog[open]')) return;
    e.preventDefault(); e.stopImmediatePropagation(); if(tg==='BUTTON'&&t.blur) t.blur(); if(S.audio) S.playing?pausePlay():startPlay(); },true);
  { const setView=v=>{ S.view=v==='classic'?'classic':'new'; try{ localStorage.setItem('tx-view',S.view); }catch(_){} const st=document.querySelector('#txCard .txstage'); if(st){ st.classList.toggle('classic',S.view==='classic'); if(S.view==='classic'&&st.classList.contains('fs')) fullView(false); } document.querySelectorAll('#txViewSeg button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.v===S.view))); updLegend(); draw(cur()); };
    document.querySelectorAll('#txViewSeg button').forEach(b=>b.onclick=()=>setView(b.dataset.v)); let v='new'; try{ v=localStorage.getItem('tx-view')||'new'; }catch(_){} S.view=v; tbInit(); setView(v); }
  new ResizeObserver(()=>draw(cur())).observe($('txCanvas')); renderLib();
  draw(0);
}
async function restoreLast(){ if(S.audio) return; let id=null; try{ id=localStorage.getItem('tx-last'); }catch(_){} if(!id) return; try{ const it=await tx('readonly',st=>st.get(id)); if(it){ showResult({pro:it.pro,blob:it.blob,notes:it.notes,dur:it.dur,title:it.title}); say('Welcome back. I opened "'+it.title+'", where you left off.'); } }catch(_){} }
window.TX={init,restoreLast,S,stop:()=>{ try{ stopPlay(); }catch(_){} },clear:()=>clearCurrent(),_test:{extract,cleanup,transcribeBlob,midiBytes,detectKey,draw,assignHands}};
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();
})();
