# 离线模型预览器（软件光栅化，平面着色；只用于检查构图、比例、剪影、穿插，不代表游戏内真实画质）
import json
# 第一人称持枪画面离线预览渲染器（软件光栅化，numpy）
# 用法: render_vm(spec, "rifle", out=路径, pos=..., rot=...)；与游戏使用同一份 gunspec.json
import numpy as np, json, math
from PIL import Image, ImageDraw

def hex2rgb(h): h=h.lstrip('#'); return np.array([int(h[i:i+2],16)/255 for i in (0,2,4)])
def srgb2lin(c): return np.where(c<=0.04045,c/12.92,((c+0.055)/1.055)**2.4)
def lin2srgb(c): c=np.clip(c,0,1); return np.where(c<=0.0031308,c*12.92,1.055*c**(1/2.4)-0.055)
def eul(e):
    x,y,z=[math.radians(v) for v in e]
    Rx=np.array([[1,0,0],[0,math.cos(x),-math.sin(x)],[0,math.sin(x),math.cos(x)]])
    Ry=np.array([[math.cos(y),0,math.sin(y)],[0,1,0],[-math.sin(y),0,math.cos(y)]])
    Rz=np.array([[math.cos(z),-math.sin(z),0],[math.sin(z),math.cos(z),0],[0,0,1]])
    return Rx@Ry@Rz   # 与 three.js Euler 'XYZ' 一致

def box_tris(s):
    w,h,d=[v/2 for v in s]
    V=np.array([[x,y,z] for x in(-w,w) for y in(-h,h) for z in(-d,d)])
    F=[(0,1,3,2),(4,6,7,5),(0,4,5,1),(2,3,7,6),(0,2,6,4),(1,5,7,3)]
    T=[]
    for a,b,c,dd in F: T+= [(V[a],V[b],V[c]),(V[a],V[c],V[dd])]
    return T

def rbox_tris(s,r):
    # 圆角盒：用平移后的球面拼接（与 RoundedBoxGeometry 外形接近）
    w,h,d=[v/2 for v in s]; r=min(r,w,h,d)
    nu,nv=24,12; T=[]
    def pt(i,j):
        th=2*math.pi*i/nu; ph=math.pi*j/nv-math.pi/2
        n=np.array([math.cos(ph)*math.cos(th),math.sin(ph),math.cos(ph)*math.sin(th)])
        core=np.sign(n)*np.array([w-r,h-r,d-r])
        return core+n*r
    for i in range(nu):
        for j in range(nv):
            a=pt(i,j);b=pt(i+1,j);c=pt(i+1,j+1);dd=pt(i,j+1)
            T+=[(a,c,b),(a,dd,c)]
    T+=box_tris([2*w-0.0005,2*h-0.0005,2*d-0.0005]) if r<0.004 else []
    # 填充核心（避免近似缝隙）
    T+=box_tris([2*w,2*(h-r),2*(d-r)])+box_tris([2*(w-r),2*h,2*(d-r)])+box_tris([2*(w-r),2*(h-r),2*d])
    return T

def cyl_tris(rt,rb,h,n=24):
    T=[]
    p=lambda r,a,y: np.array([r*math.sin(a),y,r*math.cos(a)])
    for i in range(n):
        a0=2*math.pi*i/n;a1=2*math.pi*(i+1)/n
        T+=[(p(rb,a0,-h/2),p(rb,a1,-h/2),p(rt,a1,h/2)),(p(rb,a0,-h/2),p(rt,a1,h/2),p(rt,a0,h/2))]
        T+=[(np.array([0,h/2,0]),p(rt,a0,h/2),p(rt,a1,h/2)),(np.array([0,-h/2,0]),p(rb,a1,-h/2),p(rb,a0,-h/2))]
    return T

def sph_tris(r,c=(0,0,0),nu=14,nv=8):
    T=[];c=np.array(c,dtype=float)
    def pt(i,j):
        th=2*math.pi*i/nu;ph=math.pi*j/nv-math.pi/2
        return c+r*np.array([math.cos(ph)*math.cos(th),math.sin(ph),math.cos(ph)*math.sin(th)])
    for i in range(nu):
        for j in range(nv):
            T+=[(pt(i,j),pt(i+1,j+1),pt(i+1,j)),(pt(i,j),pt(i,j+1),pt(i+1,j+1))]
    return T

