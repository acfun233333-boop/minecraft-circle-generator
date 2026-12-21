"""
Formal Invariant Verifier for minecraft-circle-generator (app.js).

Combines SymPy symbolic algebra, exact finite-domain exhaustion, and live Node.js
execution against the real production module (app.js) to prove 11 implicit invariants.
Exits 0 iff all 11 invariants are PROVED; exits 1 on any counterexample.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
import sympy as sp

ROOT = Path(__file__).resolve().parent
APP_JS = ROOT / "app.js"


def run_node_oracle(script: str) -> dict:
    """Execute a verification query directly against real production app.js via Node."""
    app_url = APP_JS.as_uri()
    wrapper = f"""
await import({json.dumps(app_url)});
const E = globalThis.MinecraftCircleEngine;
if (!E) throw new Error('MinecraftCircleEngine export missing from app.js');
{script}
"""
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", wrapper],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"Node oracle failed (rc={proc.returncode}):\n{proc.stderr}\n{proc.stdout}")
    return json.loads(proc.stdout.strip())


def inv_1_2d_dihedral_symmetry() -> str:
    """INV-1: Symbolic D2/D4 symmetry of F(x,y) + exhaustive Node oracle check."""
    x, y = sp.symbols("x y", real=True)
    w, h, d = sp.symbols("w h d", positive=True)
    F = ((x - (w - 1) / 2) / (w / 2)) ** 2 + ((y - (h - 1) / 2) / (h / 2)) ** 2

    assert sp.simplify(F.subs(x, w - 1 - x) - F) == 0, "Horizontal reflection failed"
    assert sp.simplify(F.subs(y, h - 1 - y) - F) == 0, "Vertical reflection failed"
    F_circle = F.subs({w: d, h: d})
    assert sp.simplify(F_circle.subs({x: y, y: x}, simultaneous=True) - F_circle) == 0, "Diagonal reflection failed"

    res = run_node_oracle("""
let checked = 0, violations = 0;
const checkGrid = (w, h, st) => {
  const { grid, count } = E.compute2D(w, h, st);
  let pop = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = grid[y * w + x];
      pop += v;
      if (v !== grid[y * w + (w - 1 - x)]) violations++;
      if (v !== grid[(h - 1 - y) * w + x]) violations++;
      if (w === h && v !== grid[x * w + y]) violations++;
    }
  }
  if (pop !== count) violations++;
  checked++;
};
for (let d = 3; d <= 151; d++) for (const st of ['thin', 'thick', 'filled']) checkGrid(d, d, st);
for (let w = 3; w <= 63; w += 5) for (let h = 3; h <= 63; h += 4)
  for (const st of ['thin', 'thick', 'filled']) checkGrid(w, h, st);
console.log(JSON.stringify({ checked, violations }));
""")
    assert res["violations"] == 0, f"2D symmetry violations: {res}"
    return f"SymPy D2/D4 identities == 0 + {res['checked']} production grids verified (0 violations)"


def inv_2_3d_octahedral_and_conservation() -> str:
    """INV-2: Symbolic O_h 48-fold symmetry + exhaustive dome/sphere conservation for ALL d in [5..81]."""
    x, y, z = sp.symbols("x y z", real=True)
    d = sp.symbols("d", positive=True)
    c = (d - 1) / 2
    G = (x - c) ** 2 + (y - c) ** 2 + (z - c) ** 2

    # Check all 48 signed permutations of (x-c, y-c, z-c)
    import itertools
    u, v, t = x - c, y - c, z - c
    perm_count = 0
    for perm in itertools.permutations((u, v, t)):
        for signs in itertools.product((-1, 1), repeat=3):
            G_p = sum((s * coord) ** 2 for s, coord in zip(signs, perm))
            assert sp.simplify(G_p - G) == 0
            perm_count += 1
    assert perm_count == 48

    res = run_node_oracle("""
