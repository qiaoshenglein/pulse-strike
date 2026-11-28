# 英雄离线姿势图（软件光栅化，只用于检查比例、剪影、穿插、手够不够得着武器；不代表游戏内画质）
# 与游戏共用 src/data/models.json（heroRig + hero_* 套件 + 武器的 tp 点）；姿势公式是 src/heroes/anim.ts 的 Python 版，改那边记得同步这里
#
# 用法：python tools/hero_preview.py [输出目录]        （默认 tools/reports/hero_preview/）
#   输出：views.png（3 个英雄 × 正 / 侧 / 3/4 / 背）、run.png（跑步 8 帧）、actions.png（换弹、倒地、扶人、投掷、举盾、钩索、跳、落地、抬头、低头）、
#         silhouette.png（30m 外黑色剪影：3 个英雄 + 敌人排一排）
#   同时打印「手够不着武器」检查：每把武器 × 抬头 / 平视 / 低头，左右手离目标的距离（> 2cm 会警告）
# 依赖：pip install numpy pillow
import json, math, os, sys
import numpy as np
from PIL import Image, ImageDraw

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
M = json.load(open(os.path.join(ROOT, "src", "data", "models.json"), encoding="utf-8"))

# ---------------- 三角化（简化版：圆角盒按直角盒画） ----------------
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
    for a, b, c, dd in [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]: T += [(V[a], V[b], V[c]), (V[a], V[c], V[dd])]
    return T
def cyl_tris(rt, rb, h, n=12):
    T = []; p = lambda r, a, y: np.array([r * math.sin(a), y, r * math.cos(a)])
    for i in range(n):
        a0 = 2 * math.pi * i / n; a1 = 2 * math.pi * (i + 1) / n
        T += [(p(rb, a0, -h / 2), p(rb, a1, -h / 2), p(rt, a1, h / 2)), (p(rb, a0, -h / 2), p(rt, a1, h / 2), p(rt, a0, h / 2))]
        T += [(np.array([0, h / 2, 0]), p(rt, a0, h / 2), p(rt, a1, h / 2)), (np.array([0, -h / 2, 0]), p(rb, a1, -h / 2), p(rb, a0, -h / 2))]
    return T
def sph_tris(r, c=(0, 0, 0), nu=10, nv=6):
    T = []; c = np.array(c, dtype=float)
    def pt(i, j):
        th = 2 * math.pi * i / nu; ph = math.pi * j / nv - math.pi / 2
        return c + r * np.array([math.cos(ph) * math.cos(th), math.sin(ph), math.cos(ph) * math.sin(th)])
    for i in range(nu):
        for j in range(nv): T += [(pt(i, j), pt(i + 1, j + 1), pt(i + 1, j)), (pt(i, j), pt(i, j + 1), pt(i + 1, j + 1))]
    return T
def part_tris(pt):
    t = pt["t"]
    if t == "limb":
        a = np.array(pt["a"], float); b = np.array(pt["b"], float); r = pt["r"]; L = np.linalg.norm(b - a)
        T = cyl_tris(r, r, L, 10); y = (b - a) / L; tmp = np.array([1, 0, 0]) if abs(y[0]) < 0.9 else np.array([0, 0, 1])
        x = np.cross(y, tmp); x /= np.linalg.norm(x); z = np.cross(x, y); Mx = np.stack([x, y, z], 1); c = (a + b) / 2
        return [tuple(Mx @ v + c for v in tri) for tri in T] + sph_tris(r, a, 8, 5) + sph_tris(r, b, 8, 5)
    if t in ("bx", "rb"): T = box_tris(pt["s"])
    elif t == "cy": s = pt["s"]; T = cyl_tris(s[0], s[1], s[2], 12)
    elif t == "sp": T = sph_tris(pt["s"][0])
    elif t == "tor":
        R_, r_ = pt["s"]; T = []; nu, nv = 14, 5
        def tp(i, j):
            u = 2 * math.pi * i / nu; v = 2 * math.pi * j / nv
            return np.array([(R_ + r_ * math.cos(v)) * math.cos(u), (R_ + r_ * math.cos(v)) * math.sin(u), r_ * math.sin(v)])
        for i in range(nu):
            for j in range(nv): T += [(tp(i, j), tp(i + 1, j), tp(i + 1, j + 1)), (tp(i, j), tp(i + 1, j + 1), tp(i, j + 1))]
    else: return []
    R = eul(pt.get("e", [0, 0, 0])); p = np.array(pt["p"], float)
    return [tuple(R @ v + p for v in tri) for tri in T]