def part_tris(pt):
    t=pt["t"]
    if t=="limb":
        a=np.array(pt["a"],float);b=np.array(pt["b"],float);r=pt["r"];L=np.linalg.norm(b-a)
        T=cyl_tris(r,r,L,16)
        y=(b-a)/L; tmp=np.array([1,0,0]) if abs(y[0])<0.9 else np.array([0,0,1])
        x=np.cross(y,tmp);x/=np.linalg.norm(x);z=np.cross(x,y)
        M=np.stack([x,y,z],1); c=(a+b)/2
        T=[tuple(M@v+c for v in tri) for tri in T]
        return T+sph_tris(r,a)+sph_tris(r,b)
    if t=="bx": T=box_tris(pt["s"])
    elif t=="rb": T=rbox_tris(pt["s"],pt.get("r",0.01))
    elif t=="cy": s=pt["s"]; T=cyl_tris(s[0],s[1],s[2])
    elif t=="sp": T=sph_tris(pt["s"][0],(0,0,0),18,12)
    elif t=="tor":
        R_,r_=pt["s"]; T=[]; nu,nv=28,8
        def tp(i,j):
            u=2*math.pi*i/nu; v=2*math.pi*j/nv
            return np.array([(R_+r_*math.cos(v))*math.cos(u),(R_+r_*math.cos(v))*math.sin(u),r_*math.sin(v)])
        for i in range(nu):
            for j in range(nv): T+=[(tp(i,j),tp(i+1,j),tp(i+1,j+1)),(tp(i,j),tp(i+1,j+1),tp(i,j+1))]
    else: return []
    R=eul(pt.get("e",[0,0,0]));p=np.array(pt["p"],float)
    return [tuple(R@v+p for v in tri) for tri in T]

def bg(H,W):
    yy=np.linspace(1,-1,H)[:,None,None]*np.ones((1,W,1))
    top=srgb2lin(hex2rgb("#3f8fdc")); hor=srgb2lin(hex2rgb("#d4ebff")); gr=srgb2lin(hex2rgb("#b9a58a"))
    t=np.clip(yy*2.2,0,1)
    sky=top*t+hor*(1-t)
    g=gr*(0.55+0.45*np.clip(1+yy,0,1))
    return np.where(yy>-0.02,sky,g)

def render_vm(spec, wname, pos=None, rot=None, W=1280, H=720, out="x.png", label=None, mats=None):
    g=spec[wname]; mats=mats or spec["materials"]
    pos=np.array(pos if pos is not None else g["hip"],float); Rg=eul(rot if rot is not None else g["rot"])
    f=1/math.tan(math.radians(spec["vmFov"])/2); asp=W/H
    img=bg(H,W).astype(float); zb=np.full((H,W),np.inf)
    L=np.array([-0.35,0.8,0.45]);L/=np.linalg.norm(L)
    L2=np.array([0.75,0.15,-0.6]);L2/=np.linalg.norm(L2)
    for pt in g["parts"]:
        m=mats[pt["m"]]; base=srgb2lin(hex2rgb(m["c"]))
        for tri in part_tris(pt):
            v=np.array([Rg@p+pos for p in tri])
            if (v[:,2]>-0.012).any(): continue
            n=np.cross(v[1]-v[0],v[2]-v[0]); nn=np.linalg.norm(n)
            if nn<1e-12: continue
            n/=nn
            if np.dot(n,v.mean(0))>0: n=-n
            V=-v.mean(0);V/=np.linalg.norm(V)
            diff=max(np.dot(n,L),0); rim=max(np.dot(n,L2),0)*0.35
            Hh=(L+V);Hh/=np.linalg.norm(Hh); shin=min(2/max(m["r"],0.05)**2,400)
            sp=(max(np.dot(n,Hh),0)**shin)*(0.04+0.96*m["m"])*(1.2-m["r"])*2.0
            fres=(1-max(np.dot(n,V),0))**4*0.25
            amb=0.30+0.12*n[1]
            col=base*(1-m["m"]*0.6)*(diff*1.6+amb+rim)+sp*(base*m["m"]+(1-m["m"]))+fres+base*m["m"]*0.3
            if "e" in m: col=srgb2lin(hex2rgb(m["e"]))*1.6
            sx=(v[:,0]/-v[:,2])*f/asp; sy=(v[:,1]/-v[:,2])*f
            px=(sx+1)*W/2; py=(1-sy)*H/2
            x0=int(np.clip(np.floor(px.min()),0,W));x1=int(np.clip(np.ceil(px.max()),0,W))
            y0=int(np.clip(np.floor(py.min()),0,H));y1=int(np.clip(np.ceil(py.max()),0,H))
            if x1<=x0 or y1<=y0: continue
            X,Y=np.meshgrid(np.arange(x0,x1)+0.5,np.arange(y0,y1)+0.5)
            d=(py[1]-py[2])*(px[0]-px[2])+(px[2]-px[1])*(py[0]-py[2])
            if abs(d)<1e-9: continue
            w0=((py[1]-py[2])*(X-px[2])+(px[2]-px[1])*(Y-py[2]))/d
            w1=((py[2]-py[0])*(X-px[2])+(px[0]-px[2])*(Y-py[2]))/d
            w2=1-w0-w1
            msk=(w0>=0)&(w1>=0)&(w2>=0)
            if not msk.any(): continue
            iz=w0/-v[0,2]+w1/-v[1,2]+w2/-v[2,2]; z=1/np.maximum(iz,1e-9)
            sub=zb[y0:y1,x0:x1]; upd=msk&(z<sub)
            im=img[y0:y1,x0:x1]
            if "o" in m:
                im[upd]=im[upd]*(1-m["o"]*2)+col*m["o"]*2; continue
            sub[upd]=z[upd]; im[upd]=col
    out_img=(lin2srgb(img/(1+img*0.12))*255).astype(np.uint8)
    im=Image.fromarray(out_img); dr=ImageDraw.Draw(im); cx,cy=W//2,H//2
    dr.ellipse([cx-4,cy-4,cx+4,cy+4],outline=(255,255,255),width=2)
    if label: dr.text((16,12),label,fill=(255,255,255))
    im.save(out); return out