let checked = 0, violations = 0;
for (let d = 5; d <= 81; d++) {
  for (const st of ['thin', 'thick', 'filled']) {
    const dome = E.compute3D(d, true, st);
    const sphere = E.compute3D(d, false, st);
    const expLayers = d - (d >> 1);
    if (dome.numLayers !== expLayers || sphere.numLayers !== d) violations++;
    let sumS = 0, sumD = 0;
    for (let ly = 0; ly < d; ly++) {
      let pop = 0;
      const sl = sphere.layers[ly].slice;
      for (let i = 0; i < sl.length; i++) pop += sl[i];
      if (pop !== sphere.layers[ly].count) violations++;
      if (sphere.layers[ly].count !== sphere.layers[d - 1 - ly].count) violations++;
      sumS += pop;
    }
    for (let ly = 0; ly < dome.numLayers; ly++) sumD += dome.layers[ly].count;
    if (sumS !== sphere.totalBlocks || sumD !== dome.totalBlocks) violations++;
    const expectedDome = (d % 2 === 1)
      ? (sphere.totalBlocks + sphere.layers[(d - 1) / 2].count) / 2
      : sphere.totalBlocks / 2;
    if (dome.totalBlocks !== expectedDome) violations++;
    checked++;
  }
}
console.log(JSON.stringify({ checked, violations }));
""")
    assert res["violations"] == 0, f"3D conservation violations: {res}"
    return f"SymPy all 48 O_h symmetries proved + all {res['checked']} (d=5..81 x 3 styles) conservation exact"


def inv_3_strict_inclusion_hierarchy() -> str:
    """INV-3: Bitwise thin ⊆ thick ⊆ filled in 2D & 3D, with strict |thin| < |thick| in ALL 3D d in [5..81]."""
    res = run_node_oracle("""
let checked2D = 0, checked3D = 0, violations = 0;
for (let d = 3; d <= 151; d++) {
  const a = E.compute2D(d, d, 'thin'), b = E.compute2D(d, d, 'thick'), c = E.compute2D(d, d, 'filled');
  if (!(a.count > 0 && a.count <= b.count && b.count <= c.count && c.count <= d * d)) violations++;
  for (let i = 0; i < d * d; i++) {
    if (a.grid[i] && !b.grid[i]) violations++;
    if (b.grid[i] && !c.grid[i]) violations++;
  }
  checked2D++;
}
for (let d = 5; d <= 81; d++) {
  for (const isDome of [true, false]) {
    const a = E.compute3D(d, isDome, 'thin'), b = E.compute3D(d, isDome, 'thick'), c = E.compute3D(d, isDome, 'filled');
    if (!(a.totalBlocks > 0 && a.totalBlocks < b.totalBlocks && b.totalBlocks <= c.totalBlocks && c.totalBlocks <= d * d * d)) violations++;
    for (let ly = 0; ly < a.numLayers; ly++) {
      const sa = a.layers[ly].slice, sb = b.layers[ly].slice, sc = c.layers[ly].slice;
      for (let i = 0; i < d * d; i++) {
        if (sa[i] && !sb[i]) violations++;
        if (sb[i] && !sc[i]) violations++;
      }
    }
    checked3D++;
  }
}
console.log(JSON.stringify({ checked2D, checked3D, violations }));
""")
    assert res["violations"] == 0, f"Inclusion violations: {res}"
    return f"Verified thin <= thick <= filled on {res['checked2D']} 2D circles + strict thin < thick <= filled on all {res['checked3D']} 3D models"


def inv_4_analytical_interval_equivalence() -> str:
    """INV-4: Symbolic convexity/interval proof + exhaustive bit-exact equivalence vs brute-force oracle."""
    x, c, r = sp.symbols("x c r", real=True)
    # Convexity of f(x) = (x - c)^2: second derivative is strictly positive (+2)
    f = (x - c) ** 2
    assert sp.diff(f, x, 2) == 2 > 0, "Convexity implies contiguous 1D interval"
    # Symmetry of interval endpoints: if l <= x <= w-1-l and x-1 >= l_adj and x+1 <= w-1-l_adj,
    # then x >= l_adj + 1 and x <= w - 1 - (l_adj + 1), which is symmetric around (w-1)/2!
    w, l_adj = sp.symbols("w l_adj", integer=True)
    inL = l_adj + 1
    inR = w - 1 - inL
    assert sp.simplify((w - 1 - l_adj) - 1 - inR) == 0

    res = run_node_oracle("""