def hex2lin(h):
    h = h.lstrip("#"); c = np.array([int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]); return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
def lin2srgb(c): c = np.clip(c, 0, 1); return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)

# ---------------- 骨架（与 heroes/rig.ts 一致） ----------------
RIG = M["heroRig"]; BONES = list(RIG["bones"].keys()); PAR = {b: RIG["bones"][b]["parent"] for b in BONES}
P0 = {b: np.array(RIG["bones"][b]["p"], float) for b in BONES}
OFF = {b: (P0[b] - P0[PAR[b]]) if PAR[b] else P0[b].copy() for b in BONES}
ARM_A = float(np.linalg.norm(P0["upperArmL"] - P0["foreArmL"])); ARM_B = float(np.linalg.norm(P0["foreArmL"] - P0["handL"]))
def Rx(a): c, s = math.cos(a), math.sin(a); return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])
def Ry(a): c, s = math.cos(a), math.sin(a); return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
def Rz(a): c, s = math.cos(a), math.sin(a); return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])
def nrm(v): l = np.linalg.norm(v); return v / l if l > 1e-9 else v
def from_dir(d, front):
    y = -nrm(d); z = front - np.dot(front, y) * y
    if np.linalg.norm(z) < 1e-5: z = np.array([0, 0, 1.0]) - y[2] * y
    z = nrm(z); x = np.cross(y, z); return np.stack([x, y, z], 1)
def two_bone(S, T, a, b, pole):
    d = T - S; L = np.linalg.norm(d); u = d / max(L, 1e-6)
    Lc = min(max(L, abs(a - b) + 1e-3), a + b - 1e-3)
    ca = (a * a + Lc * Lc - b * b) / (2 * a * Lc); sa = math.sqrt(max(0, 1 - ca * ca))
    v = pole - np.dot(pole, u) * u; v = nrm(v) if np.linalg.norm(v) > 1e-6 else np.array([0, 0, 1.0])
    return S + u * a * ca + v * a * sa, L - (a + b)

# ---------------- 第三人称武器（与 heroes/rig.ts 的 tpWeapon 一致） ----------------
HAND = {"glove", "pad", "sleeve", "armor", "b_paint", "b_accent"}
def tp_weapon(wid, accent):
    s = M[wid]; tp = s.get("tp", {}); k = tp.get("scale", 0.85); F = np.array([-k, k, -k])
    T = []; C = []; G = []
    for p in s["parts"]:
        if p.get("g") == "lh" or p["m"] in HAND: continue
        tr = part_tris(p)
        if not tr: continue
        arr = np.array(tr)
        if np.ptp(arr.reshape(-1, 3), 0).max() < 0.015: continue
        md = M["materials"][p["m"]]; glow = bool(md.get("e")) and md.get("ei", 1) > 0
        col = md["e"] if glow else (accent if p["m"] == "accent" else md["c"])
        T.append(arr * F); C.append(np.tile(hex2lin(col), (len(arr), 1))); G += [glow] * len(arr)
    pt = lambda a: np.array(a, float) * F if a is not None else None
    return {"tris": np.concatenate(T), "cols": np.concatenate(C), "glow": np.array(G), "grip": pt(tp.get("grip")), "fore": pt(tp.get("fore")),
            "stock": pt(tp.get("stock")), "mag": pt(tp.get("mag", [0, -0.12, 0.06])), "hold": tp.get("hold", "shoulder" if tp.get("stock") else "pistol")}

