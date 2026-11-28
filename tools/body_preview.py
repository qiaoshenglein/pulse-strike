# 英雄体型差异离线预览(体型剪影对比图,软件光栅化,不代表游戏内画质)
# 配套 src/heroes/defs.ts 的 build 字段 + src/heroes/avatar.ts 的 applyBuildScale()。
# 改了 defs.ts 的 build 数值或 avatar.ts 的缩放逻辑,记得同步这里的 BUILDS 字典与 bone_scale()。
#
# 用法:python tools/body_preview.py [输出目录]  (默认 tools/reports/body_preview/)
#   输出:body_front.png(正视四人对比)、body_side.png(侧视四人对比)
# 依赖:pip install numpy pillow
import json, math, os, sys
import numpy as np
from PIL import Image, ImageDraw

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
M = json.load(open(os.path.join(ROOT, "src", "data", "models.json"), encoding="utf-8"))
RIG = M["heroRig"]
BONES = RIG["bones"]
BIND = {b: np.array(BONES[b]["p"], dtype=float) for b in BONES}
PARENT = {b: BONES[b]["parent"] for b in BONES}
KIT_OF = {"spark": "hero_spark", "anvil": "hero_anvil", "raven": "hero_raven", "egret": "hero_egret"}

# 必须与 src/heroes/defs.ts 里各英雄的 build 字段保持一致
BUILDS = {
    "spark": dict(size=1.00, chestY=1.00, chestZ=1.00, hipX=1.00, hipZ=1.00, armX=0.96, armZ=0.96, legX=0.97, legZ=0.97, head=1.00),
    "anvil": dict(size=1.13, chestY=1.04, chestZ=1.28, hipX=1.22, hipZ=1.18, armX=1.40, armZ=1.34, legX=1.28, legZ=1.24, head=1.08),
    "raven": dict(size=1.07, chestY=0.98, chestZ=0.86, hipX=0.86, hipZ=0.84, armX=0.82, armZ=0.80, legX=0.83, legZ=0.80, head=0.95),
    "egret": dict(size=0.90, chestY=0.97, chestZ=0.90, hipX=0.92, hipZ=0.89, armX=0.80, armZ=0.78, legX=0.87, legZ=0.84, head=1.07),
}
NAMES = {"spark": "Spark 火花", "anvil": "Anvil 铁砧", "raven": "Raven 渡鸦", "egret": "Egret 白鹭"}

# ---------------- 三角化(简化版,圆角盒按直角盒画,够用于比例/剪影检查) ----------------
def eul(e):
    x, y, z = [math.radians(v) for v in e]
    Rx = np.array([[1, 0, 0], [0, math.cos(x), -math.sin(x)], [0, math.sin(x), math.cos(x)]])
    Ry = np.array([[math.cos(y), 0, math.sin(y)], [0, 1, 0], [-math.sin(y), 0, math.cos(y)]])
    Rz = np.array([[math.cos(z), -math.sin(z), 0], [math.sin(z), math.cos(z), 0], [0, 0, 1]])
    return Rx @ Ry @ Rz

def box_tris(s):
    w, h, d = [v / 2 for v in s]
    V = np.array([[x, y, z] for x in (-w, w) for y in (-h, h) for z in (-d, d)])
    T = []
    for a, b, c, dd in [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]:
        T += [(V[a], V[b], V[c]), (V[a], V[c], V[dd])]
    return T

def cyl_tris(rt, rb, h, n=10):
    T = []; p = lambda r, a, y: np.array([r * math.sin(a), y, r * math.cos(a)])
    for i in range(n):
        a0 = 2 * math.pi * i / n; a1 = 2 * math.pi * (i + 1) / n
        T += [(p(rb, a0, -h / 2), p(rb, a1, -h / 2), p(rt, a1, h / 2)), (p(rb, a0, -h / 2), p(rt, a1, h / 2), p(rt, a0, h / 2))]
        T += [(np.array([0, h / 2, 0]), p(rt, a0, h / 2), p(rt, a1, h / 2)), (np.array([0, -h / 2, 0]), p(rb, a1, -h / 2), p(rb, a0, -h / 2))]
    return T

def sph_tris(r, c=(0, 0, 0), nu=8, nv=5):
    T = []; c = np.array(c, dtype=float)
    def pt(i, j):
        th = 2 * math.pi * i / nu; ph = math.pi * j / nv - math.pi / 2
        return c + r * np.array([math.cos(ph) * math.cos(th), math.sin(ph), math.cos(ph) * math.sin(th)])
    for i in range(nu):
        for j in range(nv): T += [(pt(i, j), pt(i + 1, j + 1), pt(i + 1, j)), (pt(i, j), pt(i, j + 1), pt(i + 1, j + 1))]
    return T

def limb_tris(a, b, r):
    a = np.array(a, float); b = np.array(b, float); L = np.linalg.norm(b - a)
    if L < 1e-6: return []
    T = cyl_tris(r, r, L, 8); y = (b - a) / L; tmp = np.array([1, 0, 0]) if abs(y[0]) < 0.9 else np.array([0, 0, 1])
    x = np.cross(y, tmp); x /= np.linalg.norm(x); z = np.cross(x, y); Mx = np.stack([x, y, z], 1); c = (a + b) / 2
    return [tuple(Mx @ v + c for v in tri) for tri in T] + sph_tris(r, a, 6, 4) + sph_tris(r, b, 6, 4)