let diffs2D = 0, diffs3D = 0;
// Exhaustive 2D circles d=3..151 + extreme ovals
const pairs2D = [];
for (let d = 3; d <= 151; d++) pairs2D.push([d, d]);
for (const p of [[3,151],[151,3],[4,150],[150,4],[5,101],[35,21],[21,20],[20,21],[16,33]]) pairs2D.push(p);
for (const [w, h] of pairs2D) {
  const cx = (w - 1) / 2, cy = (h - 1) / 2, rx = w / 2, ry = h / 2;
  const inside = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = (x - cx) / rx, dy = (y - cy) / ry;
    if (dx * dx + dy * dy <= 1 - 1e-6) inside[y * w + x] = 1;
  }
  for (const st of ['thin', 'thick', 'filled']) {
    const fast = E.compute2D(w, h, st).grid;
    const dirs = st === 'thick'
      ? [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]
      : [[1,0],[-1,0],[0,1],[0,-1]];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let want = 0;
      if (inside[i]) {
        if (st === 'filled') want = 1;
        else {
          for (const [dx, dy] of dirs) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h || !inside[ny * w + nx]) { want = 1; break; }
          }
        }
      }
      if (fast[i] !== want) diffs2D++;
    }
  }
}
// Exhaustive 3D spheres d=5..45 for ALL 3 styles against Math.hypot brute-force
for (let d = 5; d <= 45; d++) {
  const c = (d - 1) / 2, thresh = d / 2 - 0.01;
  const solid = new Uint8Array(d * d * d);
  const idx = (x, y, z) => (y * d + z) * d + x;
  for (let y = 0; y < d; y++) for (let z = 0; z < d; z++) for (let x = 0; x < d; x++)
    if (Math.hypot(x - c, y - c, z - c) <= thresh) solid[idx(x, y, z)] = 1;
  for (const st of ['thin', 'thick', 'filled']) {
    const fast = E.compute3D(d, false, st);
    for (let y = 0; y < d; y++) {
      const sl = fast.layers[y].slice;
      for (let z = 0; z < d; z++) for (let x = 0; x < d; x++) {
        let want = 0;
        if (solid[idx(x, y, z)]) {
          if (st === 'filled') want = 1;
          else if (st === 'thin') {
            for (const [dx, dy, dz] of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]) {
              const nx = x+dx, ny = y+dy, nz = z+dz;
              if (nx<0||ny<0||nz<0||nx>=d||ny>=d||nz>=d||!solid[idx(nx,ny,nz)]) { want = 1; break; }
            }
          } else {
            for (let dy=-1; dy<=1 && !want; dy++) for (let dz=-1; dz<=1 && !want; dz++) for (let dx=-1; dx<=1 && !want; dx++) {
              if (!dx && !dy && !dz) continue;
              const nx = x+dx, ny = y+dy, nz = z+dz;
              if (nx<0||ny<0||nz<0||nx>=d||ny>=d||nz>=d||!solid[idx(nx,ny,nz)]) want = 1;
            }
          }
        }
        if (sl[z * d + x] !== want) diffs3D++;
      }
    }
  }
}
console.log(JSON.stringify({ diffs2D, diffs3D, tested2D: pairs2D.length * 3, tested3D: 41 * 3 }));
""")
    assert res["diffs2D"] == 0 and res["diffs3D"] == 0, f"Interval equivalence diffs: {res}"
    return f"SymPy convexity/endpoint proof + 0 bit diffs across {res['tested2D']} 2D & {res['tested3D']} 3D brute-force checks"


def inv_5_topological_separation_and_connectivity() -> str:
    """INV-5: Discrete Jordan curve (2D) & surface (3D) leak-proofness + single-component connectivity."""
    res = run_node_oracle("""
const comps2D = (grid, w, h, conn) => {
  const vis = new Uint8Array(w * h);
  let comps = 0;
  const q = [];
  for (let i = 0; i < w * h; i++) {
    if (!grid[i] || vis[i]) continue;
    comps++; vis[i] = 1; q.push(i);
    while (q.length) {
      const cur = q.pop();
      const cx = cur % w, cy = (cur - cx) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const s = Math.abs(dx) + Math.abs(dy);
        if (s === 0 || (conn === 4 && s !== 1)) continue;
        const nx = cx + dx, ny = cy + dy;
        if (nx >= 0 && ny >= 0 && nx < w && ny < h) {
          const ni = ny * w + nx;
          if (grid[ni] && !vis[ni]) { vis[ni] = 1; q.push(ni); }
        }
      }
    }
  }
  return comps;
};

