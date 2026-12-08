/* Paper tests: things rest ON a sheet (never inside it), a sheet carries what lies on it, nothing jumps.  node paper-tests.js [path-to-engine] */
const DP=require(process.argv[2]||'../../desk-physics.js'),SC=require('./scene.json');
const SM=t=>t*t*(3-2*t),RAMP=.14;
const mk=(over={},opt={})=>{const bodies=SC.bodies.map(b=>{const sheet=b.thin&&b.pts[0][0]===-1.2;return{thin:b.thin?1:0,pen:b.pen?1:0,x:b.x,z:b.z,a:b.a,vx:0,vz:0,w:0,pts:sheet?[[-1.25,-1.75],[1.25,-1.75],[1.25,1.75],[-1.25,1.75],[0,-1.75],[0,1.75],[-1.25,0],[1.25,0],[0,0]]:b.pts,r:b.r,m:b.m,mu:b.mu,mw:b.mw,I:b.I,y:b.y===.04?.022:b.y,i:b.i,stop:b.thin&&!sheet?.015:undefined}});
 for(const [i,o] of Object.entries(over))Object.assign(bodies[i],o);
 if(opt.keep)bodies.forEach(b=>{if(!opt.keep.includes(b.i)){b.x=-8.6+(b.i%3)*.9;b.z=6+Math.floor(b.i/3)*1.2}});
 const D={x:0,z:99,yaw:0,vx:0,vz:0,w:0},pose=opt.pose||(()=>({x:0,z:99,yaw:0}));
 const eng=DP.create({bodies,statics:SC.st,pose,D,walls:[{nx:0,nz:1,d:-3.55},{nx:-1,nz:0,d:-9.6},{nx:1,nz:0,d:-9.6}],diary:{hu:2.1,hv:2.8,lock:{u0:2.1,u1:2.6,hv:.87}}});
 return{bodies,eng,D}};
/* independent surface: highest sheet top under (x,z), same ramp at the edge */
const surf=(bodies,self,px,pz)=>{let h=0;for(const s of bodies){if(!s.thin||s===self)continue;const hx=Math.max(...s.pts.map(p=>Math.abs(p[0])))+s.r,hy=Math.max(...s.pts.map(p=>Math.abs(p[1])))+s.r,c=Math.cos(s.a),n=Math.sin(s.a),dx=px-s.x,dz=pz-s.z,d=Math.min(hx-Math.abs(dx*c-dz*n),hy-Math.abs(dx*n+dz*c));if(d>0)h=Math.max(h,(s.y+(s.stop||.006))*SM(Math.min(1,d/RAMP)))}return h};
const pts=b=>{const c=Math.cos(b.a),n=Math.sin(b.a);return b.pts.map(p=>[b.x+p[0]*c+p[1]*n,b.z-p[0]*n+p[1]*c,p])};
let fail=0;const ck=(ok,msg)=>{if(!ok){fail++;console.log('  FAIL',msg)}};
function sinkDepth(bodies){let w=0;for(const b of bodies){if(b.thin)continue;for(const [x,z,p] of pts(b)){const bottom=b.lift+(b.pen?p[0]*Math.tan(b.pitch||0):0);w=Math.max(w,surf(bodies,b,x,z)-bottom)}}return w}
function run(name,S,steps,dt,fn){const S0=S;let maxSink=0,maxJump=0,prev=S.bodies.map(b=>[b.x,b.z,b.lift||0]);S.eng.settle();
 for(let k=0;k<steps;k++){S.eng.advance((k+1)*dt);S.eng.settle();maxSink=Math.max(maxSink,sinkDepth(S.bodies));
  S.bodies.forEach((b,i)=>{maxJump=Math.max(maxJump,Math.hypot(b.x-prev[i][0],b.z-prev[i][1]));prev[i]=[b.x,b.z,b.lift||0]});if(fn)fn(k)}
 console.log(name,'| max sink into paper',maxSink.toFixed(4),'| max step',maxJump.toFixed(3));ck(maxSink<1e-6,name+': penetration '+maxSink);return{maxSink,maxJump}}
