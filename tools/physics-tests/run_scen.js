const {makeSim}=require('./node_sim.js');
const {S}=require('./scenarios.js');
const fs=require('fs');fs.mkdirSync('out',{recursive:true});
function stall(){const t=[];let u=0;while(u<5.5){t.push(u);u+= (Math.abs(u-.3)<.009)?.8:(Math.abs(u-1.6)<.009)?1.5:1/60;
  if(t.length>2000)break;}return t}
for(const f of fs.readdirSync('out').filter(f=>/^scen_.*\.json$/.test(f)))fs.unlinkSync('out/'+f);
S.forEach((sc,n)=>{
  const res={};
  for(const [fps,jit] of [[60,false],[30,false],[15,false],[60,true],[30,true]]){
    const sim=makeSim({keep:sc.keep,over:sc.over});
    res[fps+(jit?'j':'')]=sim.run(fps,5.5,jit,sc.times==='stall'?stall():null);
    if(sc.times==='stall')break;
  }
  fs.writeFileSync('out/scen_'+n+'.json',JSON.stringify({name:sc.name,keep:sc.keep,limit:!!sc.limit,res}));
});
console.log('done');