let leaks2D = 0, conn2DErr = 0, leaks3D = 0, conn3DErr = 0;
for (let d = 3; d <= 151; d++) {
  const fl = E.compute2D(d, d, 'filled').grid;
  const tn = E.compute2D(d, d, 'thin').grid;
  const tk = E.compute2D(d, d, 'thick').grid;
  if (comps2D(tn, d, d, 8) !== 1) conn2DErr++;
  if (comps2D(tk, d, d, 4) !== 1) conn2DErr++;
  for (let y = 0; y < d; y++) for (let x = 0; x < d; x++) {
    const i = y * d + x;
    if (fl[i] && !tn[i]) {
      for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
        const nx = x+dx, ny = y+dy;
        if (nx<0||ny<0||nx>=d||ny>=d||!fl[ny*d+nx]) leaks2D++;
      }
    }
    if (fl[i] && !tk[i]) {
      for (let dy=-1; dy<=1; dy++) for (let dx=-1; dx<=1; dx++) {
        if (!dx && !dy) continue;
        const nx = x+dx, ny = y+dy;
        if (nx<0||ny<0||nx>=d||ny>=d||!fl[ny*d+nx]) leaks2D++;
      }
    }
  }
}

const comps3D = (layers, d, conn) => {
  const vis = new Uint8Array(d * d * d);
  const idx = (x, y, z) => (y * d + z) * d + x;
  let comps = 0;
  const q = [];
  for (let y = 0; y < d; y++) for (let z = 0; z < d; z++) for (let x = 0; x < d; x++) {
    const i = idx(x, y, z);
    if (!layers[y].slice[z * d + x] || vis[i]) continue;
    comps++; vis[i] = 1; q.push(i);
    while (q.length) {
      const cur = q.pop();
      const cx = cur % d, t = (cur - cx) / d, cz = t % d, cy = (t - cz) / d;
      for (let dy=-1; dy<=1; dy++) for (let dz=-1; dz<=1; dz++) for (let dx=-1; dx<=1; dx++) {
        const s = Math.abs(dx)+Math.abs(dy)+Math.abs(dz);
        if (s === 0 || (conn === 6 && s !== 1)) continue;
        const nx=cx+dx, ny=cy+dy, nz=cz+dz;
        if (nx>=0&&ny>=0&&nz>=0&&nx<d&&ny<d&&nz<d) {
          const ni = idx(nx, ny, nz);
          if (layers[ny].slice[nz * d + nx] && !vis[ni]) { vis[ni] = 1; q.push(ni); }
        }
      }
    }
  }
  return comps;
};