const rel=(a,b)=>[a.x-b.x,a.z-b.z];
const _mk=mk;const mk2=(...a)=>{const S=_mk(...a);if(!S.eng.settle)S.eng.settle=()=>S.bodies.forEach(b=>{b.lift=0;b.pitch=0});return S};
console.log('engine',process.argv[2]||'fixed');
/* 1  pencil placed on a sheet, nothing moving */
{const S=mk2({0:{x:1.5,z:3,a:0},4:{x:1.5,z:3,a:.65}},{keep:[0,4]});S.eng.settle();const sh=S.bodies[0],pen=S.bodies[4];console.log('1 pencil on a sheet: lift',pen.lift.toFixed(3),'sheet top',(sh.y+.006).toFixed(3));ck(pen.lift>=sh.y+.006-1e-6,'pencil sits below the sheet top');ck(sinkDepth(S.bodies)<1e-6,'pencil sinks into sheet')}
/* 2  sheet given a shove with a pencil, an eraser and a sharpener on it: they travel with it */
{const S=mk2({0:{x:1.5,z:3,a:0,vx:-6,vz:-1.5},4:{x:1.5,z:3.3,a:.9},8:{x:.9,z:2.6,a:.2},9:{x:2.0,z:3.5,a:0}},{keep:[0,4,8,9]});const off0=[4,8,9].map(i=>rel(S.bodies[i],S.bodies[0]));
 run('2 loaded sheet shoved',S,240,1/60);const off=[4,8,9].map((i,k)=>rel(S.bodies[i],S.bodies[0]));const drift=off.map((o,k)=>Math.hypot(o[0]-off0[k][0],o[1]-off0[k][1]));console.log('  sheet moved',Math.hypot(S.bodies[0].x-1.5,S.bodies[0].z-3).toFixed(2),'| drift of pencil/eraser/sharpener relative to the sheet',drift.map(d=>d.toFixed(3)).join(' '));ck(drift.every(d=>d<.25),'items did not travel with the sheet')}
/* 3  loaded sheet stops sooner than an empty one (the load presses it onto the desk) */
{const A=mk2({0:{x:1.5,z:3,a:0,vx:-6}},{keep:[0]}),B=mk2({0:{x:1.5,z:3,a:0,vx:-6},4:{x:1.5,z:3,a:.3},8:{x:1.0,z:3.2,a:0},9:{x:2.0,z:2.7,a:0}},{keep:[0,4,8,9]});[A,B].forEach(S=>{for(let k=1;k<=300;k++)S.eng.advance(k/60)});console.log('3 slide distance empty',(1.5-A.bodies[0].x).toFixed(2),'loaded',(1.5-B.bodies[0].x).toFixed(2));ck(B.bodies[0].x>A.bodies[0].x,'loaded sheet should slide less')}
/* 4  pencil kicked along a sheet and off its edge: it lowers back to the desk continuously and stops */
{const S=mk2({0:{x:1.5,z:3,a:0},4:{x:1.5,z:3,a:0,vx:7}},{keep:[0,4]});const lifts=[];run('4 pencil slides off sheet',S,300,1/60,()=>lifts.push(S.bodies[4].lift));const dj=Math.max(...lifts.slice(1).map((l,i)=>Math.abs(l-lifts[i])));console.log('  final lift',S.bodies[4].lift.toFixed(3),'max lift change per frame',dj.toFixed(4));ck(dj<.03,'height jumps');ck(S.bodies[4].lift<1e-6||S.bodies[4].lift>=.02,'floating between')}
/* 5  pencil half over the edge tilts (rests on the paper at one end, the desk at the other) */
{const S=mk2({4:{x:2.1+1.25+.2,z:3,a:.35}},{keep:[0,4]});S.bodies[0].a=0;S.bodies[0].x=1.5;S.bodies[0].z=3;S.bodies[4].a=0;S.bodies[4].x=1.5+1.3;S.bodies[4].z=3;S.eng.settle();console.log('5 pencil across sheet edge: pitch',S.bodies[4].pitch.toFixed(4),'lift',S.bodies[4].lift.toFixed(4));ck(Math.abs(S.bodies[4].pitch)>0&&sinkDepth(S.bodies)<1e-6,'edge case')}
/* 6  two sheets: a sheet on top of another is carried by friction and keeps its order; item on the top sheet sits on the top */
{const S=mk2({0:{x:1.5,z:3,a:0},1:{x:1.5,z:3,a:0},4:{x:1.5,z:3,a:.4}},{keep:[0,1,4]});S.eng.settle();const top=S.bodies[0].y>S.bodies[1].y?S.bodies[0]:S.bodies[1];console.log('6 pencil on a stack: lift',S.bodies[4].lift.toFixed(3),'top sheet',(top.y+.006).toFixed(3));ck(S.bodies[4].lift>=top.y+.006-1e-6,'pencil inside stack')}
/* 7  the real entrance: whole desk, regular and rough frame rates */
for(const [fps,jit] of [[60,0],[30,0],[15,0]]){const sz=7.863513513513514;const pose=u=>{const T1=2.8,S0=sz-.4,v0=2*S0/T1;const s=u<T1?v0*u-.5*(v0/T1)*u*u:S0,tn=Math.min(u/T1,1),e=u>T1?u-T1:0;return{x:1.2+.22*(1-tn)*Math.sin(1.9*u+.5)-.1*(1-tn),z:sz-s,yaw:.1*(1-tn)*Math.sin(2.4*u)*(1-tn*.3)+.012*Math.exp(-e*3)*Math.sin(e*7)}};
 const S=mk2({},{pose});const r=run('7 whole desk @'+fps+'fps',S,Math.round(5.5*fps),1/fps);ck(S.bodies.every(b=>isFinite(b.x)&&isFinite(b.lift)),'NaN');ck(r.maxJump<.7,'teleport '+r.maxJump)}
