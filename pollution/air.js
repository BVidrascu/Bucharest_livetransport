// Bucharest Live: air quality layer (trial, pollution/ page).
// Loaded after the main script by pollution/index.html, which hands over window.AIR_HOOK = {map, isDark, select, esc}
// and calls window.airLayers() at the end of addLayers() (so the layer is rebuilt whenever the theme swaps the base map).
//
// Data (both keyless, CORS-enabled, fetched straight from the visitor's browser):
//  - Sensor.Community citizen sensors: PM2.5 / PM10 measured in the last 5 minutes (about 15 sites in Bucharest).
//    https://data.sensor.community/airrohr/v1/filter/area=lat,lon,km   (data: ODbL)
//  - CAMS European air-quality model via Open-Meteo: PM2.5, PM10, NO2, O3, SO2 hourly on a 0.1° grid (~10 km),
//    yesterday to tomorrow.   https://air-quality-api.open-meteo.com/v1/air-quality   (CC BY 4.0)
// Colour bands: the European Environment Agency's European Air Quality Index, revised bands (WHO 2021 guidelines).
(function(){
'use strict';
const H=window.AIR_HOOK;if(!H)return;
const map=H.map,esc=H.esc||(s=>String(s??''));
const $=id=>document.getElementById(id);

// ---------------- bands and colours ----------------
const NAMES=['Good','Fair','Moderate','Poor','Very poor','Extremely poor'];
const COLS=['#50F0E6','#50CCAA','#F0E641','#FF5050','#960032','#7D2181'];   // EEA index colours
const INK=['#0c2a28','#0c2a22','#2e2a05','#fff','#fff','#fff'];               // readable text on each colour
// upper limits of Good, Fair, Moderate, Poor, Very poor (µg/m³, hourly); above the last is Extremely poor
const P={
 pm25:{name:'PM2.5',long:'Fine particles (PM2.5)',om:'pm2_5',sc:'P2',b:[5,15,50,90,140],top:200},
 pm10:{name:'PM10',long:'Particles (PM10)',om:'pm10',sc:'P1',b:[15,45,120,195,270],top:360},
 no2:{name:'NO₂',long:'Nitrogen dioxide (NO₂)',om:'nitrogen_dioxide',b:[10,25,60,100,150],top:220},
 o3:{name:'O₃',long:'Ozone (O₃)',om:'ozone',b:[60,100,120,160,180],top:240},
 so2:{name:'SO₂',long:'Sulphur dioxide (SO₂)',om:'sulphur_dioxide',b:[20,40,125,190,275],top:380}};
const KEYS=Object.keys(P),VIEWS=['index','pm25','pm10','no2','o3'];
// Continuous level 0…6: the integer part is the band, the fraction is the position inside it. The EEA bands use whole numbers
// (PM2.5 0–5 is Good, 6–15 Fair), so each limit sits half a unit up.
function level(k,c){if(c==null||!isFinite(c))return null;const b=P[k].b,e=[0,...b.map(x=>x+.5),P[k].top];c=Math.max(0,c);
 for(let i=0;i<6;i++)if(c<e[i+1])return i+(c-e[i])/(e[i+1]-e[i]);return 5.999}
const band=L=>L==null?null:Math.min(5,Math.floor(L));
const hex=h=>[1,3,5].map(i=>parseInt(h.substr(i,2),16));const RGB=COLS.map(hex);
function colAt(L){const x=Math.max(0,Math.min(5,L-.5)),i=Math.min(4,Math.floor(x)),f=x-i;return RGB[i].map((v,j)=>v+(RGB[i+1][j]-v)*f)}   // smooth between band centres
const fmt=v=>v==null?'–':v<10?v.toFixed(1):String(Math.round(v));
const rangeTxt=(k,i)=>{const b=P[k].b;return i===0?'0–'+b[0]:i===5?'>'+b[4]:(b[i-1]+1)+'–'+b[i]};

// ---------------- area ----------------
const CEN=[26.1025,44.437];                        // city centre (same as the main map's "whole city" view)
const BOX=[25.92,44.30,26.32,44.58];               // ground colour drawn over Bucharest and the ring road
const GLON=[25.9,26.0,26.1,26.2,26.3],GLAT=[44.3,44.4,44.5,44.6];   // CAMS 0.1° grid nodes around it
const KMX=111.32*Math.cos(44.44*Math.PI/180),KMY=110.57;
const dist=(a,b,c,d)=>Math.hypot((a-c)*KMX,(b-d)*KMY);

// ---------------- state ----------------
let on=true;try{on=localStorage.getItem('air')!=='off'}catch(e){}
let view='index';try{view=VIEWS.includes(localStorage.getItem('airView'))?localStorage.getItem('airView'):'index'}catch(e){}
let M=null;          // model: {t:[unix s], v:{key:[node][hour]}}
let S=[],Sat=0,Sdrop=0,Serr=false,Merr=false;   // sensor sites, time of last sensor fetch, sites dropped as implausible
let hour=null;       // index into M.t being shown; null = now (live)
let fieldUrl=null,drawKey='',open=false,cardSite=null;

// ---------------- data ----------------
async function getSensors(){
 try{const r=await fetch('https://data.sensor.community/airrohr/v1/filter/area='+CEN[1]+','+CEN[0]+',24');if(!r.ok)throw 0;const j=await r.json();
  const by={};
  for(const x of j){const L=x.location||{};if(L.indoor)continue;const lo=+L.longitude,la=+L.latitude;if(!(lo>BOX[0]-.05&&lo<BOX[2]+.05&&la>BOX[1]-.05&&la<BOX[3]+.05))continue;
   const s=by[L.id]||(by[L.id]={id:L.id,lo,la,P2:[],P1:[],hum:[],temp:[],ts:0,types:new Set(),sid:null});
   const ty=x.sensor&&x.sensor.sensor_type?x.sensor.sensor_type.name:'';const t=Date.parse((x.timestamp||'').replace(' ','T')+'Z')||0;
   for(const v of x.sensordatavalues||[]){const n=+v.value;if(!isFinite(n))continue;
    if(v.value_type==='P2'||v.value_type==='P1'){s[v.value_type].push(n);s.types.add(ty);if(!s.sid)s.sid=x.sensor.id;if(t>s.ts)s.ts=t}
    else if(v.value_type==='humidity'&&n>0&&n<=100)s.hum.push(n);else if(v.value_type==='temperature'&&n>-40&&n<60)s.temp.push(n)}}
  const avg=a=>a.length?a.reduce((p,q)=>p+q,0)/a.length:null;
  let sites=Object.values(by).map(s=>({id:s.id,sid:s.sid,lo:s.lo,la:s.la,ts:s.ts,types:[...s.types].join(', '),pm25:avg(s.P2),pm10:avg(s.P1),hum:avg(s.hum),temp:avg(s.temp)}))
   .filter(s=>s.pm25!=null||s.pm10!=null);
  // A stuck or broken sensor can report absurd values; drop readings far above what the rest of the city sees.
  let drop=0;for(const k of ['pm25','pm10']){const v=sites.map(s=>s[k]).filter(x=>x!=null).sort((a,b)=>a-b),m=v.length?v[v.length>>1]:0;
   sites.forEach(s=>{if(s[k]!=null&&(s[k]<0||s[k]>=999||(v.length>=4&&s[k]>Math.max(4*m,m+60)))){s[k]=null;s.bad=true}})}
  sites=sites.filter(s=>{if(s.pm25==null&&s.pm10==null){drop++;return false}return true});
  // Low-cost optical sensors count water droplets as particles: in fog or mist (relative humidity of 85 % or more) they read high.
  sites.forEach(s=>{s.wet=s.hum!=null&&s.hum>=85});
  S=sites;Sdrop=drop;Sat=Date.now();Serr=false}
 catch(e){Serr=true}
 refresh()}
async function getModel(){
 const la=[],lo=[];for(const y of GLAT)for(const x of GLON){la.push(y);lo.push(x)}
 try{const r=await fetch('https://air-quality-api.open-meteo.com/v1/air-quality?latitude='+la.join(',')+'&longitude='+lo.join(',')+
   '&hourly='+KEYS.map(k=>P[k].om).join(',')+'&past_days=1&forecast_days=2&timeformat=unixtime&domains=cams_europe');
  if(!r.ok)throw 0;let j=await r.json();if(!Array.isArray(j))j=[j];
  const t=j[0].hourly.time,v={};for(const k of KEYS)v[k]=j.map(n=>n.hourly[P[k].om]||[]);
  M={t,v};Merr=false}
 catch(e){Merr=true}
 refresh()}
const nowIdx=()=>{if(!M)return -1;const n=Date.now()/1000;let i=-1;for(let k=0;k<M.t.length;k++)if(M.t[k]<=n)i=k;return i};
const hourIdx=()=>hour??nowIdx();
const live=()=>hour==null||hour===nowIdx();
// model value at a point: bilinear between the four surrounding grid nodes
function modelAt(k,lo,la,h){if(!M||h<0)return null;const fx=(lo-GLON[0])/.1,fy=(la-GLAT[0])/.1;
 const ix=Math.max(0,Math.min(GLON.length-2,Math.floor(fx))),iy=Math.max(0,Math.min(GLAT.length-2,Math.floor(fy))),tx=Math.max(0,Math.min(1,fx-ix)),ty=Math.max(0,Math.min(1,fy-iy));
 const g=(x,y)=>{const a=M.v[k][y*GLON.length+x];return a?a[h]:null};const a=g(ix,iy),b=g(ix+1,iy),c=g(ix,iy+1),d=g(ix+1,iy+1);
 if([a,b,c,d].some(q=>q==null))return [a,b,c,d].find(q=>q!=null)??null;
 return (a*(1-tx)+b*tx)*(1-ty)+(c*(1-tx)+d*tx)*ty}
// Ground estimate: the model, nudged toward each nearby sensor's difference from the model. A sensor pulls fully at its own spot,
// about halfway 2.5 km away and hardly at all past 6 km, so places without sensors keep the model's value. Readings taken in fog
// count a third as much.
function fused(k,lo,la,h,res){let m=modelAt(k,lo,la,h);if(m==null)return null;if(!res||!res.length)return m;
 let sw=1/6.25,sr=0;for(const r of res){const d=dist(lo,la,r.lo,r.la),w=r.q/(d*d+.36);sw+=w;sr+=w*r.r}return Math.max(0,m+sr/sw)}
function residuals(k,h){if(!live()||!P[k].sc)return [];const out=[];for(const s of S){if(s[k]==null)continue;const m=modelAt(k,s.lo,s.la,h);if(m==null)continue;out.push({lo:s.lo,la:s.la,r:s[k]-m,q:s.wet?.33:1})}return out}
function levelAt(lo,la,h,R){if(view!=='index')return level(view,fused(view,lo,la,h,R[view]));let L=null;for(const k of KEYS){const l=level(k,fused(k,lo,la,h,R[k]));if(l!=null&&(L==null||l>L))L=l}return L}
// The city-wide figure: the median of the sensors for particles (fog-free ones when there are at least three), the model at the centre otherwise.
function cityVal(k,h){if(live()&&P[k].sc){const dry=S.filter(s=>s[k]!=null&&!s.wet),use=dry.length>=3?dry:S.filter(s=>s[k]!=null);
  if(use.length>=3){const v=use.map(s=>s[k]).sort((a,b)=>a-b);return {v:v.length%2?v[v.length>>1]:(v[v.length/2-1]+v[v.length/2])/2,src:'sensors',n:use.length}}}
 return {v:modelAt(k,CEN[0],CEN[1],h),src:'model'}}
function cityLevel(h){if(view!=='index'){const c=cityVal(view,h);return {L:level(view,c.v),v:c.v,src:c.src,n:c.n,k:view}}
 let best=null;for(const k of KEYS){const c=cityVal(k,h),L=level(k,c.v);if(L!=null&&(!best||L>best.L))best={L,v:c.v,src:c.src,n:c.n,k}}return best||{L:null}}

// ---------------- ground colour ----------------
const GW=200,GH=180;
function drawField(){
 if(!map.getSource('air-field'))return;const h=hourIdx();
 const key=[view,h,M?M.t[0]:0,Sat,on].join('|');if(key===drawKey)return;drawKey=key;
 const c=document.createElement('canvas');c.width=GW;c.height=GH;const g=c.getContext('2d'),img=g.createImageData(GW,GH),d=img.data;
 if(M&&h>=0&&on){
  const R={};for(const k of KEYS)R[k]=residuals(k,h);
  const my=la=>Math.log(Math.tan(Math.PI/4+la*Math.PI/360)),yT=my(BOX[3]),yB=my(BOX[1]);   // rows evenly spaced in Web Mercator, like the image on the map
  for(let y=0;y<GH;y++){const lat=(2*Math.atan(Math.exp(yT+(yB-yT)*(y+.5)/GH))-Math.PI/2)*180/Math.PI;
   for(let x=0;x<GW;x++){const lo=BOX[0]+(BOX[2]-BOX[0])*(x+.5)/GW,L=levelAt(lo,lat,h,R),i=(y*GW+x)*4;if(L==null)continue;
    const [r,gg,b]=colAt(L),ex=Math.min(x+.5,GW-x-.5)/(GW*.14),ey=Math.min(y+.5,GH-y-.5)/(GH*.14),e=Math.min(1,ex,ey);   // soft edges
    d[i]=r;d[i+1]=gg;d[i+2]=b;d[i+3]=Math.round(255*e*e*(3-2*e))}}}
 g.putImageData(img,0,0);
 c.toBlob(b=>{if(!b)return;const u=URL.createObjectURL(b),src=map.getSource('air-field');if(!src){URL.revokeObjectURL(u);return}
  const old=fieldUrl;fieldUrl=u;src.updateImage({url:u,coordinates:fieldCoords});if(old)setTimeout(()=>URL.revokeObjectURL(old),2000)},'image/png')}
const fieldCoords=[[BOX[0],BOX[3]],[BOX[2],BOX[3]],[BOX[2],BOX[1]],[BOX[0],BOX[1]]];
const EMPTY='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

// ---------------- sensor badges ----------------
function badgeImg(i,dark){const s=2,w=30,h=22,r=8,c=document.createElement('canvas');c.width=w*s;c.height=h*s;const g=c.getContext('2d');g.scale(s,s);
 g.beginPath();g.roundRect(1.5,1.5,w-3,h-3,r);g.fillStyle=COLS[i];g.fill();g.lineWidth=2;g.strokeStyle=dark?'#0c1115':'#ffffff';g.stroke();
 return {img:g.getImageData(0,0,w*s,h*s),opt:{pixelRatio:s,stretchX:[[r*s,(w-r)*s]],stretchY:[[r*s,(h-r)*s]],content:[6*s,3*s,(w-6)*s,(h-3)*s]}}}
function sensorGeo(){const src=map.getSource('air-pts');if(!src)return;const k=view==='index'?'pm25':view,h=hourIdx();
 const show=on&&live()&&!!P[k].sc;
 src.setData({type:'FeatureCollection',features:show?S.filter(s=>s[k]!=null||(view==='index'&&s.pm10!=null)).map(s=>{
  let L;if(view==='index'){L=Math.max(level('pm25',s.pm25)??-1,level('pm10',s.pm10)??-1)}else L=level(k,s[k]);
  const v=s[k]!=null?s[k]:s.pm10;
  return {type:'Feature',properties:{id:s.id,t:fmt(v)+(s.wet?'*':''),b:band(L),ink:INK[band(L)],o:s.wet?.62:1,z:Math.round(L*100)},geometry:{type:'Point',coordinates:[s.lo,s.la]}}}):[]})}

// ---------------- map layers (called from addLayers on every style load) ----------------
window.airLayers=function(){
 const dark=H.isDark();
 for(let i=0;i<6;i++){const id='aq-'+i;if(map.hasImage(id))map.removeImage(id);const b=badgeImg(i,dark);map.addImage(id,b.img,b.opt)}
 if(!map.getSource('air-field'))map.addSource('air-field',{type:'image',url:fieldUrl||EMPTY,coordinates:fieldCoords});
 const below=map.getLayer('shadows')?'shadows':map.getLayer('b3d')?'b3d':undefined;   // under the building shadows and the buildings, so streets and parks take the colour
 map.addLayer({id:'air-field',type:'raster',source:'air-field',layout:{visibility:on?'visible':'none'},
  paint:{'raster-opacity':['interpolate',['linear'],['zoom'],10,dark?.42:.5,14,dark?.34:.42,17,dark?.24:.3],'raster-fade-duration':0,'raster-resampling':'linear'}},below);
 if(!map.getSource('air-pts'))map.addSource('air-pts',{type:'geojson',data:{type:'FeatureCollection',features:[]}});
 map.addLayer({id:'air-val',type:'symbol',source:'air-pts',layout:{visibility:on?'visible':'none','symbol-sort-key':['get','z'],
   'icon-image':['concat','aq-',['get','b']],'icon-text-fit':'both','icon-allow-overlap':true,'icon-ignore-placement':true,'text-allow-overlap':true,'text-ignore-placement':true,
   'text-field':['get','t'],'text-font':['Noto Sans Bold'],'text-size':['interpolate',['linear'],['zoom'],10,11,15,13],'text-anchor':'center',
   'icon-pitch-alignment':'viewport','text-pitch-alignment':'viewport'},
  paint:{'text-color':['get','ink'],'icon-opacity':['get','o'],'text-opacity':['get','o']}});
 drawKey='';drawField();sensorGeo()};
window.AIR_CREDIT='Air: <a href="https://sensor.community/">Sensor.Community</a> (ODbL) · <a href="https://atmosphere.copernicus.eu/">Copernicus Atmosphere Monitoring Service</a> via <a href="https://open-meteo.com/">Open-Meteo</a>';

// ---------------- panel ----------------
const css=document.createElement('style');css.textContent=`
.aq{left:calc(16px + var(--safe-l));top:calc(120px + var(--safe-t));border-radius:22px;width:min(330px,calc(100vw - 96px - var(--safe-l) - var(--safe-r)));padding:0;overflow:hidden}
.aq[hidden]{display:none}
.aq .pill{display:flex;align-items:center;gap:9px;width:100%;min-height:44px;padding:8px 12px 8px 12px;text-align:left;font-size:14px}
.aq .sq{width:14px;height:14px;border-radius:5px;flex:none;box-shadow:inset 0 0 0 1px rgba(0,0,0,.12)}
.aq .pill b{font-weight:650}.aq .pill .v{color:var(--mute);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
.aq .chev{flex:none;transition:transform .2s;opacity:.6}.aq.open .chev{transform:rotate(180deg)}
.aq .body{display:none;padding:0 14px 14px;max-height:calc(100dvh - 210px - var(--safe-t) - var(--safe-b));overflow-y:auto;overscroll-behavior:contain}
.aq.open .body{display:block}
.aq .big{display:flex;align-items:center;gap:12px;margin:2px 0 10px}
.aq .lvl{display:inline-grid;place-items:center;min-width:58px;height:40px;padding:0 10px;border-radius:12px;font:700 22px "Barlow Semi Condensed",system-ui;box-shadow:inset 0 1px 0 rgba(255,255,255,.35)}
.aq .big .t{font-weight:650;font-size:16px;line-height:1.2}.aq .big .s{font-size:12.5px;color:var(--mute)}
.aq .scale{display:grid;grid-template-columns:repeat(6,1fr);gap:2px;margin:10px 0 2px}
.aq .scale span{height:8px;border-radius:2px}.aq .scale span.me{outline:2px solid var(--ink);outline-offset:1px}
.aq .sl{display:grid;grid-template-columns:repeat(6,1fr);gap:2px;font-size:10.5px;color:var(--mute);text-align:center;font-variant-numeric:tabular-nums}
.aq .ch{margin-top:12px}.aq .ch .row{display:flex;justify-content:space-between;align-items:baseline;font-size:12.5px;color:var(--mute)}
.aq .ch .row b{color:var(--ink);font-weight:600}
.aq svg.bars{width:100%;height:64px;margin-top:6px;touch-action:none;cursor:pointer;border-radius:6px}
.aq svg.bars:focus-visible{outline:2px solid #1D71B8}
.aq .ax{display:flex;justify-content:space-between;font-size:10.5px;color:var(--mute);margin-top:2px}
.aq .nowb{height:26px;padding:0 10px;border-radius:999px;background:var(--fill);font-size:12px;font-weight:600}
.aq .note{margin-top:10px}
#aqCard .lvl{min-width:52px}
#aqCard .warn{font-size:12.5px;margin:10px 0 0;padding:8px 10px;border-radius:12px;background:var(--press)}
@media(max-width:700px){.aq{top:calc(106px + var(--safe-t))}.aq .pill{font-size:13px;min-height:40px}}
@media(max-height:500px) and (orientation:landscape){.aq{top:calc(96px + var(--safe-t))}.aq .body{max-height:calc(100dvh - 150px - var(--safe-t) - var(--safe-b))}}
@media(pointer:coarse){.aq .nowb{height:32px;padding:0 12px}}`;
document.head.appendChild(css);
const box=document.createElement('div');box.className='glass aq';box.id='aq';box.setAttribute('role','region');box.setAttribute('aria-label','Air quality');
box.innerHTML=`<button class="pill" id="aqPill" aria-expanded="false" aria-controls="aqBody"><span class="sq" id="aqSq"></span><b>Air</b><span class="v" id="aqV">loading…</span>
 <svg class="chev" width="12" height="12" viewBox="0 0 12 12"><path d="M2.5 4.5L6 8l3.5-3.5" stroke="currentColor" stroke-width="1.7" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
 <div class="body" id="aqBody"><div class="seg2" id="aqSeg" role="group" aria-label="Pollutant shown">${VIEWS.map(v=>`<button data-v="${v}" aria-pressed="${v===view}">${v==='index'?'Index':P[v].name}</button>`).join('')}</div>
 <div id="aqMain"></div>
 <div class="ch"><div class="row"><span id="aqChT">Model, city centre</span><span id="aqHr"></span></div>
  <svg class="bars" id="aqBars" tabindex="0" role="slider" aria-label="Hour shown on the map" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0"></svg>
  <div class="ax" id="aqAx"></div></div>
 <p class="note" id="aqNote"></p></div>`;
document.body.appendChild(box);
const card=document.createElement('div');card.className='glass card';card.id='aqCard';card.setAttribute('role','dialog');card.setAttribute('aria-live','polite');document.body.appendChild(card);
// Settings switch, next to the others
const set=$('setSheet');if(set){const after=$('stale')&&$('stale').closest('label');const l=document.createElement('label');l.className='tog';l.innerHTML='Air quality<input type="checkbox" class="sw" id="airOn">';
 after?after.after(l):set.appendChild(l);$('airOn').checked=on;$('airOn').onchange=e=>setOn(e.target.checked)}
function setOn(v){on=v;try{localStorage.setItem('air',v?'on':'off')}catch(e){}box.hidden=!v;if(!v)closeCard();
 ['air-field','air-val'].forEach(l=>{if(map.getLayer(l))map.setLayoutProperty(l,'visibility',v?'visible':'none')});refresh()}
box.hidden=!on;
function setOpen(v,remember=true){open=v;box.classList.toggle('open',open);$('aqPill').setAttribute('aria-expanded',String(open));if(remember)try{localStorage.setItem('airOpen',open?'1':'0')}catch(e){}renderPanel()}
$('aqPill').onclick=()=>{setOpen(!open);if(open)requestAnimationFrame(()=>{if(clash()){H.closeSheets&&H.closeSheets();H.select&&H.select(null);closeCard()}})};
// On small screens the open panel and the sheets or cards rising from the bottom can overlap: whichever was opened last stays.
const hits=(a,b)=>a.width&&b.width&&a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom;
const others=()=>['setSheet','linesSheet','card','aqCard'].map($).filter(el=>el&&(el.classList.contains('open')||el.style.display==='block'));
const clash=()=>{const r=box.getBoundingClientRect();return others().some(el=>hits(r,el.getBoundingClientRect()))};
{const mo=new MutationObserver(()=>{if(open)setTimeout(()=>{if(open&&clash())setOpen(false,false)},260)});
 queueMicrotask(()=>['setSheet','linesSheet','card','aqCard'].forEach(id=>$(id)&&mo.observe($(id),{attributes:true,attributeFilter:['class','style']})))}
try{if(localStorage.getItem('airOpen')==='1'){open=true;box.classList.add('open');$('aqPill').setAttribute('aria-expanded','true')}}catch(e){}
$('aqSeg').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;view=b.dataset.v;try{localStorage.setItem('airView',view)}catch(e){}
 $('aqSeg').querySelectorAll('button').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));if(cardSite)openCard(cardSite);refresh()});

