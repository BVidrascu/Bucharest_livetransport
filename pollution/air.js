// Bucharest Live: air quality layer (pollution/ page).
// Loaded after the main script by index.html and pollution/index.html, which hand over
// window.AIR_HOOK = {map, isDark, select, closeSheets, esc, key, defaultOn} (key: where the on/off choice is remembered; defaultOn: false on the main page)
// and calls window.airLayers() at the end of addLayers() (so the layer is rebuilt whenever the theme swaps the base map).
//
// Measured data only, from two networks:
//  - Sensor.Community citizen sensors: PM2.5 / PM10, last 5 minutes, fetched straight from the browser every 5 minutes.
//    https://data.sensor.community/airrohr/v1/filter/area=lat,lon,km   (ODbL)
//  - uRADMonitor units (about 200 active in Bucharest and Ilfov): PM (most corrected daily against the official stations by
//    uRADMonitor), and NO2 / O3 where a unit has gas sensors. Their values arrive in µg/m³ already.
//    Many gas sensors sit at one fixed value (on 7 Dec 2026, 99 of 120 ozone sensors read exactly 39.93 = 20 ppb), so gas
//    readings that five or more units share exactly, and zeros, are left out as "not measuring". Read from the Cloudflare Worker's /air address (the Worker holds the uRADMonitor key and refreshes every
//    20 minutes); if the Worker isn't set up yet, the page simply runs on Sensor.Community alone.   (CC BY 4.0)
// The ground is coloured only around measuring points; where nothing is measured the map stays as it is.
// Colour bands: the European Environment Agency's European Air Quality Index, revised bands (WHO 2021 guidelines).
(function(){
'use strict';
const H=window.AIR_HOOK;if(!H)return;
const map=H.map,esc=H.esc||(s=>String(s??''));
const $=id=>document.getElementById(id);
const SITE=window.SITE_CONFIG||{};
const AIR_URL=SITE.air||(SITE.feed?SITE.feed.replace(/\/?$/,'/')+'air':null);   // the Worker's /air address

// ---------------- bands and colours ----------------
const NAMES=['Good','Fair','Moderate','Poor','Very poor','Extremely poor'];
const COLS=['#50F0E6','#50CCAA','#F0E641','#FF5050','#960032','#7D2181'];   // EEA index colours
const INK=['#0c2a28','#0c2a22','#2e2a05','#fff','#fff','#fff'];               // readable text on each colour
// upper limits of Good, Fair, Moderate, Poor, Very poor (µg/m³, hourly); above the last is Extremely poor.
// sig: the largest reach (km) a measuring point's colour may have; an isolated point gets this. Where points are dense, each
// point's reach shrinks to about half the distance to its second-nearest neighbour (never below SIG_MIN), so neighbouring
// readings stay visible side by side instead of blending into one wash. Particles and ozone are fairly even over a few km;
// NO2 changes street by street, so its points get smaller areas.
const P={
 pm25:{name:'PM2.5',b:[5,15,50,90,140],top:200,sig:1.7},
 pm10:{name:'PM10',b:[15,45,120,195,270],top:360,sig:1.7},
 no2:{name:'NO₂',b:[10,25,60,100,150],top:220,sig:1.0},
 o3:{name:'O₃',b:[60,100,120,160,180],top:240,sig:2.0}};
const KEYS=Object.keys(P);
// Continuous level 0…6: the integer part is the band, the fraction the position inside it. The EEA bands use whole numbers
// (PM2.5 0–5 is Good, 6–15 Fair), so each limit sits half a unit up.
function level(k,c){if(c==null||!isFinite(c))return null;const b=P[k].b,e=[0,...b.map(x=>x+.5),P[k].top];c=Math.max(0,c);
 for(let i=0;i<6;i++)if(c<e[i+1])return i+(c-e[i])/(e[i+1]-e[i]);return 5.999}
const band=L=>L==null?null:Math.min(5,Math.floor(L));
const RGB=COLS.map(h=>[1,3,5].map(i=>parseInt(h.substr(i,2),16)));
function colAt(L){const x=Math.max(0,Math.min(5,L-.5)),i=Math.min(4,Math.floor(x)),f=x-i;return RGB[i].map((v,j)=>v+(RGB[i+1][j]-v)*f)}   // smooth between band centres
const fmt=v=>v==null?'–':v<10?v.toFixed(1):String(Math.round(v));
const rangeTxt=(k,i)=>{const b=P[k].b;return i===0?'0–'+b[0]:i===5?'>'+b[4]:(b[i-1]+1)+'–'+b[i]};
// the index of a point: its worst pollutant
function worst(s){let best=null;for(const k of KEYS){const L=level(k,s[k]);if(L!=null&&(!best||L>best.L))best={L,k}}return best}
const siteLevel=s=>{if(view==='index'){const w=worst(s);return w?w.L:null}return level(view,s[view])};

// ---------------- area ----------------
const CEN=[26.1025,44.437];                        // city centre (same as the main map's "whole city" view)
const BOX=[25.92,44.30,26.32,44.58];               // area the ground colour can cover: Bucharest and the ring road
const KMX=111.32*Math.cos(44.44*Math.PI/180),KMY=110.57;

// ---------------- state ----------------
const KEY=H.key||'air';let on=H.defaultOn!==false;try{const x=localStorage.getItem(KEY);if(x)on=x==='on'}catch(e){}
// Measuring points (badges and dots) are hidden by default, to keep the map uncluttered; the ground colour always shows.
let showPts=false;try{showPts=localStorage.getItem('airPts')==='on'}catch(e){}
let view='index';try{const v=localStorage.getItem('airView');if(v==='index'||P[v])view=v}catch(e){}
let SC=[],UR=[],S=[];                 // Sensor.Community sites, uRADMonitor units, both merged and cleaned
let scAt=0,urAt=0,scErr=false,urErr=false,urOff=!AIR_URL;
let fieldUrl=null,drawKey='',open=false,cardSite=null;
const views=()=>['index',...KEYS.filter(k=>S.some(s=>s[k]!=null))];   // only measures someone actually reports

// ---------------- data ----------------
async function getSensors(){
 try{const r=await fetch('https://data.sensor.community/airrohr/v1/filter/area='+CEN[1]+','+CEN[0]+',24');if(!r.ok)throw 0;const j=await r.json();
  const by={};
  for(const x of j){const L=x.location||{};if(L.indoor)continue;const lo=+L.longitude,la=+L.latitude;if(!(lo>BOX[0]&&lo<BOX[2]&&la>BOX[1]&&la<BOX[3]))continue;
   const s=by[L.id]||(by[L.id]={id:L.id,lo,la,P2:[],P1:[],hum:[],temp:[],ts:0,types:new Set()});
   const ty=x.sensor&&x.sensor.sensor_type?x.sensor.sensor_type.name:'';const t=Date.parse((x.timestamp||'').replace(' ','T')+'Z')||0;
   for(const v of x.sensordatavalues||[]){const n=+v.value;if(!isFinite(n))continue;
    if(v.value_type==='P2'||v.value_type==='P1'){s[v.value_type].push(n);s.types.add(ty);if(t>s.ts)s.ts=t}
    else if(v.value_type==='humidity'&&n>0&&n<=100)s.hum.push(n);else if(v.value_type==='temperature'&&n>-40&&n<60)s.temp.push(n)}}
  const avg=a=>a.length?a.reduce((p,q)=>p+q,0)/a.length:null;
  // Low-cost optical sensors count water droplets as particles: in fog or mist (relative humidity of 85 % or more) they read high.
  SC=Object.values(by).map(s=>{const hum=avg(s.hum);return {id:'sc'+s.id,num:s.id,src:'sc',lo:s.lo,la:s.la,ts:s.ts,types:[...s.types].join(', '),
   pm25:avg(s.P2),pm10:avg(s.P1),hum,temp:avg(s.temp),wet:hum!=null&&hum>=85}}).filter(s=>s.pm25!=null||s.pm10!=null);
  scAt=Date.now();scErr=false}
 catch(e){scErr=true}
 combine()}
async function getUrad(){
 if(!AIR_URL)return;
 try{const r=await fetch(AIR_URL);if(r.status===503){urOff=true;return}if(!r.ok)throw 0;const j=await r.json();urOff=false;
  const pick=(u,k)=>{const a=u.avg||{},l=u.last||{};for(const key of [k,...(k==='pm25'?['pm2_5','pm2.5']:[])]){if(a[key]!=null)return a[key];if(l[key]!=null)return l[key]}return null};
  UR=(j.units||[]).map(u=>{
   const s={id:'u'+u.id,num:u.id,src:'urad',lo:+u.lo,la:+u.la,ts:u.ts?u.ts*1000:0,types:'uRADMonitor'+(u.type!=null?' (type '+u.type+')':''),
    pm25:pick(u,'pm25'),pm10:pick(u,'pm10'),no2:pick(u,'no2'),o3:pick(u,'o3'),hum:pick(u,'humidity'),temp:pick(u,'temperature'),
    corrected:!!(u.corrected&&(Array.isArray(u.corrected)?u.corrected.length:true)),wet:false};
   return s}).filter(s=>s.lo>BOX[0]&&s.lo<BOX[2]&&s.la>BOX[1]&&s.la<BOX[3]&&KEYS.some(k=>s[k]!=null));
  // A value that five or more gas sensors report exactly is a sensor sitting at a fixed reading, not a measurement.
  for(const k of ['no2','o3']){const c={};UR.forEach(s=>{if(s[k]!=null){const r=s[k].toFixed(2);c[r]=(c[r]||0)+1}});
   UR.forEach(s=>{if(s[k]!=null&&c[s[k].toFixed(2)]>=5){s[k]=null;s.stuck=true}})}
  urAt=(j.t||0)*1000||Date.now();urErr=false}
 catch(e){urErr=true}
 combine()}
// Merge both networks, then drop readings far above what the rest of the city sees (a stuck or broken sensor).
function combine(){
 const all=[...SC,...UR].map(s=>({...s}));
 // an exact zero outdoors is a sensor not measuring, not clean air
 all.forEach(s=>{for(const k of KEYS)if(s[k]===0)s[k]=null});
 for(const k of KEYS){const v=all.map(s=>s[k]).filter(x=>x!=null).sort((a,b)=>a-b),m=v.length?v[v.length>>1]:0;
  all.forEach(s=>{if(s[k]!=null&&(s[k]<0||s[k]>=999||(v.length>=4&&s[k]>Math.max(4*m,m+60))))s[k]=null});
  // Cheap gas sensors also spike: drop a gas reading more than 5 median absolute deviations above the median (particles keep
  // their looser rule above, since a local smoke plume is real and worth seeing).
  if((k==='no2'||k==='o3')&&v.length>=6){const mad=[...v.map(x=>Math.abs(x-m))].sort((a,b)=>a-b)[v.length>>1]||1;
   all.forEach(s=>{if(s[k]!=null&&s[k]>m+5*mad)s[k]=null})}}
 S=all.filter(s=>KEYS.some(k=>s[k]!=null));
 if(view!=='index'&&!views().includes(view)&&(scAt||urAt))view='index';
 renderSeg();refresh()}
// The city-wide figure for one pollutant: the median of all points measuring it (only fog-free ones when at least three are).
function cityVal(k){const dry=S.filter(s=>s[k]!=null&&!s.wet),use=dry.length>=3?dry:S.filter(s=>s[k]!=null);if(!use.length)return {v:null,n:0};
 const v=use.map(s=>s[k]).sort((a,b)=>a-b);return {v:v.length%2?v[v.length>>1]:(v[v.length/2-1]+v[v.length/2])/2,n:use.length}}
function cityLevel(){if(view!=='index'){const c=cityVal(view);return {L:level(view,c.v),v:c.v,n:c.n,k:view}}
 let best=null;for(const k of KEYS){const c=cityVal(k),L=level(k,c.v);if(L!=null&&(!best||L>best.L))best={L,v:c.v,n:c.n,k}}return best||{L:null,n:0}}

// ---------------- ground colour: only around measuring points ----------------
// Sensors within 150 m of each other count as one place: its position is their mean and its level their median, so a single
// odd sensor among several neighbours (e.g. 132 next to 64 and 28) doesn't set the colour.
const MERGE=.15;
function places(){
 const pts=S.map(s=>({s,x:(s.lo-BOX[0])*KMX,y:(s.la-BOX[1])*KMY,L:siteLevel(s),q:s.wet?.33:1})).filter(p=>p.L!=null&&p.L>=0),out=[],used=new Set();
 for(const p of pts){if(used.has(p))continue;const m=pts.filter(q=>!used.has(q)&&Math.hypot(q.x-p.x,q.y-p.y)<MERGE);m.forEach(q=>used.add(q));
  const Ls=m.map(q=>q.L).sort((a,b)=>a-b),med=Ls.length%2?Ls[Ls.length>>1]:(Ls[Ls.length/2-1]+Ls[Ls.length/2])/2;
  out.push({x:m.reduce((t,q)=>t+q.x,0)/m.length,y:m.reduce((t,q)=>t+q.y,0)/m.length,L:med,q:Math.max(...m.map(q=>q.q)),members:m})}
 return out}
// Each pixel takes a weighted average of the nearby places' levels (nearer counts more, fog readings a third as much). Its
// opacity builds up from all nearby places together, so the space between close neighbours fills in, while the colour still
// fades out where measurements end. Each place's reach ("sig") is about half the distance to its second-nearest neighbouring
// place, between SIG_MIN and the pollutant's cap (see P above): small where sensors are dense, larger for isolated ones.
const GW=400,GH=360,SIG_MIN=.45;
function drawField(){
 if(!map.getSource('air-field'))return;
 const key=[view,scAt,urAt,S.length,on].join('|');if(key===drawKey)return;drawKey=key;
 const c=document.createElement('canvas');c.width=GW;c.height=GH;const g=c.getContext('2d'),img=g.createImageData(GW,GH),d=img.data;
 const pts=on?places():[];
 if(pts.length){
  const cap=view==='index'?P.pm25.sig:P[view].sig;
  for(const p of pts){const ds=pts.filter(q=>q!==p).map(q=>Math.hypot(q.x-p.x,q.y-p.y)).sort((a,b)=>a-b);
   const sg=Math.max(SIG_MIN,Math.min(cap,.5*(ds[1]??ds[0]??Infinity)));p.k2=1/(2*sg*sg);p.r2=(3*sg)**2}
  const my=la=>Math.log(Math.tan(Math.PI/4+la*Math.PI/360)),yT=my(BOX[3]),yB=my(BOX[1]);   // rows evenly spaced in Web Mercator, like the image on the map
  for(let y=0;y<GH;y++){const la=(2*Math.atan(Math.exp(yT+(yB-yT)*(y+.5)/GH))-Math.PI/2)*180/Math.PI,py=(la-BOX[1])*KMY;
   for(let x=0;x<GW;x++){const px=(BOX[2]-BOX[0])*KMX*(x+.5)/GW;let sw=0,sl=0,cov=0;
    for(const p of pts){const dx=px-p.x,dy=py-p.y,dd=dx*dx+dy*dy;if(dd>p.r2)continue;const w=Math.exp(-dd*p.k2);cov+=w;sw+=w*p.q;sl+=w*p.q*p.L}
    if(cov<.08)continue;const a=Math.min(1,(cov-.08)/.6),i=(y*GW+x)*4,[r,gg,b]=colAt(sl/sw);
    d[i]=r;d[i+1]=gg;d[i+2]=b;d[i+3]=Math.round(255*a*a*(3-2*a))}}}
 g.putImageData(img,0,0);
 c.toBlob(b=>{if(!b)return;const u=URL.createObjectURL(b),src=map.getSource('air-field');if(!src){URL.revokeObjectURL(u);return}
  const old=fieldUrl;fieldUrl=u;src.updateImage({url:u,coordinates:fieldCoords});if(old)setTimeout(()=>URL.revokeObjectURL(old),2000)},'image/png')}
const fieldCoords=[[BOX[0],BOX[3]],[BOX[2],BOX[3]],[BOX[2],BOX[1]],[BOX[0],BOX[1]]];
const EMPTY='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

// ---------------- badges ----------------
// Sensor.Community: rounded badges. uRADMonitor: square-cornered badges, so the two networks can be told apart.
function badgeImg(i,dark,r){const s=2,w=30,h=22,c=document.createElement('canvas');c.width=w*s;c.height=h*s;const g=c.getContext('2d');g.scale(s,s);
 g.beginPath();g.roundRect(1.5,1.5,w-3,h-3,r);g.fillStyle=COLS[i];g.fill();g.lineWidth=2;g.strokeStyle=dark?'#0c1115':'#ffffff';g.stroke();
 const R=Math.max(r,3);return {img:g.getImageData(0,0,w*s,h*s),opt:{pixelRatio:s,stretchX:[[(R+1)*s,(w-R-1)*s]],stretchY:[[(R+1)*s,(h-R-1)*s]],content:[6*s,3*s,(w-6)*s,(h-3)*s]}}}
// The number on a badge: the pollutant shown; on the Index view, the one that sets that point's index.
function badgeVal(s){if(view!=='index')return s[view];const w=worst(s);return w?s[w.k]:null}
// Where several sensors share a place, the badge goes to the one closest to the place's median (the others stay as dots, still
// tappable); elsewhere the worst readings get badges first.
function sensorGeo(){const src=map.getSource('air-pts');if(!src)return;
 const med=new Map();if(on)for(const p of places())for(const m of p.members)med.set(m.s.id,p.L);
 src.setData({type:'FeatureCollection',features:on?S.map(s=>{const L=siteLevel(s);if(L==null||L<0)return null;const v=badgeVal(s);const dev=Math.abs(L-(med.get(s.id)??L));
  return {type:'Feature',properties:{id:s.id,t:fmt(v)+(s.wet?'*':''),b:band(L),c:COLS[band(L)],img:(s.src==='urad'?'aqu-':'aq-')+band(L),ink:INK[band(L)],o:s.wet?.62:1,z:Math.round(dev*100)*1000-Math.round(L*100)},geometry:{type:'Point',coordinates:[s.lo,s.la]}}}).filter(Boolean):[]})}

// ---------------- map layers (called from addLayers on every style load) ----------------
window.airLayers=function(){
 const dark=H.isDark();
 for(let i=0;i<6;i++)for(const [pre,r] of [['aq-',8],['aqu-',2.5]]){const id=pre+i;if(map.hasImage(id))map.removeImage(id);const b=badgeImg(i,dark,r);map.addImage(id,b.img,b.opt)}
 if(!map.getSource('air-field'))map.addSource('air-field',{type:'image',url:fieldUrl||EMPTY,coordinates:fieldCoords});
 const below=map.getLayer('shadows')?'shadows':map.getLayer('b3d')?'b3d':undefined;   // under the building shadows and the buildings, so streets and parks take the colour
 map.addLayer({id:'air-field',type:'raster',source:'air-field',layout:{visibility:on?'visible':'none'},
  paint:{'raster-opacity':['interpolate',['linear'],['zoom'],10,dark?.48:.56,14,dark?.38:.46,17,dark?.26:.32],'raster-fade-duration':0,'raster-resampling':'linear'}},below);
 if(!map.getSource('air-pts'))map.addSource('air-pts',{type:'geojson',data:{type:'FeatureCollection',features:[]}});
 // Every point is a small dot; numbered badges sit on top wherever they fit without covering each other (the worst readings
 // first), so crowded areas stay readable and zooming in reveals more numbers.
 map.addLayer({id:'air-dot',type:'circle',source:'air-pts',layout:{visibility:on&&showPts?'visible':'none'},
  paint:{'circle-color':['get','c'],'circle-radius':['interpolate',['linear'],['zoom'],10,3,14,5,17,7],'circle-stroke-width':1.2,
   'circle-stroke-color':dark?'#0c1115':'#ffffff','circle-opacity':['get','o'],'circle-stroke-opacity':['get','o'],'circle-pitch-alignment':'viewport'}});
 map.addLayer({id:'air-val',type:'symbol',source:'air-pts',layout:{visibility:on&&showPts?'visible':'none','symbol-sort-key':['get','z'],
   'icon-image':['get','img'],'icon-text-fit':'both','icon-allow-overlap':false,'icon-ignore-placement':false,'text-allow-overlap':false,'text-ignore-placement':false,'icon-padding':1,
   'text-field':['get','t'],'text-font':['Noto Sans Bold'],'text-size':['interpolate',['linear'],['zoom'],10,11,15,13],'text-anchor':'center',
   'icon-pitch-alignment':'viewport','text-pitch-alignment':'viewport'},
  paint:{'text-color':['get','ink'],'icon-opacity':['get','o'],'text-opacity':['get','o']}});
 drawKey='';drawField();sensorGeo()};
const CREDIT_SC='<a href="https://sensor.community/">Sensor.Community</a> (ODbL)';
const CREDIT_UR='Air quality data: uRADMonitor (<a href="https://www.uradmonitor.com">https://www.uradmonitor.com</a>), licensed under CC BY 4.0';
window.AIR_CREDIT=on?'Air: '+CREDIT_SC:'';
function setCredit(){const c=!on?'':UR.length?'Air: '+CREDIT_SC+' · '+CREDIT_UR:'Air: '+CREDIT_SC;if(c===window.AIR_CREDIT)return;window.AIR_CREDIT=c;
 const el=$('credits');if(!el)return;const base=el.innerHTML.replace(/ · Air: [\s\S]*$/,'');el.innerHTML=c?base+' · '+c:base}

// ---------------- panel ----------------
const css=document.createElement('style');css.textContent=`
.aq{z-index:2;left:calc(16px + var(--safe-l));top:calc(68px + var(--safe-t));border-radius:22px;width:min(320px,calc(100vw - 96px - var(--safe-l) - var(--safe-r)));padding:0;overflow:hidden}
.aq .top{display:flex;align-items:center;padding-right:10px}
.aq .pill{display:flex;align-items:center;gap:9px;flex:1;min-width:0;min-height:44px;padding:8px 6px 8px 12px;text-align:left;font-size:14px}
.aq .psw{flex:none}.aq.off .chev{display:none}.aq.off .pill .v{opacity:.8}
.aq .sq{width:14px;height:14px;border-radius:5px;flex:none;box-shadow:inset 0 0 0 1px rgba(0,0,0,.12)}
.aq .pill b{font-weight:650}.aq .pill .v{color:var(--mute);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
.aq .chev{flex:none;transition:transform .2s;opacity:.6}.aq.open .chev{transform:rotate(180deg)}
.aq .body{display:none;padding:0 14px 14px;max-height:calc(100dvh - 160px - var(--safe-t) - var(--safe-b));overflow-y:auto;overscroll-behavior:contain}
.aq.open .body{display:block}
.aq .big{display:flex;align-items:center;gap:12px;margin:10px 0}
.aq .lvl{display:inline-grid;place-items:center;min-width:58px;height:40px;padding:0 10px;border-radius:12px;font:700 22px "Barlow Semi Condensed",system-ui;box-shadow:inset 0 1px 0 rgba(255,255,255,.35)}
.aq .big .t{font-weight:650;font-size:16px;line-height:1.2}.aq .big .s{font-size:12.5px;color:var(--mute)}
.aq .scale{display:grid;grid-template-columns:repeat(6,1fr);gap:2px;margin:8px 0 2px}
.aq .scale span{height:8px;border-radius:2px}.aq .scale span.me{outline:2px solid var(--ink);outline-offset:1px}
.aq .sl{display:grid;grid-template-columns:repeat(6,1fr);gap:2px;font-size:10.5px;color:var(--mute);text-align:center;font-variant-numeric:tabular-nums}
.aq .note{margin-top:10px}
.aq .aqpts{font-size:14px;padding:6px 2px 0}
.aq .key{display:inline-block;width:12px;height:9px;vertical-align:-1px;margin-right:3px;border:1.5px solid var(--mute)}
.aq details{margin-top:10px;border-top:1px solid var(--edge);padding-top:4px;font-size:12.5px;line-height:1.4}
.aq summary{cursor:pointer;min-height:32px;display:flex;align-items:center;font-weight:600;font-size:13px;list-style:none}
.aq summary::-webkit-details-marker{display:none}.aq summary::after{content:"";margin-left:6px;width:6px;height:6px;border:solid currentColor;border-width:0 1.6px 1.6px 0;transform:rotate(45deg) translateY(-2px);opacity:.6}
.aq details[open] summary::after{transform:rotate(-135deg) translateY(-1px)}
.aq details p{margin:6px 0}.aq details a{color:inherit;text-decoration:underline;text-underline-offset:2px}.aq details b{font-weight:650}
.aq .bt{width:100%;border-collapse:collapse;font-size:11px;letter-spacing:-.01em;font-variant-numeric:tabular-nums;margin:8px 0 4px}
.aq .bt th,.aq .bt td{padding:3px 2px;text-align:right;white-space:nowrap}.aq .bt th{font-weight:600;color:var(--mute)}
.aq .bt td:first-child,.aq .bt th:first-child{text-align:left}.aq .bt i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:5px;vertical-align:-1px}
#aqCard .lvl{min-width:52px}
#aqCard .warn{font-size:12.5px;margin:10px 0 0;padding:8px 10px;border-radius:12px;background:var(--press)}
@media(max-width:700px){.aq{top:calc(60px + var(--safe-t))}.aq .pill{font-size:13px;min-height:40px}}
@media(max-height:500px) and (orientation:landscape){.aq{top:calc(54px + var(--safe-t))}.aq .body{max-height:calc(100dvh - 110px - var(--safe-t) - var(--safe-b))}}`;
document.head.appendChild(css);
const box=document.createElement('div');box.className='glass aq';box.id='aq';box.setAttribute('role','region');box.setAttribute('aria-label','Air quality');
box.innerHTML=`<div class="top"><button class="pill" id="aqPill" aria-expanded="false" aria-controls="aqBody"><span class="sq" id="aqSq"></span><b>Air quality</b><span class="v" id="aqV">loading…</span>
 <svg class="chev" width="12" height="12" viewBox="0 0 12 12"><path d="M2.5 4.5L6 8l3.5-3.5" stroke="currentColor" stroke-width="1.7" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
 <input type="checkbox" class="sw psw" id="aqOn" aria-label="Show air quality" title="Show or hide air quality"></div>
 <div class="body" id="aqBody"><div class="seg2" id="aqSeg" role="group" aria-label="Measure shown"></div>
 <div id="aqMain"></div><label class="tog aqpts">Show measuring points<input type="checkbox" class="sw" id="airPts"></label><p class="note" id="aqNote"></p>
 <details id="aqHelp"><summary>How the index works</summary>
 <p><b>Index</b>: each measuring point gets the band of its <i>worst</i> pollutant (the one furthest up the scale), using the bands of the European Environment Agency's <a href="https://airindex.eea.europa.eu/" target="_blank" rel="noopener">European Air Quality Index</a>. The city figure is the median over all points. The bands are set for hourly averages; the readings here are 5 to 20 minute averages, so brief spikes can look worse than the hour will be.</p>
 <table class="bt" id="aqBands"></table>
 <p class="sub" style="margin:0 0 6px">µg/m³ = micrograms of the pollutant in one cubic metre of air.</p>
 <p><b>PM2.5</b>: fine particles under 2.5 thousandths of a millimetre, from exhaust, wood and coal heating, and industry. Small enough to reach deep into the lungs and the blood.</p>
 <p><b>PM10</b>: particles under 10 thousandths of a millimetre, including PM2.5 plus road dust, building sites and pollen. Irritate the nose, throat and airways.</p>
 <p><b>NO₂</b> (nitrogen dioxide): a gas mostly from traffic, diesel above all. Highest along busy roads, it changes street by street. Irritates the airways.</p>
 <p><b>O₃</b> (ground-level ozone): not emitted directly but formed by sunlight from traffic and industrial fumes. Highest on sunny summer afternoons, often outside the centre. Irritates the airways.</p>
 <p>NO₂ and O₃ are shown only when some sensor reports them; low-cost gas sensors are less reliable than particle sensors.</p></details></div>`;
document.body.appendChild(box);
$('aqBands').innerHTML='<tr><th></th>'+KEYS.map(k=>`<th>${P[k].name}</th>`).join('')+'</tr>'+
 ['Good','Fair','Moderate','Poor','Very poor','Extr. poor'].map((n,i)=>`<tr><td><i style="background:${COLS[i]}"></i>${n}</td>`+KEYS.map(k=>`<td>${rangeTxt(k,i)}</td>`).join('')+'</tr>').join('');
try{if(localStorage.getItem('airHelp')==='1')$('aqHelp').open=true}catch(e){}
$('aqHelp').addEventListener('toggle',()=>{try{localStorage.setItem('airHelp',$('aqHelp').open?'1':'0')}catch(e){}});
let segKey='';
function renderSeg(){const v=views(),k=v.join(',')+'|'+view;if(k===segKey)return;segKey=k;
 $('aqSeg').innerHTML=v.map(x=>`<button data-v="${x}" aria-pressed="${x===view}">${x==='index'?'Index':P[x].name}</button>`).join('')}
renderSeg();
const card=document.createElement('div');card.className='glass card';card.id='aqCard';card.setAttribute('role','dialog');card.setAttribute('aria-live','polite');document.body.appendChild(card);
// Settings switch, next to the others
const set=$('setSheet');if(set){const after=($('bld')||$('rts'))&&($('bld')||$('rts')).closest('label');   // in the Map group, after 3D buildings
 const l=document.createElement('label');l.className='tog';l.innerHTML='Air quality<input type="checkbox" class="sw" id="airOn">';
 after?after.after(l):set.appendChild(l);$('airOn').checked=on;$('airOn').onchange=e=>setOn(e.target.checked)}
function setOn(v){on=v;try{localStorage.setItem(KEY,v?'on':'off')}catch(e){}if(!v){closeCard();if(open)setOpen(false,false)}syncOn();
 layerVis();refresh();if(v)fetchDue()}
function syncOn(){box.classList.toggle('off',!on);$('aqOn').checked=on;if($('airOn'))$('airOn').checked=on;renderPanel()}
function layerVis(){if(map.getLayer('air-field'))map.setLayoutProperty('air-field','visibility',on?'visible':'none');
 ['air-dot','air-val'].forEach(l=>{if(map.getLayer(l))map.setLayoutProperty(l,'visibility',on&&showPts?'visible':'none')})}
function setOpen(v,remember=true){open=v;box.classList.toggle('open',open);$('aqPill').setAttribute('aria-expanded',String(open));if(remember)try{localStorage.setItem('airOpen',open?'1':'0')}catch(e){}renderPanel();fitBody()}
// The open panel stops above the filter bar wherever the two would overlap (phones, landscape), so its last lines stay tappable.
function fitBody(){const b=$('aqBody');if(!open){b.style.maxHeight='';return}const r=b.getBoundingClientRect(),d=document.querySelector('.dock');let lim=innerHeight-12;
 if(d&&getComputedStyle(d).display!=='none'){const q=d.getBoundingClientRect();if(q.left<r.right&&q.right>r.left&&q.top>r.top)lim=Math.min(lim,q.top-10)}
 b.style.maxHeight=Math.max(120,Math.round(lim-r.top))+'px'}
addEventListener('resize',()=>requestAnimationFrame(fitBody));new MutationObserver(()=>requestAnimationFrame(fitBody)).observe(document.body,{attributes:true,attributeFilter:['class']});
$('aqOn').onchange=e=>setOn(e.target.checked);
$('aqPill').onclick=()=>{if(!on){setOn(true);return}setOpen(!open);if(open)requestAnimationFrame(()=>{if(clash()){H.closeSheets&&H.closeSheets();H.select&&H.select(null);closeCard()}})};
// On small screens the open panel and the sheets or cards rising from the bottom can overlap: whichever was opened last stays.
const hits=(a,b)=>a.width&&b.width&&a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom;
const others=()=>['setSheet','linesSheet','card','aqCard'].map($).filter(el=>el&&(el.classList.contains('open')||el.style.display==='block'));
const clash=()=>{const r=box.getBoundingClientRect();return others().some(el=>hits(r,el.getBoundingClientRect()))};
{const mo=new MutationObserver(()=>{if(open)setTimeout(()=>{if(open&&clash())setOpen(false,false)},260)});
 queueMicrotask(()=>['setSheet','linesSheet','card','aqCard'].forEach(id=>$(id)&&mo.observe($(id),{attributes:true,attributeFilter:['class','style']})))}
try{if(on&&localStorage.getItem('airOpen')==='1'){open=true;box.classList.add('open');$('aqPill').setAttribute('aria-expanded','true')}}catch(e){}
$('airPts').checked=showPts;
$('airPts').onchange=e=>{showPts=e.target.checked;try{localStorage.setItem('airPts',showPts?'on':'off')}catch(x){}if(!showPts)closeCard();layerVis()};
$('aqSeg').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;view=b.dataset.v;try{localStorage.setItem('airView',view)}catch(e){}
 $('aqSeg').querySelectorAll('button').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));segKey='';renderSeg();refresh()});

