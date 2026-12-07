const DP=require('../../desk-physics.js');
let seed=12345;const rnd=()=>{seed=(seed*1664525+1013904223)%4294967296;return seed/4294967296};
function randShape(){
  const t=rnd(); let pts,r;
  if(t<.2){pts=[[0,0]];r=.1+rnd()*.4}
  else if(t<.5){const L=.6+rnd()*2;pts=[[-L/2,0],[L/2,0]];r=.05+rnd()*.15}
  else {const w=.4+rnd()*1.6,h=.4+rnd()*1.6;pts=[[-w,-h],[w,-h],[w,h],[-w,h]];if(rnd()<.4)pts.push([0,h*1.4]);r=.02+rnd()*.1}
  return {pts,r,x:(rnd()-.5)*5,z:(rnd()-.5)*5,a:rnd()*6.28}
}
const out=[];require('fs').mkdirSync('out',{recursive:true});
for(let k=0;k<4000;k++){
  const A=randShape(),B=randShape();
  const sa=DP.mkShape(DP.hullOf(A.pts),A.r),sb=DP.mkShape(DP.hullOf(B.pts),B.r);
  DP.place(sa,A.x,A.z,A.a);DP.place(sb,B.x,B.z,B.a);
  const margin=.3;
  const hit=DP.collide(sa,sb,margin);
  const rec={A,B,hit};
  if(hit){ const M=DP._MF; rec.n=[M.nx,M.nz]; rec.pts=[];for(let q=0;q<M.n;q++)rec.pts.push([M.px[q],M.pz[q],M.s[q]])}
  rec.wa={x:sa.x.slice(),z:sa.z.slice()}; rec.wb={x:sb.x.slice(),z:sb.z.slice()};
  out.push(rec);
}
require('fs').writeFileSync('out/geo_cases.json',JSON.stringify(out));
console.log('cases',out.length,'hits',out.filter(r=>r.hit).length);
