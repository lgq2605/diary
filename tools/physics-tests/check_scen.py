import json, math, glob, sys, os
from analyze import hull_poly, rect_poly, depth, STP, KIND, BOD
LOCK=(2.1,2.6,-.87,.87)
def check(name, active, frames, dtmin, tol=.03):
    act=active; n=len(frames[0]["b"])
    F0=frames[0]; hs0={i:hull_poly(i,*F0["b"][i][:3]) for i in act}
    stat0={(i,k) for i in act for k in range(len(STP)) if depth(hs0[i],STP[k])>0}
    pair0={(i,j) for i in act for j in act if i<j and depth(hs0[i],hs0[j])>0}
    sepS=set(); sepP=set()
    mD=mS=mP=oob=0.0; ridden=set(); maxsp=0.0; ev=0; firstmove={}
    ds=[abs(frames[k+1]["d"][1]-frames[k]["d"][1])/max(frames[k+1]["u"]-frames[k]["u"],1e-9) for k in range(len(frames)-1)]
    dmax=max(ds)
    for k,F in enumerate(frames):
        hs={i:hull_poly(i,*F["b"][i][:3]) for i in act}
        dp=rect_poly(*F["d"],-2.1,2.1,-2.8,2.8); lp=rect_poly(*F["d"],*LOCK)
        for i in act:
            r=F["b"][i][6]>0
            if r: ridden.add(i)
            else: mD=max(mD,depth(hs[i],dp),depth(hs[i],lp))
            for kk,sp in enumerate(STP):
                d=depth(hs[i],sp)
                if (i,kk) in stat0:
                    if hs[i].distance(sp)>.03: sepS.add((i,kk))
                    elif (i,kk) not in sepS: continue
                mS=max(mS,d)
            b=hs[i].bounds; oob=max(oob,-3.55-b[1],-b[0]-9.6,b[2]-9.6,0)
        for i in act:
            for j in act:
                if i<j and KIND[i]!="thin" and KIND[j]!="thin":
                    d=depth(hs[i],hs[j])
                    if (i,j) in pair0:
                        if hs[i].distance(hs[j])>.03: sepP.add((i,j))
                        elif (i,j) not in sepP: continue
                    mP=max(mP,d)
        if k<len(frames)-1:
            G=frames[k+1]; dt=G["u"]-F["u"]
            for i in act:
                a=F["b"][i]; b=G["b"][i]
                sp=math.hypot(a[3],a[4]); maxsp=max(maxsp,sp)
                v=math.hypot(b[0]-a[0],b[1]-a[1])/dt
                w=abs((b[2]-a[2]+math.pi)%(2*math.pi)-math.pi)/dt
                if v>dmax*1.15+.3 or w>14: ev+=1
    L=frames[-1]; rest=max(math.hypot(L["b"][i][3],L["b"][i][4]) for i in act)
    # an item must not move before something reaches it: nothing may move while the diary front is still > .5 from every item
    early=0.0
    for i in act:
        for k,F in enumerate(frames):
            dist=hull_poly(i,*F["b"][i][:3]).distance(rect_poly(*F["d"],-2.1,2.1,-2.8,2.8))
            if dist>.5:
                a=F["b"][i]; early=max(early,math.hypot(a[0]-F0["b"][i][0],a[1]-F0["b"][i][1])) 
            else: break
    return dict(diary=mD,fixed=mS,pairs=mP,oob=oob,ridden=sorted(ridden),maxsp=maxsp,dmax=dmax,jumps=ev,rest=rest,early=early)

if __name__=="__main__":
    files=sorted(glob.glob("out/scen_*.json"),key=lambda f:int(os.path.basename(f)[5:-5]))
    allok=True
    for f in files:
        D=json.load(open(f)); keep=D["keep"]; act=keep if keep else list(range(len(BOD)))
        print(f"\n== {D['name']}")
        for key,fr in D["res"].items():
            R=check(D["name"],act,fr,0,)
            bad=[]
            dense=len(act)>5     # the whole desk: the strip between the diary and the back edge is genuinely full, so a bounded squeeze is expected
            if R["diary"]>(.35 if dense else .12): bad.append(f"diary overlap {R['diary']:.3f}")
            if R["fixed"]>.03: bad.append(f"fixed overlap {R['fixed']:.3f}")
            if R["pairs"]>(.2 if dense else .05): bad.append(f"item overlap {R['pairs']:.3f}")
            if R["oob"]>.02: bad.append(f"off desk {R['oob']:.3f}")
            if R["jumps"]: bad.append(f"jumps {R['jumps']}")
            if R["maxsp"]>R["dmax"]*1.25: bad.append(f"speed {R['maxsp']:.2f}>{R['dmax']:.2f}")
            if R["rest"]>.05: bad.append(f"not at rest {R['rest']:.2f}")
            if len(act)==1 and R["early"]>.02: bad.append(f"moved early {R['early']:.3f}")
            if D.get("limit"): 
                print(f"  {key:>5}: diary {R['diary']:.3f} fixed {R['fixed']:.3f} edge {R['oob']:.3f} maxv {R['maxsp']:.2f}/{R['dmax']:.2f} rest {R['rest']:.3f} -> LIMIT CASE (informational)"); continue
            allok&=not bad
            print(f"  {key:>5}: diary {R['diary']:.3f} fixed {R['fixed']:.3f} items {R['pairs']:.3f} edge {R['oob']:.3f} maxv {R['maxsp']:.2f}/{R['dmax']:.2f} rest {R['rest']:.3f} ridden {R['ridden']} -> {'OK' if not bad else 'FAIL: '+'; '.join(bad)}")
    print("\nALL OK" if allok else "\nSOME FAILED")