const ago=t=>{const m=Math.max(0,Math.round((Date.now()-t)/60000));return m<1?'just now':m<120?m+' min ago':Math.round(m/60)+' h ago'};
function renderPanel(){
 const c=cityLevel(),b=band(c.L),loaded=scAt||urAt;
 if(!on){$('aqSq').style.background='var(--mute)';$('aqV').textContent='off';return}
 $('aqSq').style.background=b==null?'var(--mute)':COLS[b];
 $('aqV').textContent=b==null?(scErr&&(urErr||urOff)?'no air data':loaded?'nothing reporting':'loading…'):(view==='index'?NAMES[b]:P[view].name+' '+fmt(c.v)+' µg/m³ · '+NAMES[b]);
 if(!open)return;
 const head=b==null?`<p class="sub">${scErr&&(urErr||urOff)?'Air data could not be loaded.':loaded?'Nothing is reporting right now.':'Waiting for data…'}</p>`:
  `<div class="big"><span class="lvl" style="background:${COLS[b]};color:${INK[b]}">${view==='index'?(b+1)+'/6':fmt(c.v)}</span>
  <div><div class="t">${NAMES[b]}${view==='index'?'':' · µg/m³'}</div><div class="s">Bucharest now${view==='index'?' · worst: '+P[c.k].name+' '+fmt(c.v)+' µg/m³':''}<br>median of ${c.n} measuring point${c.n===1?'':'s'}</div></div></div>`;
 const scale=`<div class="scale">${COLS.map((x,i)=>`<span style="background:${x}" class="${i===b?'me':''}" title="${NAMES[i]}"></span>`).join('')}</div>
  <div class="sl">${view==='index'?['Good','Fair','Mod.','Poor','V. poor','Extr.'].map(x=>`<span>${x}</span>`).join(''):COLS.map((x,i)=>`<span>${rangeTxt(view,i)}</span>`).join('')}</div>`;
 $('aqMain').innerHTML=head+scale;
 const nSC=S.filter(s=>s.src==='sc').length,nUR=S.filter(s=>s.src==='urad').length,nWet=S.filter(s=>s.wet).length,
  km=view==='no2'?'1–2 km':view==='o3'?'1–4.5 km':'1–4 km';
 $('aqNote').innerHTML=`<span class="key" style="border-radius:4px"></span>${nSC} Sensor.Community citizen sensor${nSC===1?'':'s'} (5-minute averages${scAt?', updated '+ago(scAt):''})`+
  (nUR?`<br><span class="key" style="border-radius:1px"></span>${nUR} uRADMonitor unit${nUR===1?'':'s'} (particles corrected daily against official stations${urAt?', updated '+ago(urAt):''})`:'')+
  ((view==='no2'||view==='o3')&&UR.some(u=>u.stuck)?`<br>Gas sensors stuck at one fixed value are left out.`:'')+
  `<br>Colour reaches ${km} from each measuring point (less where points are close together); elsewhere there is no data.${nWet?' * fog or mist: low-cost sensors read high.':''} Bands: European Air Quality Index (EEA).`+
  (scErr&&scAt?' <span class="err">Latest Sensor.Community update failed.</span>':'')+(urErr&&urAt?' <span class="err">Latest uRADMonitor update failed.</span>':'')}

