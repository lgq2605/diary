import json, math, sys
from shapely.geometry import Polygon, Point, MultiPoint, box
from shapely import affinity
import os
SC=json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)),"scene.json")))
BOD=SC["bodies"]; ST=SC["st"]
KIND={b["i"]:b["kind"] for b in BOD}

def hull_poly(i, x, z, a, scale=1.0):
    b=BOD[i]; ca,sa=math.cos(a),math.sin(a)
    pts=[(x+lx*ca+lz*sa, z-lx*sa+lz*ca) for lx,lz in b["pts"]]
    g=MultiPoint(pts).convex_hull if len(pts)>1 else Point(pts[0])
    return g.buffer(b["r"]*scale, 16)

def rect_poly(cx,cz,yaw,u0,u1,v0,v1):
    cs,sn=math.cos(yaw),math.sin(yaw)
    def w(u,v): return (cx+u*cs+v*sn, cz-u*sn+v*cs)
    return Polygon([w(u0,v0),w(u1,v0),w(u1,v1),w(u0,v1)])

def static_poly(s):
    if "hx" in s: return box(s["x"]-s["hx"],s["z"]-s["hz"],s["x"]+s["hx"],s["z"]+s["hz"])
    return Point(s["x"],s["z"]).buffer(s["r"],48)

STP=[static_poly(s) for s in ST]

def depth(A,B):
    """approx penetration depth of convex-ish polygons A,B: max depth of boundary points of one inside the other"""
    if not A.intersects(B): return 0.0
    inter=A.intersection(B)
    if inter.area<1e-7: return 0.0
    d=0.0
    for P,Q in ((A,B),(B,A)):
        ring=P.exterior.segmentize(.02)
        for x,y in ring.coords:
            pt=Point(x,y)
            if Q.contains(pt): d=max(d,Q.exterior.distance(pt))
    return d

def diary_polys(d, thin, lock=(2.1,2.9,-1.3,1.3)):
    cx,cz,yaw=d
    P=[rect_poly(cx,cz,yaw,-2.1,2.1,-2.8,2.8)]
    if not thin: P.append(rect_poly(cx,cz,yaw,*lock))
    return P

def analyze(frames, dtF, label, stride=1, lock=(2.1,2.9,-1.3,1.3), initial_overlap=None, check_pairs=True):
    n=len(frames[0]["b"]); R={"label":label}
    maxDiary=[0]*n; maxStat=[0]*n; maxPair={}; oob=[0]*n
    jumps=[]; 
    dspeed=max(abs(frames[k+1]["d"][1]-frames[k]["d"][1])/dtF for k in range(len(frames)-1))
    for k in range(0,len(frames),stride):
        F=frames[k]
        hs=[hull_poly(i,*F["b"][i][:3]) for i in range(n)]
        for i in range(n):
            thin=KIND[i]=="thin"
            under=F["b"][i][6]>0
            if not under:
                for P in diary_polys(F["d"],thin,lock):
                    maxDiary[i]=max(maxDiary[i],depth(hs[i],P))
            for sp in STP: maxStat[i]=max(maxStat[i],depth(hs[i],sp))
            minz=hs[i].bounds[1]; minx,maxx=hs[i].bounds[0],hs[i].bounds[2]
            oob[i]=max(oob[i],-3.55-minz,minx*-1-9.6,maxx-9.6,0)
        if check_pairs:
            for i in range(n):
                for j in range(i+1,n):
                    if KIND[i]=="thin" and KIND[j]=="thin": continue
                    dd=depth(hs[i],hs[j])
                    if dd>0:
                        key=(i,j); 
                        if initial_overlap is not None and key in initial_overlap and k==0: pass
                        maxPair[key]=max(maxPair.get(key,0),dd)
    # teleports / spikes
    ev=[]
    for k in range(len(frames)-1):
        for i in range(n):
            a=frames[k]["b"][i]; b=frames[k+1]["b"][i]
            ds=math.hypot(b[0]-a[0],b[1]-a[1])/dtF
            da=abs((b[2]-a[2]+math.pi)%(2*math.pi)-math.pi)/dtF
            if ds>dspeed*1.15+.3 or da>14:
                ev.append((round(frames[k]["u"],3),i,KIND[i],round(ds,2),round(da,1)))
    R.update(dspeed=round(dspeed,2),maxDiary=[round(v,3) for v in maxDiary],maxStat=[round(v,3) for v in maxStat],
             maxPair={f"{k[0]}-{k[1]}":round(v,3) for k,v in maxPair.items()},oob=[round(v,3) for v in oob],events=ev[:40],nevents=len(ev))
    return R