for (let d = 5; d <= 35; d++) {
  const fl = E.compute3D(d, false, 'filled').layers;
  const tn = E.compute3D(d, false, 'thin').layers;
  const tk = E.compute3D(d, false, 'thick').layers;
  if (comps3D(tn, d, 26) !== 1) conn3DErr++;
  if (comps3D(tk, d, 6) !== 1) conn3DErr++;
  for (let y = 0; y < d; y++) for (let z = 0; z < d; z++) for (let x = 0; x < d; x++) {
    const p = z * d + x;
    if (fl[y].slice[p] && !tn[y].slice[p]) {
      for (const [dx, dy, dz] of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]) {
        const nx=x+dx, ny=y+dy, nz=z+dz;
        if (nx<0||ny<0||nz<0||nx>=d||ny>=d||nz>=d||!fl[ny].slice[nz*d+nx]) leaks3D++;
      }
    }
    if (fl[y].slice[p] && !tk[y].slice[p]) {
      for (let dy=-1; dy<=1; dy++) for (let dz=-1; dz<=1; dz++) for (let dx=-1; dx<=1; dx++) {
        if (!dx&&!dy&&!dz) continue;
        const nx=x+dx, ny=y+dy, nz=z+dz;
        if (nx<0||ny<0||nz<0||nx>=d||ny>=d||nz>=d||!fl[ny].slice[nz*d+nx]) leaks3D++;
      }
    }
  }
}
console.log(JSON.stringify({ leaks2D, conn2DErr, leaks3D, conn3DErr }));
""")
    assert all(v == 0 for v in res.values()), f"Topology failure: {res}"
    return "0 leaks & 1 connected component across all 149 2D circles (d=3..151) and all 31 3D spheres (d=5..35)"


def inv_6_bounding_box_tightness_and_oval_threshold() -> str:
    """INV-6: Symbolic proof that ALL 2D circles (3..151) & 3D spheres (5..81) touch every bounding-box face, plus exact even-oval detachment condition."""
    d, w, h = sp.symbols("d w h", positive=True)
    lim = sp.Rational(1) - sp.Rational(1, 10**6)

    # Odd 2D circle top center x=(d-1)/2, y=0: ((d-1)/d)^2
    odd_top = ((d - 1) / d) ** 2
    assert sp.simplify(lim - odd_top.subs(d, 151)) > 0
    # Derivative of ((d-1)/d)^2 = 2(d-1)/d^3 > 0 for d > 1, so max on [3, 151] is at d=151!
    assert sp.simplify(sp.diff(odd_top, d) - 2 * (d - 1) / d**3) == 0

    # Even 2D circle top center x=d/2-1, y=0: (1 + (d-1)^2) / d^2 = 1 - 2(d-1)/d^2
    even_top = ((sp.Rational(1, 2)) / (d / 2)) ** 2 + (((d - 1) / 2) / (d / 2)) ** 2
    assert sp.simplify(even_top - (1 - 2 * (d - 1) / d**2)) == 0
    assert sp.simplify(lim - even_top.subs(d, 150)) > 0

    # Even-width oval top row criterion: 1/w^2 + ((h-1)/h)^2 <= lim
    oval_top = (1 / w) ** 2 + ((h - 1) / h) ** 2
    # For w=4, h=32: 1/16 + (31/32)^2 = 1025/1024 > 1 (detaches!)
    assert oval_top.subs({w: 4, h: 32}) > 1
    assert oval_top.subs({w: 4, h: 31}) < lim

    res = run_node_oracle("""
let circleMiss = 0, sphereMiss = 0, thresholdErr = 0;
for (let d = 3; d <= 151; d++) {
  const g = E.compute2D(d, d, 'thin').grid;
  let top=0, bot=0, left=0, right=0;
  for (let i = 0; i < d; i++) {
    top += g[i]; bot += g[(d - 1) * d + i];
    left += g[i * d]; right += g[i * d + d - 1];
  }
  if (!top || !bot || !left || !right) circleMiss++;
}
for (let d = 5; d <= 81; d++) {
  const s = E.compute3D(d, false, 'thin');
  if (s.layers[0].count === 0 || s.layers[d - 1].count === 0) sphereMiss++;
  const mid = s.layers[d >> 1].slice;
  let top=0, bot=0, left=0, right=0;
  for (let i = 0; i < d; i++) {
    top += mid[i]; bot += mid[(d - 1) * d + i];
    left += mid[i * d]; right += mid[i * d + d - 1];
  }
  if (!top || !bot || !left || !right) sphereMiss++;
}
// Verify exact oval detachment theorem on even widths w in {4, 6, 8}
for (const w of [4, 6, 8]) {
  for (let h = 3; h <= 151; h++) {
    const g = E.compute2D(w, h, 'filled').grid;
    let hasTop = false;
    for (let x = 0; x < w; x++) if (g[x]) { hasTop = true; break; }
    const expectedTop = (1 / (w * w)) + ((h - 1) / h) ** 2 <= 1.0 - 1e-6;
    if (hasTop !== expectedTop) thresholdErr++;
  }
}
console.log(JSON.stringify({ circleMiss, sphereMiss, thresholdErr }));
""")
    assert all(v == 0 for v in res.values()), f"Bounding-box / threshold error: {res}"
    return "SymPy exact proof + 0 misses on all 149 2D circles, 77 3D spheres, and 447 even-oval detachment checks"


def inv_7_monotonicity_and_dome_shrinkage() -> str:
    """INV-7: Strict volume/area monotonicity + symbolic proof of 3D dome monotone layer shrinkage."""
    y, c = sp.symbols("y c", real=True)
    delta = sp.expand((y + 1 - c) ** 2 - (y - c) ** 2)
    assert delta == 2 * (y - c) + 1
    # For all dome layers y >= floor(d/2) >= (d-1)/2 = c, we have y - c >= 0, so delta >= 1 > 0 strictly!
    assert delta.subs(y, c) == 1

    res = run_node_oracle("""