/* 8  the diary itself pushes a sheet with a pencil and an eraser lying on it (and a second case with a phone on it) */
{const sz=7.863513513513514;const pose=u=>{const T1=2.8,S0=sz-.4,v0=2*S0/T1;const s=u<T1?v0*u-.5*(v0/T1)*u*u:S0,tn=Math.min(u/T1,1),e=u>T1?u-T1:0;return{x:1.2+.22*(1-tn)*Math.sin(1.9*u+.5)-.1*(1-tn),z:sz-s,yaw:.1*(1-tn)*Math.sin(2.4*u)*(1-tn*.3)+.012*Math.exp(-e*3)*Math.sin(e*7)}};
 for(const [label,extra,keep] of [['pencil+eraser',{},[2,4,8]],['pencil+eraser+phone',{13:{x:.7,z:2.1,a:.3}},[2,4,8,13]]]){
  const S=mk2({2:{x:.8,z:2.0,a:.1},4:{x:.8,z:2.2,a:.5},8:{x:.4,z:1.5,a:.2},...extra},{keep,pose});const sh=S.bodies[2],on=keep.slice(1).map(i=>S.bodies[i]);S.eng.settle();const o0=on.map(b=>rel(b,sh)),p0=[sh.x,sh.z];
  let maxOff=0,lf=0,prevL=on.map(b=>b.lift);const r=run('8 diary pushes sheet with '+label,S,330,1/60,()=>{on.forEach((b,i)=>{lf=Math.max(lf,Math.abs(b.lift-prevL[i]));prevL[i]=b.lift})});
  const dr=on.map((b,i)=>{const o=rel(b,sh);return Math.hypot(o[0]-o0[i][0],o[1]-o0[i][1])});
  console.log('  sheet travelled',Math.hypot(sh.x-p0[0],sh.z-p0[1]).toFixed(2),'| drift of items vs sheet',dr.map(d=>d.toFixed(2)).join(' '),'| items still on the sheet:',on.map(b=>b.lift>.001?'yes':'no').join(' '),'| max height change/frame',lf.toFixed(3));ck(lf<.05,'height jump')}}
console.log(fail?fail+' FAILED':'all paper tests passed');process.exit(fail?1:0)