// 48-hour bar chart: yesterday's last 24 h and the next 24 h at the city centre, from the model. Press or drag along it to show that hour.
function chartRange(){if(!M)return [0,-1];const n=nowIdx();return [Math.max(0,n-24),Math.min(M.t.length-1,n+24)]}
const hLabel=t=>new Date(t*1000).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Bucharest'});
const dLabel=t=>{const d=new Date(t*1000),o={timeZone:'Europe/Bucharest'},f=x=>x.toLocaleDateString('en-CA',o);const today=f(new Date());
 return f(d)===today?'today':f(d)===f(new Date(Date.now()+864e5))?'tomorrow':f(d)===f(new Date(Date.now()-864e5))?'yesterday':d.toLocaleDateString('en-GB',{weekday:'short',timeZone:'Europe/Bucharest'})};
function modelCityLevel(h){if(view!=='index')return {L:level(view,modelAt(view,CEN[0],CEN[1],h)),v:modelAt(view,CEN[0],CEN[1],h)};
 let L=null;for(const k of KEYS){const l=level(k,modelAt(k,CEN[0],CEN[1],h));if(l!=null&&(L==null||l>L))L=l}return {L,v:null}}
function renderChart(){const svg=$('aqBars');if(!M){svg.innerHTML='';$('aqAx').innerHTML='';return}
 const [a,b]=chartRange(),n=b-a+1,W=300,Hh=64,now=nowIdx(),cur=hourIdx();if(n<=0)return;
 const vals=[];for(let i=a;i<=b;i++)vals.push(modelCityLevel(i));
 const top=Math.max(3,...vals.map(x=>x.L??0))+.2,bw=W/n;
 let s=`<rect x="0" y="0" width="${W}" height="${Hh}" fill="var(--press)" rx="6"/>`;
 for(let k=1;k<6;k++)if(k<top){const y=Hh-4-(k/top)*(Hh-10);s+=`<line x1="0" x2="${W}" y1="${y}" y2="${y}" stroke="var(--edge)" stroke-width=".6"/>`}
 vals.forEach((x,j)=>{if(x.L==null)return;const i=a+j,hgt=Math.max(2,(x.L/top)*(Hh-10)),y=Hh-4-hgt;const [r,g,bb]=colAt(x.L);
  s+=`<rect x="${(j*bw+.6).toFixed(2)}" y="${y.toFixed(1)}" width="${Math.max(1,bw-1.2).toFixed(2)}" height="${hgt.toFixed(1)}" rx="1.2" fill="rgb(${r|0},${g|0},${bb|0})" opacity="${i>now?.62:1}"/>`});
 const nx=(now-a+.5)*bw;s+=`<line x1="${nx}" x2="${nx}" y1="2" y2="${Hh-2}" stroke="var(--ink)" stroke-width="1.2" stroke-dasharray="2 2" opacity=".55"/>`;
 if(cur!==now){const cx=(cur-a)*bw;s+=`<rect x="${cx}" y="1" width="${bw}" height="${Hh-2}" fill="none" stroke="var(--ink)" stroke-width="1.6" rx="2"/>`}
 svg.setAttribute('viewBox',`0 0 ${W} ${Hh}`);svg.setAttribute('preserveAspectRatio','none');svg.innerHTML=s;
 svg.setAttribute('aria-valuemin',String(a-now));svg.setAttribute('aria-valuemax',String(b-now));svg.setAttribute('aria-valuenow',String(cur-now));
 svg.setAttribute('aria-valuetext',cur===now?'now':hLabel(M.t[cur])+' '+dLabel(M.t[cur]));
 $('aqAx').innerHTML=`<span>${hLabel(M.t[a])} ${dLabel(M.t[a])}</span><span>now</span><span>${hLabel(M.t[b])} ${dLabel(M.t[b])}</span>`}