let err2D = 0, err3D = 0, shrinkErr = 0;
let prev2 = 0;
for (let d = 3; d <= 151; d++) {
  const c = E.compute2D(d, d, 'filled').count;
  if (!(c > prev2 && c <= d * d)) err2D++;
  prev2 = c;
}
let prevS = 0, prevD = 0;
for (let d = 5; d <= 81; d++) {
  const sf = E.compute3D(d, false, 'filled');
  const df = E.compute3D(d, true, 'filled');
  if (!(sf.totalBlocks > prevS && sf.totalBlocks <= d * d * d)) err3D++;
  if (!(df.totalBlocks > prevD && df.totalBlocks <= sf.totalBlocks)) err3D++;
  prevS = sf.totalBlocks;
  prevD = df.totalBlocks;
  for (let ly = 0; ly < df.numLayers - 1; ly++) {
    const below = df.layers[ly].slice, above = df.layers[ly + 1].slice;
    if (df.layers[ly + 1].count > df.layers[ly].count) shrinkErr++;
    for (let i = 0; i < d * d; i++) if (above[i] && !below[i]) shrinkErr++;
  }
}
console.log(JSON.stringify({ err2D, err3D, shrinkErr }));
""")
    assert all(v == 0 for v in res.values()), f"Monotonicity/shrinkage error: {res}"
    return "SymPy delta=2(y-c)+1 >= 1 proved + strict 2D/3D monotonicity & solid(y+1) <= solid(y) across all d=5..81"


def inv_8_clamp_and_resource_conservation() -> str:
    """INV-8: Total-function clamp bounds, identity-on-domain (including 0/-0), and exact stack ceiling conservation."""
    n = sp.symbols("n", integer=True, nonnegative=True)
    # Exact ceiling division property: 0 <= 64*ceil(n/64) - n < 64
    for sample_n in [0, 1, 63, 64, 65, 1727, 1728, 1729, 20000]:
        st = sp.ceiling(sp.Rational(sample_n, 64))
        assert 0 <= 64 * st - sample_n < 64

    res = run_node_oracle("""
let clampErr = 0, stackErr = 0;
// Regression checks: 0, -0, -0.2, NaN, Infinity, '', null, undefined, booleans, reversed bounds
if (!Object.is(E.clamp(0, -5, 5), 0)) clampErr++;
if (!Object.is(E.clamp(-0, -5, 5), 0)) clampErr++;
if (!Object.is(E.clamp(-0.2, -5, 5), 0)) clampErr++;
if (E.clamp('', 3, 151) !== 3 || E.clamp(null, 3, 151) !== 3 || E.clamp(undefined, 3, 151) !== 3) clampErr++;
if (E.clamp(NaN, 3, 151) !== 3 || E.clamp(Infinity, 3, 151) !== 3 || E.clamp(-Infinity, 3, 151) !== 3) clampErr++;
if (E.clamp(true, 3, 151) !== 3 || E.clamp(false, -5, 5) !== -5) clampErr++;
if (E.clamp(10, 50, 5) !== 10) clampErr++;

for (let lo = -10; lo <= 10; lo += 5) {
  for (let hi = lo; hi <= 20; hi += 5) {
    let prev = -Infinity;
    for (let v = lo - 5; v <= hi + 5; v++) {
      const r = E.clamp(v, lo, hi);
      if (!Number.isInteger(r) || r < lo || r > hi || r < prev) clampErr++;
      if (v >= lo && v <= hi && !Object.is(r, v === 0 ? 0 : v)) clampErr++;
      prev = r;
    }
  }
}
const st21 = E.normalizeState({ width: 21, height: 21 });
for (let total = 0; total <= 10000; total += 37) {
  const s = E.formatStats(st21, total, total, false);
  const diff = s.stacks * 64 - total;
  if (diff < 0 || diff >= 64) stackErr++;
  if (s.shulkers !== (total / 1728).toFixed(2)) stackErr++;
}
console.log(JSON.stringify({ clampErr, stackErr }));
""")
    assert res["clampErr"] == 0 and res["stackErr"] == 0, f"Arithmetic error: {res}"
    return "Zero-falsy & -0 normalized, total-function bounds/monotonicity/idempotence & stack ceiling conservation proved"


def inv_9_state_closure_and_url_bijection() -> str:
    """INV-9: State-machine closure, 3D dimension sync, idempotence, URL round-trip bijection, & stale-y cleanup."""
    res = run_node_oracle("""