# ---------------- 姿势（heroes/anim.ts 的 evaluate） ----------------
ONE_HAND = ("throw", "shield", "grapple", "revive", "charge", "downed")
def evaluate(pr, w):
    Lr = {b: np.eye(3) for b in BONES}
    ay = pr.get("aimYaw", 0.0); p = max(-1.2, min(1.2, pr.get("pitch", 0.0))); act = pr.get("act", "")
    ga = pr.get("gait", 0.0); ph = pr.get("phase", 0.0); phi = pr.get("phi", 0.0); air = pr.get("air", 0.0); cr = max(0.0, pr.get("crouch", 0.0))
    hipOff = np.array([0, ga * (-0.03 + 0.035 * math.cos(2 * ph)), 0.0])
    if act == "revive":
        Lr["thighL"] = Rx(-1.35); Lr["shinL"] = Rx(1.45); Lr["footL"] = Rx(-0.1)
        Lr["thighR"] = Rx(0.05); Lr["shinR"] = Rx(1.55); Lr["footR"] = Rx(0.55); hipOff[1] -= 0.46
    elif act == "downed":
        Lr["thighL"] = Ry(0.12) @ Rx(-0.75); Lr["shinL"] = Rx(2.35); Lr["footL"] = Rx(-0.1)
        Lr["thighR"] = Ry(-0.12) @ Rx(-0.75); Lr["shinR"] = Rx(2.35); Lr["footR"] = Rx(-0.1); hipOff[1] -= 0.52
    else:
        for S, off in (("L", 0.0), ("R", math.pi)):
            q = ph + off; sw = 0.55 * ga * math.sin(q); cq = max(0.0, math.cos(q)); kn = ga * (0.12 + (0.45 + 0.6 * ga) * cq)
            th = sw + (0.55 if S == "L" else 0.3) * air + cr * 0.55; kk = kn + (0.9 if S == "L" else 1.25) * air + cr * 1.1
            Lr["thigh" + S] = Ry(phi) @ Rx(-th); Lr["shin" + S] = Rx(kk); Lr["foot" + S] = Rx(th - kk + 0.25 * ga * cq)
        hipOff[1] -= cr * 0.16
    one = act in ONE_HAND
    hip = w["hold"] == "hip"
    stance = (-0.25 if hip else -0.45 if w["stock"] is not None else -0.15) * (0.3 if one else 1)
    T = max(-1.05, min(1.05, ay)) + stance
    lean = 0.1 * ga + {"charge": 0.35, "dash": 0.25, "downed": 0.15}.get(act, 0)
    Lr["spine"] = Ry(0.35 * T) @ Rx(lean - 0.12 * p); Lr["chest"] = Ry(0.65 * T) @ Rx(-0.22 * p)
    G_R = {}; G_p = {}
    def fk(b):
        pa = PAR[b]
        if not pa: G_R[b] = Lr[b]; G_p[b] = OFF[b].copy(); return
        G_R[b] = G_R[pa] @ Lr[b]; G_p[b] = G_p[pa] + G_R[pa] @ (OFF[b] + (hipOff if b == "hips" else 0))
    for b in BONES:
        if b == "head" or b.startswith(("upperArm", "foreArm", "hand")): continue
        fk(b)
    Lr["head"] = G_R["chest"].T @ (Ry(ay) @ Rx(-max(-0.6, min(0.6, 0.75 * p)))); fk("head")
    fk("upperArmL"); fk("upperArmR")
    aim = Ry(ay) @ Rx(-p); C = G_p["chest"]; CQ = G_R["chest"]
    rl = pr.get("reload", -1); rlk = 0 if rl < 0 else min(1, rl / 0.15) * min(1, (1 - rl) / 0.15)
    sw = pr.get("swap", -1); swk = 0 if sw < 0 else math.sin(min(1, sw) * math.pi)
    kick = pr.get("kick", 0.0); low = pr.get("low", 0.0); ads = pr.get("ads", 0.0)
    grip = w["grip"]; fore = w["fore"]; stock = w["stock"]
    if act == "downed": W = aim; O = G_p["upperArmR"] + aim @ np.array([0.04, -0.08, 0.44]) - W @ grip
    elif one: W = Ry(ay * 0.4) @ Rx(0.85); O = C + CQ @ np.array([-0.2, -0.26, 0.2]) - W @ grip
    elif hip:   # 重武器腰间端着：枪身贴近右胯，俯仰只跟一半，枪口略低
        W = Ry(ay) @ Rx(-0.55 * p + 0.06 - kick * 0.06 + 0.9 * swk + 0.4 * low) @ Rz(0.3 * rlk)
        O = C + CQ @ np.array([-0.12, -0.32 + 0.06 * ads, 0.2]) - W @ grip
    else:
        W = aim @ Rx(-kick * 0.12 + 0.9 * swk + 0.5 * low) @ Rz(0.45 * rlk)
        if stock is None:
            mid = (G_p["upperArmL"] + G_p["upperArmR"]) / 2; O = mid + aim @ np.array([-0.04, -0.06, 0.40 - kick * 0.05]) - W @ grip
        else:
            O = C + CQ @ np.array([-0.11 + 0.05 * ads, 0.14 + 0.03 * ads - 0.08 * low, 0.10]) - W @ stock - W @ np.array([0, 0, kick * 0.06])
    reach = {}
    tR = O + W @ grip; E, reach["R"] = two_bone(G_p["upperArmR"], tR, ARM_A, ARM_B, CQ @ np.array([-0.75, -0.6, -0.25]))
    if act == "downed": tL = C + CQ @ np.array([0.3, -0.66, 0.18])
    elif act == "throw":
        k = pr.get("actT", 0.0); a = np.array([0.32, 0.42, -0.2]); b = np.array([0.12, 0.25, 0.55]); c = np.array([0.25, -0.2, 0.35])
        tL = C + CQ @ (a + (b - a) * (k / 0.5) if k < 0.5 else b + (c - b) * ((k - 0.5) / 0.5))
    elif act in ("shield", "charge"): tL = C + CQ @ np.array([0.14, 0.14, 0.52])
    elif act == "grapple": tL = G_p["upperArmL"] + aim @ np.array([0, 0, 0.6])
    elif act == "revive": tL = C + CQ @ np.array([0.12, -0.5, 0.42])
    else:
        tL = O + W @ fore
        if rl >= 0:
            mg = O + W @ w["mag"]; belt = G_p["hips"] + G_R["hips"] @ np.array([0.2, 0.0, 0.05])
            if rl < 0.25: tL = tL + (mg - tL) * (rl / 0.25)
            elif rl < 0.5: tL = mg + (belt - mg) * ((rl - 0.25) / 0.25)
            elif rl < 0.75: tL = belt + (mg - belt) * ((rl - 0.5) / 0.25)
            else: tL = tL + (mg - tL) * (1 - (rl - 0.75) / 0.25)
    EL, reach["L"] = two_bone(G_p["upperArmL"], tL, ARM_A, ARM_B, CQ @ np.array([0.55, -0.8, 0.0]))
    def arm(S, E, Tg, Rh):
        du = nrm(E - G_p["upperArm" + S]); df = nrm(Tg - E)
        Ru = from_dir(du, df); Rf = from_dir(df, -du)
        G_R["upperArm" + S] = Ru; G_R["foreArm" + S] = Rf; G_p["foreArm" + S] = E; G_R["hand" + S] = Rh; G_p["hand" + S] = E + df * ARM_B
    arm("R", E, tR, W)
    if not one: RhL = W @ Rz(-math.pi / 2)
    elif act in ("shield", "charge", "grapple"): RhL = aim @ Rx(-math.pi / 2)
    else: RhL = from_dir(tL - EL, -(EL - G_p["upperArmL"]))
    arm("L", EL, tL, RhL)
    return G_R, G_p, W, O, reach

