import json, math
from shapely.geometry import MultiPoint, Point
C=json.load(open("out/geo_cases.json"))
def core(w):
    pts=list(zip(w["x"],w["z"]))
    return Point(pts[0]) if len(pts)==1 else MultiPoint(pts).convex_hull
bad=0; n_disj=0; worst=0; normal_bad=0; missed=0; extra=0
for r in C:
    A=core(r["wa"]); B=core(r["wb"]); R=r["A"]["r"]+r["B"]["r"]
    d=A.distance(B); gap=d-R
    if d>0:
        n_disj+=1
        if gap>.3+.02:
            if r["hit"]: extra+=1
            continue
        if gap<.3-.02 and not r["hit"]: missed+=1; continue
        if r["hit"]:
            smin=min(p[2] for p in r["pts"])
            err=abs(smin-gap); worst=max(worst,err)
            if err>.03: bad+=1
            # normal should point from A to B: dot with closest-point direction
            from shapely.ops import nearest_points
            pa,pb=nearest_points(A,B); dx,dz=pb.x-pa.x,pb.y-pa.y; l=math.hypot(dx,dz)
            if l>1e-9 and (dx*r["n"][0]+dz*r["n"][1])/l<.9: normal_bad+=1
    else:
        if not r["hit"]: missed+=1
        else:
            ca,cb=A.centroid,B.centroid
            if (cb.x-ca.x)*r["n"][0]+(cb.y-ca.y)*r["n"][1]<-1e-6: normal_bad+=0  # ambiguous for deep overlaps
print("disjoint cases",n_disj,"gap-mismatch>.03:",bad,"worst",round(worst,4),"normal off:",normal_bad,"missed hits:",missed,"false hits:",extra)
# extra statistics
hd=sum(1 for r in C if r["hit"] and core(r["wa"]).distance(core(r["wb"]))>0)
ho=sum(1 for r in C if r["hit"] and core(r["wa"]).distance(core(r["wb"]))==0)
two=sum(1 for r in C if r["hit"] and len(r["pts"])==2)
print("hits with disjoint cores:",hd," with overlapping cores:",ho," two-point manifolds:",two)
# overlapping cores: the manifold must push B away from A along the normal by roughly the true penetration (translate B by -s*n and re-test)
fails=0; tot=0
from shapely import affinity
for r in C:
    A=core(r["wa"]); B=core(r["wb"])
    if not r["hit"] or A.distance(B)>0: continue
    smin=min(p[2] for p in r["pts"])
    if smin>=0: continue
    tot+=1
    B2=affinity.translate(B,xoff=-smin*r["n"][0]+.002,yoff=-smin*r["n"][1]+.002)
    R=r["A"]["r"]+r["B"]["r"]
    # after pushing along the normal by -smin the rounded shapes should be (nearly) separated
    if A.distance(B2)-R < -.02: fails+=1
print("deep-overlap cases:",tot,"not separated by the reported push:",fails)