def part_tris(pt):
    t = pt["t"]
    if t == "limb": return limb_tris(pt["a"], pt["b"], pt["r"])
    if t in ("bx", "rb"): T = box_tris(pt["s"])
    elif t == "cy": s = pt["s"]; T = cyl_tris(s[0], s[1], s[2], 10)
    elif t == "sp": T = sph_tris(pt["s"][0])
    else: T = cyl_tris(pt["s"][0], pt["s"][0], pt["s"][1] * 2, 16)  # tor 近似扁圆柱,够用于剪影
    R = eul(pt.get("e", [0, 0, 0])); p = np.array(pt.get("p", [0, 0, 0]))
    return [tuple((R @ v) + p for v in tri) for tri in T]

# ---------------- 体型缩放(与 heroes/avatar.ts 的 applyBuildScale 完全一致) ----------------
def bone_scale(build, bone):
    if bone == "chest": return np.array([1.0, build["chestY"], build["chestZ"]])
    if bone == "hips": return np.array([build["hipX"], 1.0, build["hipZ"]])
    if bone == "head": return np.array([build["head"]] * 3)
    if bone in ("upperArmL", "upperArmR", "foreArmL", "foreArmR"): return np.array([build["armX"], 1.0, build["armZ"]])
    if bone in ("thighL", "thighR", "shinL", "shinR"): return np.array([build["legX"], 1.0, build["legZ"]])
    return np.array([1.0, 1.0, 1.0])

def bone_pivots(build):
    piv = {"root": np.array([0.0, 0, 0])}
    order = ["root", "hips", "spine", "chest", "head", "upperArmL", "foreArmL", "handL", "upperArmR", "foreArmR",
             "handR", "thighL", "shinL", "footL", "thighR", "shinR", "footR"]
    for b in order:
        if b == "root": continue
        p = PARENT[b]; off = BIND[b] - BIND[p]
        piv[b] = piv[p] + bone_scale(build, p) * off
    return piv

def build_hero_tris(hero):
    build = BUILDS[hero]; piv = bone_pivots(build)
    kit = M[KIT_OF[hero]]
    out = []
    for part in RIG["parts"] + kit["parts"]:
        g = part.get("g", "chest")
        s = bone_scale(build, g); bindg = BIND.get(g, np.array([0.0, 0, 0])); pivg = piv.get(g, np.array([0.0, 0, 0]))
        scaled = [tuple(pivg + s * (np.array(v) - bindg) for v in tri) for tri in part_tris(part)]
        out.append((g, scaled, part.get("m", "paint")))
    return out, build["size"]

# ---------------- 渲染(简单光栅化 + 漫反射着色,仅用于比例/剪影检查) ----------------
def render(all_tris, size, axis="front", W=420, H=760, scale_px=330, margin_bottom=40, light=(0.5, 0.75, 0.75)):
    img = Image.new("RGB", (W, H), (30, 32, 38)); draw = ImageDraw.Draw(img)
    ground_y = H - margin_bottom
    draw.line([(0, ground_y), (W, ground_y)], fill=(90, 95, 105), width=1)
    light = np.array(light); light = light / np.linalg.norm(light)
    faces = []
    for g, tris, mat in all_tris:
        for tri in tris:
            v = [np.array(p) * size for p in tri]
            depth = sum(p[2 if axis == "front" else 0] for p in v) / 3
            n = np.cross(v[1] - v[0], v[2] - v[0]); ln = np.linalg.norm(n)
            if ln < 1e-9: continue
            n = n / ln; diff = max(0.0, n.dot(light)); shade = 0.38 + 0.62 * diff
            faces.append((depth, v, shade, mat))
    faces.sort(key=lambda f: -f[0] if axis == "front" else f[0])
    for depth, v, shade, mat in faces:
        pts = []
        for p in v:
            sx = W / 2 + (p[0] if axis == "front" else p[2]) * scale_px
            sy = ground_y - p[1] * scale_px
            pts.append((sx, sy))
        base = (205, 208, 216)
        if mat in ("glow", "visor"): base = (140, 235, 255)
        elif mat == "accent": base = (235, 200, 120)
        c = tuple(min(255, int(b * shade)) for b in base)
        draw.polygon(pts, fill=c, outline=(c[0] // 2, c[1] // 2, c[2] // 2))
    return img

def main():
    out_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "tools", "reports", "body_preview")
    os.makedirs(out_dir, exist_ok=True)
    heroes = ["spark", "anvil", "raven", "egret"]
    data = {h: build_hero_tris(h) for h in heroes}
    for axis, fname in [("front", "body_front.png"), ("side", "body_side.png")]:
        imgs = {h: render(data[h][0], data[h][1], axis=axis) for h in heroes}
        W, H = imgs["spark"].size
        combo = Image.new("RGB", (W * 4, H + 40), (14, 15, 18)); d = ImageDraw.Draw(combo)
        for i, h in enumerate(heroes):
            combo.paste(imgs[h], (i * W, 40)); d.text((i * W + 10, 10), NAMES[h], fill=(235, 235, 235))
        path = os.path.join(out_dir, fname); combo.save(path); print("saved", path)

if __name__ == "__main__":
    main()
