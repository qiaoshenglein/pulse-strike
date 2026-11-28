# 模型自动检查：浮空零件 / 判定球覆盖 / 枪口位置 / 英雄弯曲姿势（肘、膝弯 90° 不开缝）
# 用法：python tools/model_check.py            （检查所有模型，输出报告）
# 依赖：numpy；与 tools/model_preview.py 放在同一目录（复用其中的零件三角化函数）
import json, os, sys, math
import numpy as np
sys.path.insert(0, os.path.dirname(__file__))
from model_preview import part_tris   # noqa: E402

ROOT = os.path.join(os.path.dirname(__file__), "..")
TOL = 0.006   # 零件包围盒间距 < 6mm 视为相连

# 敌人判定球（与 src/enemies/*.ts 保持一致；改了源码记得同步这里）
HITS = {
    "bot": [("head", [0, 1.8, 0.01], 0.25), ("torso", [0, 1.30, -0.03], 0.42), ("base", [0, 0.66, 0], 0.30),
            ("torso", [0.5, 1.5, 0], 0.19), ("torso", [-0.5, 1.5, 0], 0.19), ("armR", [0.62, 1.15, 0.38], 0.17), ("armL", [-0.6, 1.04, 0.16], 0.15)],
    "shield": [("head", [0, 1.8, 0.01], 0.25), ("torso", [0, 1.3, -0.03], 0.48), ("base", [0, 0.66, 0], 0.32),
               ("torso", [0.6, 1.5, 0], 0.25), ("torso", [-0.6, 1.5, 0], 0.25), ("armR", [0.74, 1.15, 0.42], 0.19), ("armL", [-0.72, 1.08, 0.22], 0.2),
               ("armL", [-0.76, 1.22, 0.5], 0.24), ("armL", [-0.76, 0.8, 0.5], 0.24), ("torso", [0, 1.35, -0.47], 0.2)],
    "drone": [("body", [0, 0, 0], 0.38), ("body", [0, 0, 0.28], 0.13)],
    "mortar": [("head", [0, 1.8, 0.01], 0.25), ("torso", [0, 1.30, -0.03], 0.42), ("base", [0, 0.66, 0], 0.30), ("torso", [0.5, 1.5, 0], 0.19), ("torso", [-0.5, 1.5, 0], 0.19),
               ("armR", [0.62, 1.15, 0.38], 0.17), ("armL", [-0.6, 1.04, 0.16], 0.15), ("torso", [0, 1.34, -0.4], 0.25), ("torso", [0.3, 1.95, 0.12], 0.17)],
    "phantom": [("head", [0, 1.8, 0.01], 0.25), ("torso", [0, 1.30, -0.03], 0.42), ("base", [0, 0.66, 0], 0.30), ("torso", [0.5, 1.5, 0], 0.19), ("torso", [-0.5, 1.5, 0], 0.19),
                ("armR", [0.61, 1.04, 0.22], 0.15), ("armL", [-0.6, 1.04, 0.16], 0.15)],
    "rocket": [("head", [0, 1.8, 0.01], 0.25), ("torso", [0, 1.30, -0.03], 0.42), ("base", [0, 0.66, 0], 0.30), ("torso", [0.5, 1.5, 0], 0.19), ("torso", [-0.5, 1.5, 0], 0.19),
               ("armR", [0.6, 1.04, 0.16], 0.15), ("armL", [-0.6, 1.04, 0.16], 0.15), ("pod", [0.5, 1.78, 0.12], 0.19), ("pod", [0.5, 1.78, 0.5], 0.18), ("torso", [0, 1.4, -0.43], 0.25)],
    "sovereign": [("core", [0, 7, 0], 1.9), ("hull", [0, 9.75, 0], 1.7), ("hull", [2.035, 9, 1.175], 1.15), ("hull", [0, 9, 2.35], 1.15), ("hull", [-2.035, 9, 1.175], 1.15), ("hull", [-2.035, 9, -1.175], 1.15), ("hull", [0, 9, -2.35], 1.15), ("hull", [2.035, 9, -1.175], 1.15), ("hull", [0, 4.6, 0], 1.6), ("hull", [2.035, 5, 1.175], 1.0), ("hull", [0, 5, 2.35], 1.0), ("hull", [-2.035, 5, 1.175], 1.0), ("hull", [-2.035, 5, -1.175], 1.0), ("hull", [0, 5, -2.35], 1.0), ("hull", [2.035, 5, -1.175], 1.0), ("hull", [3, 7, 0], 0.5), ("hull", [1.5, 7, 2.598], 0.5), ("hull", [-1.5, 7, 2.598], 0.5), ("hull", [-3, 7, 0], 0.5), ("hull", [-1.5, 7, -2.598], 0.5), ("hull", [1.5, 7, -2.598], 0.5), ("hull", [0, 12.6, 0], 0.6), ("hull", [0, 14.3, 0], 0.45), ("ringA", [3.897, 7, 2.25], 1.3), ("ringA", [0, 7, 4.5], 1.3), ("ringA", [-3.897, 7, 2.25], 1.3), ("ringA", [-3.897, 7, -2.25], 1.3), ("ringA", [0, 7, -4.5], 1.3), ("ringA", [3.897, 7, -2.25], 1.3), ("legA", [3.118, 6.85, 1.8], 0.78), ("legA", [4.59, 7.85, 2.65], 0.82), ("legA", [5.716, 8.6, 3.3], 0.9), ("legA", [6.074, 7.268, 3.507], 0.66), ("legA", [6.433, 5.936, 3.714], 0.66), ("legA", [6.791, 4.604, 3.921], 0.66), ("legA", [7.15, 3.272, 4.128], 0.66), ("legA", [7.469, 2.088, 4.312], 0.66), ("legA", [7.794, 0.4, 4.5], 0.72), ("legB", [-3.118, 6.85, 1.8], 0.78), ("legB", [-4.59, 7.85, 2.65], 0.82), ("legB", [-5.716, 8.6, 3.3], 0.9), ("legB", [-6.074, 7.268, 3.507], 0.66), ("legB", [-6.433, 5.936, 3.714], 0.66), ("legB", [-6.791, 4.604, 3.921], 0.66), ("legB", [-7.15, 3.272, 4.128], 0.66), ("legB", [-7.469, 2.088, 4.312], 0.66), ("legB", [-7.794, 0.4, 4.5], 0.72), ("legC", [0, 6.85, -3.6], 0.78), ("legC", [0, 7.85, -5.3], 0.82), ("legC", [0, 8.6, -6.6], 0.9), ("legC", [0, 7.268, -7.014], 0.66), ("legC", [0, 5.936, -7.428], 0.66), ("legC", [0, 4.604, -7.842], 0.66), ("legC", [0, 3.272, -8.256], 0.66), ("legC", [0, 2.088, -8.624], 0.66), ("legC", [0, 0.4, -9], 0.72)],
    "pylon": [("base", [0, 0.45, 0], 1.25), ("base", [0, 1.35, 0], 0.62), ("base", [0, 2.45, 0], 0.6), ("base", [0, 3.55, 0], 0.62), ("top", [0, 4.8, 0], 0.95)],
    "crawler": [("body", [0, 0.44, 0.02], 0.42), ("body", [0, 0.62, -0.06], 0.21)],
    "medic": [("body", [0, 0, 0], 0.38), ("body", [0, 0, 0.28], 0.13)],
    "icebreaker": [("head", [0, 3.6, 0.45], 0.36), ("torso", [-0.5, 2.8, 0.05], 0.66), ("torso", [0.5, 2.8, 0.05], 0.66), ("torso", [0, 2.95, 0.62], 0.42), ("torso", [-1.18, 3.28, 0], 0.44), ("torso", [1.18, 3.28, 0], 0.44), ("hips", [0, 1.9, 0], 0.58), ("legL", [-0.68, 1.42, 0.22], 0.38), ("legL", [-0.7, 0.68, 0.14], 0.34), ("legL", [-0.7, 0.16, 0.12], 0.3), ("legL", [-0.7, 0.14, 0.55], 0.22), ("legR", [0.68, 1.42, 0.22], 0.38), ("legR", [0.7, 0.68, 0.14], 0.34), ("legR", [0.7, 0.16, 0.12], 0.3), ("legR", [0.7, 0.14, 0.55], 0.22), ("torso", [0, 2.85, -0.82], 0.46), ("armL", [-1.05, 2.0, 1.02], 0.6), ("armL", [-1.05, 1.3, 1.16], 0.56), ("armR", [1.25, 2.35, 1.15], 0.34), ("armR", [1.25, 2.45, 0.5], 0.36)],
}

