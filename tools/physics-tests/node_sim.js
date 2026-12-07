const DP=require('../../desk-physics.js');
const SC=require('/home/claude/scene.json');
function makeSim(opt={}){
  const startZ=opt.startZ||7.863513513513514;
  const bodies=SC.bodies.map(b=>({thin:b.thin?1:0,pen:b.pen?1:0,x:b.x,z:b.z,a:b.a,vx:0,vz:0,w:0,pts:b.pts,r:b.r,m:b.m,mu:b.mu,mw:b.mw,I:b.I,y:b.y,i:b.i}));
  if(opt.over) for(const [i,o] of Object.entries(opt.over)) Object.assign(bodies[i],o);
  const keep=opt.keep; const act=keep?bodies.filter(b=>keep.includes(b.i)):bodies;
  if(keep) bodies.forEach(b=>{if(!keep.includes(b.i)){b.x=-8.6+(b.i%3)*.9;b.z=6+Math.floor(b.i/3)*1.2;b.a=0}});
  const sz=startZ; 
  const pose=u=>{const T1=2.8,S0=sz-.4,v0=2*S0/T1;const s=u<T1?v0*u-.5*(v0/T1)*u*u:S0,tn=Math.min(u/T1,1),e=u>T1?u-T1:0;
    return{x:1.2+.22*(1-tn)*Math.sin(1.9*u+.5)-.1*(1-tn),z:sz-s,yaw:.1*(1-tn)*Math.sin(2.4*u)*(1-tn*.3)+.012*Math.exp(-e*3)*Math.sin(e*7)}};
  const D={x:0,z:99,yaw:0,vx:0,vz:0,w:0};
  const impacts=[];
  const eng=DP.create({bodies,statics:SC.st,pose,D,walls:[{nx:0,nz:1,d:-3.55},{nx:-1,nz:0,d:-9.6},{nx:1,nz:0,d:-9.6}],
    diary:{hu:2.1,hv:2.8,lock:{u0:2.1,u1:2.6,hv:.87}},onImpact:(k,j)=>impacts.push([k,j]),gravity:opt.gravity});
  const frames=[];
  function run(fps,dur,jitter,times){if(times){for(const u of times){eng.advance(u);frames.push({u,d:[D.x,D.z,D.yaw],b:bodies.map(b=>[b.x,b.z,b.a,b.vx,b.vz,b.w,b.ride?1:0])})}return frames}
    const dt=1/fps;let u=0,seed=3;const rnd=()=>{seed=(seed*1664525+1013904223)%4294967296;return seed/4294967296};
    for(;u<=dur+1e-9;){eng.advance(u);frames.push({u,d:[D.x,D.z,D.yaw],b:bodies.map(b=>[b.x,b.z,b.a,b.vx,b.vz,b.w,b.ride?1:0])});u+=jitter?dt*(.5+rnd()):dt}
    return frames}
  return{bodies,eng,D,run,frames,pose,impacts};
}
module.exports={makeSim};
if(require.main===module){
  const keep=process.argv[2]?process.argv[2].split(',').map(Number):null;
  const S=makeSim({keep});const fr=S.run(60,3.5);
  for(let k=0;k<fr.length;k+=6){const f=fr[k];console.log('u='+f.u.toFixed(2),'dz='+f.d[1].toFixed(2),(keep||[...S.bodies.keys()]).map(i=>{const s=f.b[i];return `b${i}:(${s[0].toFixed(2)},${s[1].toFixed(2)},a=${s[2].toFixed(2)}) v=(${s[3].toFixed(2)},${s[4].toFixed(2)}) r${s[6]}`}).join('  '))}
}