function setHour(i){if(!M)return;const [a,b]=chartRange();i=Math.max(a,Math.min(b,i));const n=i===nowIdx()?null:i;if(n===hour)return;hour=n;refresh()}
{const svg=$('aqBars');let down=false;const pick=e=>{const r=svg.getBoundingClientRect(),[a,b]=chartRange();setHour(a+Math.floor((e.clientX-r.left)/r.width*(b-a+1)))};
 svg.addEventListener('pointerdown',e=>{down=true;svg.setPointerCapture(e.pointerId);pick(e)});svg.addEventListener('pointermove',e=>{if(down)pick(e)});
 svg.addEventListener('pointerup',()=>{down=false});svg.addEventListener('pointercancel',()=>{down=false});
 svg.addEventListener('keydown',e=>{const c=hourIdx();if(e.key==='ArrowLeft'){setHour(c-1);e.preventDefault()}else if(e.key==='ArrowRight'){setHour(c+1);e.preventDefault()}else if(e.key==='Home'||e.key==='Escape'){setHour(nowIdx());e.preventDefault()}})}

function renderPanel(){
 const h=hourIdx(),c=cityLevel(h),b=band(c.L);
 $('aqSq').style.background=b==null?'var(--mute)':COLS[b];
 const what=view==='index'?'':P[view].name+' ';
 $('aqV').textContent=b==null?(Merr&&Serr?'data unavailable':'loading…'):(view==='index'?NAMES[b]:what+fmt(c.v)+' µg/m³ · '+NAMES[b])+(live()?'':' · '+hLabel(M.t[h]));
 if(!open)return;
 const k=view==='index'?c.k:view;
 const head=b==null?'<p class="sub">Waiting for data…</p>':`<div class="big"><span class="lvl" style="background:${COLS[b]};color:${INK[b]}">${view==='index'?(b+1)+'/6':fmt(c.v)}</span>
  <div><div class="t">${NAMES[b]}${view==='index'?'':' · µg/m³'}</div><div class="s">${live()?'Bucharest now':'Model forecast for '+hLabel(M.t[h])+' '+dLabel(M.t[h])}${view==='index'&&k?' · worst: '+P[k].name+' '+fmt(c.v)+' µg/m³':''}<br>${c.src==='sensors'?'median of '+c.n+' citizen sensors':'CAMS model at the city centre'}</div></div></div>`;
 const scale=`<div class="scale">${COLS.map((x,i)=>`<span style="background:${x}" class="${i===b?'me':''}" title="${NAMES[i]}"></span>`).join('')}</div>
  <div class="sl">${view==='index'?['Good','Fair','Mod.','Poor','V. poor','Extr.'].map(x=>`<span>${x}</span>`).join(''):COLS.map((x,i)=>`<span>${rangeTxt(view,i)}</span>`).join('')}</div>`;
 $('aqMain').innerHTML=head+scale;
 $('aqChT').innerHTML=view==='index'?'Index, model, city centre':P[view].name+', model, city centre';
 $('aqHr').innerHTML=live()?'<b>now</b>':`<button class="nowb" id="aqNowB">Back to now</button>`;const nb=$('aqNowB');if(nb)nb.onclick=()=>setHour(nowIdx());
 renderChart();
 const sens=P[view==='index'?'pm25':view].sc,nS=S.length,nWet=S.filter(s=>s.wet).length;
 $('aqNote').innerHTML=[
  !live()?'Forecast: model only.':sens?`Badges: ${view==='index'?'PM2.5':P[view].name} (µg/m³) from ${nS} citizen sensor${nS===1?'':'s'}, last 5 min${nWet?'; * fog or mist, reads high':''}.`:`No open live sensors for ${P[view].name}: model only.`,
  'Ground: CAMS model (~10 km)'+(sens&&live()?' nudged toward sensors':'')+'. Bands: EEA index.',
  Serr&&Merr?'<span class="err">Air data could not be loaded.</span>':Serr?'<span class="err">Sensor data could not be loaded.</span>':Merr?'<span class="err">Model data could not be loaded.</span>':''].filter(Boolean).join(' ')}