def part_aabb(p):
    T = np.array(part_tris(p)).reshape(-1, 3)
    return T.min(0), T.max(0), T

def components(parts, skip=("glass", "dot", "mglass", "hdot")):   # 全息点、透明罩本来就悬在镜片中 / 罩子里
    """按包围盒相交把零件分成连通块；返回每块的零件下标列表"""
    idx = [i for i, p in enumerate(parts) if p["m"] not in skip]
    boxes = {i: part_aabb(parts[i])[:2] for i in idx}
    parent = {i: i for i in idx}
    def find(a):
        while parent[a] != a: parent[a] = parent[parent[a]]; a = parent[a]
        return a
    for a in idx:
        for b in idx:
            if b <= a: continue
            (amin, amax), (bmin, bmax) = boxes[a], boxes[b]
            if np.all(amin - TOL <= bmax) and np.all(bmin - TOL <= amax): parent[find(a)] = find(b)
    groups = {}
    for i in idx: groups.setdefault(find(i), []).append(i)
    return sorted(groups.values(), key=len, reverse=True)

def surface_samples(parts, density=2500, skip=("glass", "glow", "dot")):
    """按面积均匀采样模型表面（每平方米约 density 个点）"""
    pts = []; rng = np.random.default_rng(1)
    for p in parts:
        if p["m"] in skip: continue
        T = np.array(part_tris(p))
        if not len(T): continue
        area = 0.5 * np.linalg.norm(np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0]), axis=1)
        n = max(8, int(area.sum() * density)); k = rng.choice(len(T), n, p=area / area.sum())
        u = rng.random((n, 2)); m = u.sum(1) > 1; u[m] = 1 - u[m]
        tri = T[k]; pts.append(tri[:, 0] + (tri[:, 1] - tri[:, 0]) * u[:, :1] + (tri[:, 2] - tri[:, 0]) * u[:, 1:])
    return np.concatenate(pts)