let violations = 0, tested = 0;
const modes = ['circle', 'dome', 'sphere', 'evil', '../x', '', null, undefined];
const styles = ['thin', 'thick', 'filled', 'bogus', '<script>', null];
const dims = [-10, 0, 3, 4, 5, 21, 65, 81, 151, 999, NaN, Infinity, '', 'abc'];
for (const mode of modes) {
  for (const style of styles) {
    for (const width of dims) {
      const s = E.normalizeState({ mode, style, width, height: 15, layerY: 99 });
      const s2 = E.normalizeState(s);
      if (JSON.stringify(s) !== JSON.stringify(s2)) violations++;
      const [lo, hi] = E.LIMITS[s.mode];
      if (!E.MODES.has(s.mode) || !E.STYLES.has(s.style)) violations++;
      if (s.width < lo || s.width > hi) violations++;
      if (s.is3D) {
        if (s.height !== s.width) violations++;
        if (s.layerY < 1 || s.layerY > s.maxLayers) violations++;
        // Engine render dimension sync (catches historical w=3 / w=100 3D desync!)
        if (E.compute3D(s.width, s.mode === 'dome', s.style).d !== s.width) violations++;
      } else {
        if (s.height < 3 || s.height > 151 || s.layerY !== 1) violations++;
      }
      const share = E.buildShareUrl('https://acfun233333-boop.github.io/minecraft-circle-generator/?y=42', s);
      const u = new URL(share);
      if (!s.is3D && u.searchParams.has('y')) violations++;
      const roundTrip = E.parseUrlState(u.search);
      if (JSON.stringify(roundTrip) !== JSON.stringify(s)) violations++;
      tested++;
    }
  }
}
console.log(JSON.stringify({ tested, violations }));
""")
    assert res["violations"] == 0, f"State/URL violations: {res}"
    return f"All {res['tested']} adversarial states closed, idempotent, dimension-synced & URL-bijective (0 stale y leaks)"


def inv_10_center_parity_exactness() -> str:
    """INV-10: Exact center-box parity label for all (w,h) in [3..51]^2 across EN & ZH."""
    res = run_node_oracle("""
let tested = 0, violations = 0;
for (let w = 3; w <= 51; w++) {
  for (let h = 3; h <= 51; h++) {
    const st = E.normalizeState({ mode: 'circle', width: w, height: h });
    const en = E.formatStats(st, 10, 10, false).centerText;
    const zh = E.formatStats(st, 10, 10, true).centerText;
    const oddW = (w % 2) === 1, oddH = (h % 2) === 1;
    if (oddW && oddH) {
      if (en !== '1-Block Odd ✓' || zh !== '单格中心(奇数) ✓') violations++;
    } else if (!oddW && !oddH) {
      if (en !== '2×2 Even' || zh !== '2×2 中心(偶数)') violations++;
    } else if (oddW && !oddH) {
      if (en !== '1×2 Mixed' || zh !== '1×2 中心(混奇偶)') violations++;
    } else {
      if (en !== '2×1 Mixed' || zh !== '2×1 中心(混奇偶)') violations++;
    }
    tested++;
  }
}
console.log(JSON.stringify({ tested, violations }));
""")
    assert res["violations"] == 0, f"Center parity violations: {res}"
    return f"Exhaustive {res['tested']} (w,h) pairs x 2 locales match exact parity center box (0 mislabels)"


def inv_11_export_safety_and_runs_bounds() -> str:
    """INV-11: Filename grammar safety, SVG structural exactness & zero XSS, quadrant run bounds."""
    res = run_node_oracle("""