# ---------------- 渲染 ----------------
def hero_mesh(kit):
    k = M[kit]; cols = dict(k["colors"]); cols.setdefault("slot", k["colors"].get("accent", "#ffffff"))
    T = []; B = []; C = []; G = []
    for p in RIG["parts"] + k["parts"]:
        tr = part_tris(p)
        if not tr: continue
        arr = np.array(tr); T.append(arr); B += [p["g"]] * len(arr)
        C.append(np.tile(hex2lin(cols.get(p["m"], "#ff00ff")), (len(arr), 1))); G += [p["m"] in ("glow", "visor")] * len(arr)
    return np.concatenate(T), np.array(B), np.concatenate(C), np.array(G)
def posed(kit, wid, pr, yaw=0.0, pos=(0, 0, 0)):
    V, B, C, Gw = MESH[kit]; w = WPN[(wid, kit)]
    G_R, G_p, W, O, reach = evaluate(pr, w)
    out = np.empty_like(V); Ryw = Ry(yaw); pos = np.array(pos, float)
    for b in BONES:
        m = B == b
        if m.any(): out[m] = ((V[m] - P0[b]) @ G_R[b].T + G_p[b]) @ Ryw.T + pos
    wv = ((w["tris"] @ W.T) + O) @ Ryw.T + pos
    return np.concatenate([out, wv]), np.concatenate([C, w["cols"]]), np.concatenate([Gw, w["glow"]]), reach