def check_hits(name, parts):
    """正面/侧面投影覆盖率：模型表面点沿视线方向投影后，落在任一判定球投影圆内的比例（与玩家看到的轮廓一致）
    空气比例：判定球内的随机点，离模型表面超过 6cm 的比例（越高说明判定球越"虚"）"""
    # 采样密度按模型尺寸缩放：大型 Boss（十几米高）用固定密度会采出上百万个点、撑爆内存
    ext = max(float(np.ptp(np.array([c for _, c, _ in HITS[name]]), axis=0).max()), 2.0)
    S = surface_samples(parts, density=max(80, int(2500 * min(1.0, (3.0 / ext) ** 2))))
    if len(S) > 120000: S = S[np.random.default_rng(3).choice(len(S), 120000, replace=False)]
    C = np.array([c for _, c, _ in HITS[name]]); R = np.array([r for _, _, r in HITS[name]])
    cov = {}
    for view, ax in (("正面", (0, 1)), ("侧面", (2, 1))):
        d = np.linalg.norm(S[:, None, ax] - C[None, :, ax], axis=2)
        cov[view] = (d <= R[None] + 0.01).any(1).mean()
    rng = np.random.default_rng(2); air = []
    from numpy.linalg import norm
    for c, r in zip(C, R):
        q = rng.normal(size=(300, 3)); q = q / norm(q, axis=1, keepdims=True) * (rng.random((300, 1)) ** (1 / 3)) * r + c
        near = S[norm(S - c, axis=1) < r + 0.1]
        if len(near) > 3000: near = near[rng.choice(len(near), 3000, replace=False)]
        if not len(near): air.append(1.0); continue
        dmin = np.min(norm(q[:, None, :] - near[None], axis=2), axis=1)
        air.append(float((dmin > 0.06).mean()))
    return cov, air