// ---------------- sensor card ----------------
function closeCard(){card.style.display='none';cardSite=null}
function openCard(id){const s=S.find(x=>x.id===id);if(!s){closeCard();return}cardSite=id;H.select&&H.select(null);
 const h=nowIdx(),L25=level('pm25',s.pm25),L10=level('pm10',s.pm10),Lw=Math.max(L25??-1,L10??-1),b=band(Lw);
 const mins=s.ts?Math.max(0,Math.round((Date.now()-s.ts)/60000)):null;
 const row=(n,k,v)=>v==null?'':`<dt>${n}</dt><dd>${fmt(v)} µg/m³ · ${NAMES[band(level(k,v))]}</dd>`;
 card.innerHTML=`<div class="hd"><span class="lvl badge" style="background:${COLS[b]};color:${INK[b]}">${fmt(s.pm25??s.pm10)}</span><div><div class="to">Citizen sensor ${esc(s.id)}</div>
  <div class="sub">${esc(s.types||'')} · ${mins==null?'':mins<1?'just now':mins+' min ago'}</div></div><button class="x" aria-label="Close"><svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg></button></div>
  <dl>${row('PM2.5','pm25',s.pm25)}${row('PM10','pm10',s.pm10)}${s.hum!=null?`<dt>Humidity</dt><dd>${Math.round(s.hum)} %</dd>`:''}${s.temp!=null?`<dt>Temperature</dt><dd>${s.temp.toFixed(1)} °C</dd>`:''}
  ${M?`<dt>Model here</dt><dd>${['pm25','no2','o3'].map(k=>P[k].name+' '+fmt(modelAt(k,s.lo,s.la,h))).join(' · ')}</dd>`:''}</dl>
  ${s.wet?'<p class="warn">The air is very humid here. Low-cost particle sensors count fog and mist droplets as dust, so this reading is probably too high; it counts for less in the ground colour.</p>':''}
  <p class="note" style="margin-top:10px">Volunteer-run sensor, not an official station. <a href="https://maps.sensor.community/#15/${s.la.toFixed(4)}/${s.lo.toFixed(4)}" target="_blank" rel="noopener">Open on Sensor.Community</a></p>`;
 card.style.display='block';card.querySelector('.x').onclick=closeCard}