def raster(tris, cols, glow, cam, look, W=300, H=420, fov=30, sil=False, img=None, zb=None):
    f = 1 / math.tan(math.radians(fov) / 2); asp = W / H
    fwd = nrm(np.array(look, float) - np.array(cam, float)); right = nrm(np.cross(fwd, [0, 1, 0])); up = np.cross(right, fwd); Rv = np.stack([right, up, -fwd])
    if img is None: img = np.ones((H, W, 3)) * np.array([0.55, 0.6, 0.66])
    if zb is None: zb = np.full((H, W), np.inf)
    L = nrm(np.array([-0.4, 0.8, 0.45]))
    v = (tris - np.array(cam)) @ Rv.T
    n = np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0]); n /= (np.linalg.norm(n, axis=1) + 1e-12)[:, None]
    n[(n * v.mean(1)).sum(1) > 0] *= -1; shade = np.clip((n @ Rv) @ L, 0, 1) * 1.3 + 0.35 + 0.1 * (n @ Rv)[:, 1]
    for i in range(len(v)):
        vv = v[i]
        if (vv[:, 2] > -0.05).any(): continue
        px = ((vv[:, 0] / -vv[:, 2]) * f / asp + 1) * W / 2; py = (1 - (vv[:, 1] / -vv[:, 2]) * f) * H / 2
        x0 = int(max(0, math.floor(px.min()))); x1 = int(min(W, math.ceil(px.max()))); y0 = int(max(0, math.floor(py.min()))); y1 = int(min(H, math.ceil(py.max())))
        if x1 <= x0 or y1 <= y0: continue
        X, Y = np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5)
        d = (py[1] - py[2]) * (px[0] - px[2]) + (px[2] - px[1]) * (py[0] - py[2])
        if abs(d) < 1e-9: continue
        w0 = ((py[1] - py[2]) * (X - px[2]) + (px[2] - px[1]) * (Y - py[2])) / d; w1 = ((py[2] - py[0]) * (X - px[2]) + (px[0] - px[2]) * (Y - py[2])) / d; w2 = 1 - w0 - w1
        msk = (w0 >= 0) & (w1 >= 0) & (w2 >= 0)
        if not msk.any(): continue
        z = w0 * -vv[0, 2] + w1 * -vv[1, 2] + w2 * -vv[2, 2]
        sub = zb[y0:y1, x0:x1]; upd = msk & (z < sub); sub[upd] = z[upd]
        img[y0:y1, x0:x1][upd] = 0.03 if sil else (cols[i] * 2.2 if glow[i] else cols[i] * shade[i])
    return img, zb