# 英雄弯曲姿势检查：把肘 / 膝弯 90°（刚性蒙皮下，子骨骼上的零件绕关节支点整体转动），看零件之间会不会断开（开缝）
BEND = {"肘L": ("foreArmL", ("foreArmL", "handL"), -90), "肘R": ("foreArmR", ("foreArmR", "handR"), -90),
        "膝L": ("shinL", ("shinL", "footL"), 90), "膝R": ("shinR", ("shinR", "footR"), 90)}
def bend_check(rig, parts):
    out = {}
    for joint, (pivot_bone, moving, deg) in BEND.items():
        pv = np.array(rig["bones"][pivot_bone]["p"], float); a = math.radians(deg)
        R = np.array([[1, 0, 0], [0, math.cos(a), -math.sin(a)], [0, math.sin(a), math.cos(a)]])
        boxes = []
        for p in parts:
            T = np.array(part_tris(p)).reshape(-1, 3)
            if p.get("g") in moving: T = (T - pv) @ R.T + pv
            boxes.append((T.min(0), T.max(0)))
        n = len(parts); parent = list(range(n))
        def find(x):
            while parent[x] != x: parent[x] = parent[parent[x]]; x = parent[x]
            return x
        for i in range(n):
            for j in range(i + 1, n):
                (amn, amx), (bmn, bmx) = boxes[i], boxes[j]
                if np.all(amn - TOL <= bmx) and np.all(bmn - TOL <= amx): parent[find(i)] = find(j)
        roots = {}
        for i in range(n): roots.setdefault(find(i), []).append(i)
        groups = sorted(roots.values(), key=len, reverse=True)
        out[joint] = [f"#{i}({parts[i]['t']}/{parts[i]['m']}/{parts[i].get('g', '-')})" for g in groups[1:] for i in g]
    return out

def main():
    spec = json.load(open(os.path.join(ROOT, "src", "data", "models.json"), encoding="utf-8"))
    ok = True
    for name in [k for k, v in spec.items() if isinstance(v, dict) and "parts" in v]:
        if name not in spec: continue
        m = spec[name]; parts = m["parts"]
        if "rig" in m: parts = spec[m["rig"]]["parts"] + parts   # 英雄套件：叠加在统一骨架的内衬上一起检查
        comps = components(parts)
        line = f"[{name}] 零件 {len(parts)}，连通块 {len(comps)}"
        if len(comps) > 1:
            ok = False
            for c in comps[1:]:
                desc = ", ".join(f"#{i}({parts[i]['t']}/{parts[i]['m']}/{parts[i].get('g', '-')})" for i in c[:4])
                line += f"\n    ⚠ 浮空零件块：{desc}{' …' if len(c) > 4 else ''}"
        if "muzzle" in m:
            mz = np.array(m["muzzle"], float); best = 9
            for p in parts:
                mn, mx, _ = part_aabb(p); best = min(best, float(np.linalg.norm(np.maximum(0, np.maximum(mn - mz, mz - mx)))))
            line += f"\n    枪口离最近零件 {best * 1000:.0f}mm" + (" ⚠ 偏远" if best > 0.05 else "")
            if best > 0.05: ok = False
        if "rig" in m:
            bc = bend_check(spec[m["rig"]], parts)
            for joint, gaps in bc.items():
                if gaps: ok = False; line += f"\n    ⚠ {joint} 弯 90° 时断开：" + ", ".join(gaps[:4])
            line += "\n    弯曲姿势检查（肘、膝弯 90°）" + (" 通过" if all(not g for g in bc.values()) else " 有断开")
        if name in HITS:
            cov, air = check_hits(name, parts)
            line += "\n    判定轮廓覆盖 " + " / ".join(f"{k} {v * 100:.0f}%" for k, v in cov.items()) + (" ⚠ 偏低" if min(cov.values()) < 0.85 else "")
            worst = max(range(len(air)), key=lambda i: air[i])
            line += f"，最虚的判定球 #{worst}（{HITS[name][worst][0]}）空气 {air[worst] * 100:.0f}%" + (" ⚠" if air[worst] > 0.5 else "")
            if min(cov.values()) < 0.85: ok = False
        print(line)
    print("\n结果：" + ("全部通过" if ok else "有需要处理的项（见 ⚠）"))
    return 0 if ok else 1

if __name__ == "__main__":
    sys.exit(main())