// Called first by the map's click handler: a sensor badge under the finger opens its card; anything else closes it.
window.airClick=function(e){if(!on||!map.getLayer('air-val'))return false;const p=e.point;
 const f=map.queryRenderedFeatures([[p.x-12,p.y-12],[p.x+12,p.y+12]],{layers:['air-val']});if(f.length){openCard(f[0].properties.id);return true}closeCard();return false};
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeCard()});
// the vehicle card and the sensor card share a corner: opening a vehicle closes the sensor card
new MutationObserver(()=>{const vc=$('card');if(vc&&vc.style.display==='block')closeCard()}).observe($('card'),{attributes:true,attributeFilter:['style']});
map.on('mouseenter','air-val',()=>{map.getCanvas().style.cursor='pointer'});map.on('mouseleave','air-val',()=>{map.getCanvas().style.cursor=''});

// ---------------- refresh loop ----------------
function refresh(){if(hour!=null&&M&&(hour<chartRange()[0]||hour>chartRange()[1]))hour=null;drawField();sensorGeo();renderPanel()}
getModel();getSensors();
setInterval(getSensors,5*60e3);       // sensors: every 5 minutes
setInterval(getModel,30*60e3);        // model: CAMS runs once a day; re-read every half hour so the "now" hour moves on
setInterval(()=>{if(cardSite)openCard(cardSite)},60e3);
})();