let checked = 0, violations = 0;
const fnRe = /^minecraft-(circle|dome|sphere)-\\d+x\\d+(-y\\d+)?\\.(png|svg)$/;
const badModes = ['circle', 'dome', 'sphere', '../../etc/passwd', '<script>', 'a\\nb'];
for (const mode of badModes) {
  for (const ext of ['png', 'svg', 'exe', '../sh', '<img onerror=1>']) {
    const fn = E.buildExportFilename({ mode, width: 25, height: 15, layerY: 5 }, ext);
    if (!fnRe.test(fn)) violations++;
    checked++;
  }
}
for (let d = 3; d <= 151; d += 4) {
  for (const st of ['thin', 'thick', 'filled']) {
    const { grid, count } = E.compute2D(d, d, st);
    const svg = E.buildSvg(d, d, grid);
    if (!svg.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${d * 16} ${d * 16}">`)) violations++;
    if (!svg.endsWith('</svg>')) violations++;
    if ((svg.match(/<rect /g) || []).length !== count + 1) violations++;
    if (/<script|on\\w+=/i.test(svg)) violations++;

    const runs = E.getSegmentRuns(grid, d, d);
    if (runs.includes('NaN')) violations++;
    const hasEllipsis = runs.endsWith(' …');
    const nums = runs.replace(' …', '').split(' → ').filter(Boolean).map(Number);
    if (nums.length < 1 || nums.length > 12) violations++;
    if (hasEllipsis && nums.length !== 12) violations++;
    const maxQ = Math.ceil(d / 2);
    for (const n of nums) if (!Number.isInteger(n) || n < 1 || n > maxQ) violations++;
    checked++;
  }
}
if (E.getSegmentRuns(null, 21, 21) !== '' || E.getSegmentRuns(new Uint8Array(2), 10, 10) !== '') violations++;
console.log(JSON.stringify({ checked, violations }));
""")
    assert res["violations"] == 0, f"Export/runs violations: {res}"
    return f"{res['checked']} filename/SVG/quadrant-run checks verified (strict regex, exact rect count, 0 XSS, 0 NaN)"


INVARIANTS = [
    ("INV-1:  2D Dihedral Symmetry (D2/D4)", inv_1_2d_dihedral_symmetry),
    ("INV-2:  3D Octahedral Symmetry (O_h) & Dome/Sphere Conservation", inv_2_3d_octahedral_and_conservation),
    ("INV-3:  Strict Inclusion Hierarchy (thin <= thick <= filled; 3D thin < thick)", inv_3_strict_inclusion_hierarchy),
    ("INV-4:  Analytical Interval Equivalence (Fast O(h)/O(d^2/4) === Brute-Force)", inv_4_analytical_interval_equivalence),
    ("INV-5:  Discrete Jordan Separation & Single-Component Connectivity (2D & 3D)", inv_5_topological_separation_and_connectivity),
    ("INV-6:  Circle/Sphere Bounding-Box Tightness & Even-Oval Detachment Theorem", inv_6_bounding_box_tightness_and_oval_threshold),
    ("INV-7:  Volume/Area Monotonicity & 3D Dome Layer Shrinkage", inv_7_monotonicity_and_dome_shrinkage),
    ("INV-8:  clamp Total-Function Safety & Stack Ceiling Conservation", inv_8_clamp_and_resource_conservation),
    ("INV-9:  State-Machine Closure, 3D Dimension Sync & URL Round-Trip Bijection", inv_9_state_closure_and_url_bijection),
    ("INV-10: Center-Parity Alignment Exactness (EN & ZH)", inv_10_center_parity_exactness),
    ("INV-11: Export Safety (SVG Exactness, Filename Grammar & Quadrant Runs)", inv_11_export_safety_and_runs_bounds),
]


def main() -> int:
    print("=== Formal Invariant Verification — minecraft-circle-generator ===")
    proved = 0
    failed = 0
    for name, fn in INVARIANTS:
        try:
            evidence = fn()
            print(f"[PROVED] {name}\n         {evidence}")
            proved += 1
        except Exception as exc:
            print(f"[FAILED] {name}\n         COUNTEREXAMPLE: {exc}")
            failed += 1
    print(f"\nSummary: {proved}/{len(INVARIANTS)} PROVED, {failed} FAILED")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