// ---------------- card ----------------
function closeCard(){card.style.display='none';cardSite=null}
function openCard(id){const s=S.find(x=>x.id===id);if(!s){closeCard();return}cardSite=id;H.select&&H.select(null);
 const w=worst(s),b=band(w?w.L:null);
 const row=k=>s[k]==null?'':`<dt>${P[k].name}</dt><dd>${fmt(s[k])} µg/m³ · ${NAMES[band(level(k,s[k]))]}</dd>`;
 const ur=s.src==='urad';
 card.innerHTML=`<div class="hd"><span class="lvl badge" style="background:${COLS[b]};color:${INK[b]};border-radius:${ur?'5px':'11px'}">${fmt(w?s[w.k]:null)}</span><div><div class="to">${ur?'uRADMonitor unit':'Citizen sensor'} ${esc(s.num)}</div>
  <div class="sub">${esc(s.types||'')}${s.ts?' · '+ago(s.ts):''}</div></div><button class="x" aria-label="Close"><svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg></button></div>
  <dl>${KEYS.map(row).join('')}${s.hum!=null?`<dt>Humidity</dt><dd>${Math.round(s.hum)} %</dd>`:''}${s.temp!=null?`<dt>Temperature</dt><dd>${s.temp.toFixed(1)} °C</dd>`:''}</dl>
  ${s.wet?'<p class="warn">The air is very humid here. Low-cost particle sensors count fog and mist droplets as dust, so this reading is probably too high; it counts for less in the colour around it.</p>':''}
  <p class="note" style="margin-top:10px">${ur?`Low-cost sensor unit, not an official station.${s.corrected?' Particle values corrected by uRADMonitor against the official reference stations.':''}${s.no2!=null||s.o3!=null?' Gas readings come from low-cost electrochemical sensors.':''} Air quality data: uRADMonitor (<a href="https://www.uradmonitor.com" target="_blank" rel="noopener">uradmonitor.com</a>), CC BY 4.0.`
   :`Volunteer-run sensor, not an official station; 5-minute average. <a href="https://maps.sensor.community/#15/${s.la.toFixed(4)}/${s.lo.toFixed(4)}" target="_blank" rel="noopener">Open on Sensor.Community</a>`}</p>`;
 card.style.display='block';card.querySelector('.x').onclick=closeCard}