def to_img(img): return Image.fromarray((lin2srgb(img / (1 + img * 0.1)) * 255).astype(np.uint8))
def sheet(items, cols, W, H, out):
    rows = (len(items) + cols - 1) // cols; big = Image.new("RGB", (W * cols, H * rows), (40, 40, 40))
    for i, (img, label) in enumerate(items):
        im = to_img(img); ImageDraw.Draw(im).text((6, 6), label, fill=(255, 255, 255)); big.paste(im, ((i % cols) * W, (i // cols) * H))
    big.save(out); print("saved", out)

# 所有英雄套件（models.json 里 hero_ 开头的）和它们的主武器；所有带 tp 点的武器
MAIN_WEAPON = {"hero_spark": "rifle", "hero_anvil": "minigun", "hero_raven": "railgun", "hero_egret": "tether"}
HEROES = [(k, MAIN_WEAPON.get(k, "rifle")) for k in M if k.startswith("hero_")]
WEAPONS = [k for k, v in M.items() if isinstance(v, dict) and "tp" in v]
MESH = {k: hero_mesh(k) for k, _ in HEROES}
WPN = {(w, k): tp_weapon(w, M[k]["colors"].get("accent", "#ffffff")) for k, _ in HEROES for w in WEAPONS}

def main():
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "tools", "reports", "hero_preview")
    os.makedirs(out, exist_ok=True)
    ok = True
    print("[手够不着武器检查] 左 / 右手离目标的距离（> 0 表示够不着，单位 cm）")
    for w in WEAPONS:
        line = f"  {w:8s}"
        for p in (-0.8, 0.0, 0.8):
            r = evaluate({"pitch": p}, WPN[(w, "hero_spark")])[4]; gap = max(r["L"], r["R"]) * 100
            line += f"  pitch {p:+.1f}: L {r['L'] * 100:+5.1f} R {r['R'] * 100:+5.1f}" + (" ⚠" if gap > 2 else "")
            if gap > 2: ok = False
        print(line)
    items = []
    for k, w in HEROES:
        for nm, cp in [("front", (0, 1.2, 4.2)), ("side", (4.2, 1.2, 0.3)), ("3/4", (-2.6, 1.6, 3.0)), ("back", (0.5, 1.4, -4.2))]:
            t, c, g, _ = posed(k, w, {}); items.append((raster(t, c, g, cp, (0, 0.95, 0.1), 260, 380)[0], f"{M[k]['name']} {nm}"))
    sheet(items, 4, 260, 380, os.path.join(out, "views.png"))
    # 每把武器的第三人称持握（侧面 + 3/4）
    items = []
    for w in WEAPONS:
        k = next((kk for kk, ww in MAIN_WEAPON.items() if ww == w and kk in MESH), "hero_spark")
        for nm, cp in [("side", (3.2, 1.4, 0.4)), ("3/4", (-2.0, 1.6, 2.4))]:
            t, c, g, _ = posed(k, w, {}); items.append((raster(t, c, g, cp, (0, 1.15, 0.2), 240, 300)[0], f"{w} {nm}"))
    sheet(items, 4, 240, 300, os.path.join(out, "weapons_tp.png"))
    items = []
    for i in range(8):
        t, c, g, _ = posed("hero_spark", "rifle", {"gait": 1.0, "phase": i / 8 * 2 * math.pi})
        items.append((raster(t, c, g, (4.2, 1.1, 0.3), (0, 0.9, 0.1), 200, 330)[0], f"run {i}"))
    sheet(items, 8, 200, 330, os.path.join(out, "run.png"))
    items = []
    poses = [("reload 0.3", {"reload": 0.3}), ("reload 0.55", {"reload": 0.55}), ("downed", {"act": "downed"}), ("revive", {"act": "revive"}),
             ("throw 0.3", {"act": "throw", "actT": 0.3}), ("throw 0.7", {"act": "throw", "actT": 0.7}), ("shield", {"act": "shield"}), ("grapple", {"act": "grapple", "pitch": 0.5}),
             ("jump", {"air": 1.0}), ("land", {"crouch": 0.6}), ("aim up", {"pitch": 0.9}), ("aim down", {"pitch": -0.9})]
    for nm, pr in poses:
        k = "hero_anvil" if nm == "shield" else "hero_egret" if nm.startswith("throw") and "hero_egret" in MESH else "hero_spark"
        w = "pistol" if pr.get("act") == "downed" else MAIN_WEAPON.get(k, "rifle")
        t, c, g, _ = posed(k, w, pr); items.append((raster(t, c, g, (-2.8, 1.5, 2.8), (0, 0.85, 0.1), 220, 330)[0], nm))
    sheet(items, 6, 220, 330, os.path.join(out, "actions.png"))
    # 30m 外剪影：英雄是双足人形，敌人是独轮 / 履带 / 悬浮机兵，只看黑影也要分得开
    names = [k for k, _ in HEROES] + ["bot", "shield", "mortar", "rocket", "phantom", "medic"]
    img = None; zb = None; W, H, dist = 1100, 400, 32.0
    xs = (np.arange(len(names)) - (len(names) - 1) / 2) * 1.9
    for x, nm in zip(xs, names):
        if nm.startswith("hero_"): t, c, g, _ = posed(nm, dict(HEROES)[nm], {}, 0.5, (x, 0, 0))
        else:
            t = np.concatenate([np.array(part_tris(p)) for p in M[nm]["parts"] if part_tris(p)]) @ Ry(0.5).T + np.array([x, 0, 0]); c = np.zeros((len(t), 3)); g = np.zeros(len(t), bool)
        img, zb = raster(t, c, g, (0, 1.0, dist), (0, 0.95, 0), W, H, fov=12, sil=True, img=img, zb=zb)
    im = to_img(img); dr = ImageDraw.Draw(im); f = 1 / math.tan(math.radians(6))
    for x, nm in zip(xs, names): dr.text((int((x / dist * f / (W / H) + 1) * W / 2) - 16, H - 30), nm.replace("hero_", ""), fill=(0, 0, 0))
    im.save(os.path.join(out, "silhouette.png")); print("saved", os.path.join(out, "silhouette.png"))
    print("\n结果：" + ("手都够得着" if ok else "有够不着的姿势（见 ⚠）：调整 models.json 里武器的 tp.fore / tp.grip，或 anim.ts 的枪托位置"))
    return 0 if ok else 1

if __name__ == "__main__":
    sys.exit(main())