# ---------------- 命令行入口 ----------------
# 用法：python tools/model_preview.py <模型名> <输出.png> [--pos x y z] [--rot rx ry rz] [--size W H]
#   模型名：rifle / pistol / shotgun / railgun（持枪视角）或 bot / shield / drone / turret（展示视角）
# 依赖：pip install numpy pillow
ENEMY_MATS = {"paint": {"c": "#ece8df", "m": 0.05, "r": 0.38}, "accent": {"c": "#d8382f", "m": 0.1, "r": 0.45}, "dark": {"c": "#2c3038", "m": 0.55, "r": 0.42},
              "metal": {"c": "#a0a8b2", "m": 0.9, "r": 0.3}, "glow": {"c": "#ff5a2a", "m": 0, "r": 0.4, "e": "#ff5a2a", "ei": 3.5},
              "visor": {"c": "#ff4a2a", "m": 0, "r": 0.4, "e": "#ff4a2a", "ei": 4}, "core": {"c": "#ffb02a", "m": 0, "r": 0.4, "e": "#ffb02a", "ei": 4}}
TURRET_MATS = {"paint": {"c": "#eef1f4", "m": 0.05, "r": 0.35}, "accent": {"c": "#ff7a1a", "m": 0.1, "r": 0.4}, "dark": {"c": "#2a3039", "m": 0.4, "r": 0.45},
               "metal": {"c": "#a2abb6", "m": 0.9, "r": 0.28}, "glow": {"c": "#58f3ff", "m": 0, "r": 0.4, "e": "#58f3ff", "ei": 4}}
if __name__ == "__main__":
    import sys, os, copy, argparse
    ap = argparse.ArgumentParser(); ap.add_argument("model"); ap.add_argument("out")
    ap.add_argument("--pos", nargs=3, type=float); ap.add_argument("--rot", nargs=3, type=float); ap.add_argument("--size", nargs=2, type=int, default=[1280, 720])
    a = ap.parse_args()
    spec = json.load(open(os.path.join(os.path.dirname(__file__), "..", "src", "data", "models.json"), encoding="utf-8"))
    for m in spec["materials"].values():
        if m.get("ei", 1) == 0: m.pop("e", None)
    mats = None; pos = a.pos; rot = a.rot
    if a.model in ("bot", "shield", "drone"):
        mats = copy.deepcopy(ENEMY_MATS)
        if a.model == "shield": mats["paint"]["c"] = "#717983"
        pos = pos or ([0, -1.2, -4.0] if a.model != "drone" else [0, 0, -1.6]); rot = rot or [0, 200, 0]
    elif a.model == "turret":
        mats = TURRET_MATS; pos = pos or [0, 0, -1.9]; rot = rot or [0, 200, 0]
    render_vm(spec, a.model, pos=pos, rot=rot, W=a.size[0], H=a.size[1], out=a.out, label=a.model, mats=mats)
    print("saved", a.out)