// Called first by the map's click handler: a badge under the finger opens its card; anything else closes it.
window.airClick=function(e){if(!on||!showPts||!map.getLayer('air-val')){closeCard();return false}const p=e.point;
 const f=map.queryRenderedFeatures([[p.x-12,p.y-12],[p.x+12,p.y+12]],{layers:['air-val','air-dot']});if(f.length){openCard(f[0].properties.id);return true}closeCard();return false};
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeCard()});
// the vehicle card and the sensor card share a corner: opening a vehicle closes the sensor card
new MutationObserver(()=>{const vc=$('card');if(vc&&vc.style.display==='block')closeCard()}).observe($('card'),{attributes:true,attributeFilter:['style']});
for(const l of ['air-val','air-dot']){map.on('mouseenter',l,()=>{map.getCanvas().style.cursor='pointer'});map.on('mouseleave',l,()=>{map.getCanvas().style.cursor=''})}

// ---------------- refresh loop ----------------
function refresh(){drawField();sensorGeo();renderPanel();setCredit()}
// Data is fetched only while the layer is on; switching it on fetches straight away if the last fetch is over 4 minutes old.
let lastFetch=0;function fetchDue(){if(!on||Date.now()-lastFetch<4*60e3)return;lastFetch=Date.now();getSensors();getUrad()}
syncOn();fetchDue();
setInterval(()=>{if(on){lastFetch=Date.now();getSensors();getUrad()}},5*60e3);   // Sensor.Community every 5 min; uRADMonitor via the Worker (which refreshes every 20 min)
setInterval(()=>{if(!on)return;renderPanel();if(cardSite)openCard(cardSite)},60e3);  // keep "n min ago" current
})();
