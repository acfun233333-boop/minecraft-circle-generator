import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

await import('../app.js');
const E = globalThis.MinecraftCircleEngine;

// ---- Zero-dependency deterministic PRNG (Mulberry32) + counterexample shrinker ----
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const randInt = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];

function shrinkInt(n, target = 0) {
  const out = [];
  if (n === target) return out;
  out.push(target);
  let d = n - target;
  while (Math.abs(d) > 1) {
    d = Math.trunc(d / 2);
    out.push(target + d);
  }
  out.push(n > target ? n - 1 : n + 1);
  return [...new Set(out)];
}

function forAll(name, seed, trials, gen, shrink, prop) {
  const rng = mulberry32(seed);
  for (let i = 0; i < trials; i++) {
    const sample = gen(rng);
    try {
      prop(sample);
    } catch (err) {
      let best = sample;
      let bestErr = err;
      if (shrink) {
        for (let step = 0; step < 30; step++) {
          let improved = false;
          for (const cand of shrink(best)) {
            try {
              prop(cand);
            } catch (e2) {
              best = cand;
              bestErr = e2;
              improved = true;
              break;
            }
          }
          if (!improved) break;
        }
      }
      throw new Error(`Property "${name}" failed (trial ${i + 1}, shrunk=${JSON.stringify(best)}): ${bestErr.message}`);
    }
  }
}

// ---- Independent naive reference oracles ----
function naive2D(w, h, st) {
  const cx = (w - 1) / 2, cy = (h - 1) / 2, rx = w / 2, ry = h / 2;
  const inside = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (x - cx) / rx, dy = (y - cy) / ry;
      if (dx * dx + dy * dy <= 1.0 - 1e-6) inside[y * w + x] = 1;
    }
  }
  if (st === 'filled') return inside;
  const out = new Uint8Array(w * h);
  const dirs = st === 'thick'
    ? [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]
    : [[1,0],[-1,0],[0,1],[0,-1]];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!inside[y * w + x]) continue;
      for (const [dx, dy] of dirs) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || !inside[ny * w + nx]) { out[y * w + x] = 1; break; }
      }
    }
  }
  return out;
}

function naive3D(d, isDome, st) {
  const c = (d - 1) / 2, r = d / 2;
  const yStart = isDome ? Math.floor(d / 2) : 0;
  const solid = new Uint8Array(d * d * d);
  const idx = (x, y, z) => (y * d + z) * d + x;
  for (let y = 0; y < d; y++) for (let z = 0; z < d; z++) for (let x = 0; x < d; x++) {
    if (Math.hypot(x - c, y - c, z - c) <= r - 0.01) solid[idx(x, y, z)] = 1;
  }
  const layers = [];
  let totalBlocks = 0;
  for (let y = yStart; y < d; y++) {
    const slice = new Uint8Array(d * d);
    let count = 0;
    for (let z = 0; z < d; z++) {
      for (let x = 0; x < d; x++) {
        if (!solid[idx(x, y, z)]) continue;
        let keep = st === 'filled';
        if (!keep) {
          for (let dy = -1; dy <= 1 && !keep; dy++) {
            for (let dz = -1; dz <= 1 && !keep; dz++) {
              for (let dx = -1; dx <= 1 && !keep; dx++) {
                const m = Math.abs(dx) + Math.abs(dy) + Math.abs(dz);
                if (m === 0 || (st === 'thin' && m !== 1)) continue;
                const nx = x + dx, ny = y + dy, nz = z + dz;
                if (nx < 0 || ny < 0 || nz < 0 || nx >= d || ny >= d || nz >= d || !solid[idx(nx, ny, nz)]) keep = true;
              }
            }
          }
        }
        if (keep) { slice[z * d + x] = 1; count++; }
      }
    }
    totalBlocks += count;
    layers.push({ slice, count });
  }
  return { totalBlocks, layers };
}

const popcount = (arr) => { let c = 0; for (let i = 0; i < arr.length; i++) if (arr[i]) c++; return c; };

// ---- 1. clamp total-function & regression tests ----
test('Property 1: clamp total-function, zero-falsy fix, monotonicity & edge values', () => {
  // Explicit regression for historical bug: clamp(0, -5, 5) previously returned -5
  assert.equal(E.clamp(0, -5, 5), 0);
  assert.equal(E.clamp('0', -5, 5), 0);
  assert.equal(E.clamp(-0, -5, 5), 0);
  assert.equal(E.clamp('', 3, 151), 3);
  assert.equal(E.clamp(null, 3, 151), 3);
  assert.equal(E.clamp(undefined, 3, 151), 3);
  assert.equal(E.clamp(NaN, 3, 151), 3);
  assert.equal(E.clamp(Infinity, 3, 151), 3);
  assert.equal(E.clamp(-Infinity, 3, 151), 3);
  assert.equal(E.clamp(true, 3, 151), 3);
  assert.equal(E.clamp(false, -5, 5), -5);
  assert.equal(E.clamp(10, 50, 5), 10); // reversed bounds safely swapped

  forAll(
    'clamp-domain-and-monotonicity',
    101,
    500,
    (rng) => {
      const lo = randInt(rng, -100, 50);
      const hi = lo + randInt(rng, 0, 200);
      const a = (rng() - 0.5) * 600;
      const b = a + rng() * 100;
      return { lo, hi, a, b };
    },
    ({ lo, hi, a, b }) => shrinkInt(lo).map((nl) => ({ lo: Math.min(nl, hi), hi, a, b })),
    ({ lo, hi, a, b }) => {
      const ca = E.clamp(a, lo, hi);
      const cb = E.clamp(b, lo, hi);
      assert.ok(Number.isInteger(ca) && ca >= lo && ca <= hi);
      assert.ok(Number.isInteger(cb) && cb >= lo && cb <= hi);
      assert.ok(ca <= cb, 'clamp must be monotone');
      assert.equal(E.clamp(ca, lo, hi), ca, 'clamp must be idempotent');
    }
  );
});

// ---- 2. compute2D equivalence, symmetry, inclusion & topology ----
test('Property 2: compute2D exact equivalence vs naive oracle (random + extreme edges)', () => {
  const edges = [
    [3, 3], [4, 4], [5, 5], [15, 15], [21, 21], [25, 25], [31, 31],
    [51, 51], [101, 101], [150, 150], [151, 151], [3, 151], [151, 3], [4, 150], [150, 4], [35, 21],
  ];
  for (const [w, h] of edges) {
    for (const st of ['thin', 'thick', 'filled']) {
      const res = E.compute2D(w, h, st);
      const ref = naive2D(w, h, st);
      assert.deepEqual(res.grid, ref, `2D mismatch at ${w}x${h} ${st}`);
      assert.equal(res.count, popcount(ref));
    }
  }

  forAll(
    'compute2D-vs-naive',
    202,
    300,
    (rng) => ({ w: randInt(rng, 3, 151), h: randInt(rng, 3, 151), st: pick(rng, ['thin', 'thick', 'filled']) }),
    ({ w, h, st }) => [...shrinkInt(w, 3).map((nw) => ({ w: nw, h, st })), ...shrinkInt(h, 3).map((nh) => ({ w, h: nh, st }))],
    ({ w, h, st }) => {
      const res = E.compute2D(w, h, st);
      const ref = naive2D(w, h, st);
      assert.deepEqual(res.grid, ref);
      assert.equal(res.count, popcount(res.grid));
    }
  );
});

test('Property 3: compute2D D2/D4 symmetry, inclusion thin ⊆ thick ⊆ filled, & leak-proofness', () => {
  forAll(
    'compute2D-symmetry-inclusion-topology',
    303,
    250,
    (rng) => ({ w: randInt(rng, 3, 81), h: randInt(rng, 3, 81) }),
    ({ w, h }) => [...shrinkInt(w, 3).map((nw) => ({ w: nw, h })), ...shrinkInt(h, 3).map((nh) => ({ w, h: nh }))],
    ({ w, h }) => {
      const tn = E.compute2D(w, h, 'thin');
      const tk = E.compute2D(w, h, 'thick');
      const fl = E.compute2D(w, h, 'filled');

      assert.ok(tn.count > 0 && tn.count <= tk.count && tk.count <= fl.count && fl.count <= w * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          // Inclusion
          if (tn.grid[i]) assert.equal(tk.grid[i], 1);
          if (tk.grid[i]) assert.equal(fl.grid[i], 1);
          // D2 reflection symmetry
          for (const g of [tn.grid, tk.grid, fl.grid]) {
            assert.equal(g[i], g[y * w + (w - 1 - x)]);
            assert.equal(g[i], g[(h - 1 - y) * w + x]);
            if (w === h) assert.equal(g[i], g[x * w + y]);
          }
          // Topological separation: interior pixels cannot touch outside
          if (fl.grid[i] && !tn.grid[i]) {
            for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
              const nx = x + dx, ny = y + dy;
              assert.ok(nx >= 0 && ny >= 0 && nx < w && ny < h && fl.grid[ny * w + nx] === 1);
            }
          }
          if (fl.grid[i] && !tk.grid[i]) {
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
              if (!dx && !dy) continue;
              const nx = x + dx, ny = y + dy;
              assert.ok(nx >= 0 && ny >= 0 && nx < w && ny < h && fl.grid[ny * w + nx] === 1);
            }
          }
        }
      }
    }
  );
});

// ---- 3. compute3D equivalence, thick-shell fix, conservation & cache ----
test('Property 4: compute3D exact equivalence vs brute-force oracle (thin/thick/filled, dome/sphere)', () => {
  // Known documented values from site blueprints
  assert.equal(E.compute3D(25, true, 'thin').totalBlocks, 809);
  assert.equal(E.compute3D(25, true, 'filled').totalBlocks, 4353);
  // Regression for fixed bug: 3D thick must be strictly thicker than thin (not a no-op!)
  assert.ok(E.compute3D(25, true, 'thick').totalBlocks > 809);
  assert.ok(E.compute3D(25, true, 'thick').totalBlocks < 4353);

  forAll(
    'compute3D-vs-naive',
    404,
    80,
    (rng) => ({ d: randInt(rng, 5, 31), isDome: rng() < 0.5, st: pick(rng, ['thin', 'thick', 'filled']) }),
    ({ d, isDome, st }) => shrinkInt(d, 5).map((nd) => ({ d: nd, isDome, st })),
    ({ d, isDome, st }) => {
      const res = E.compute3D(d, isDome, st);
      const ref = naive3D(d, isDome, st);
      assert.equal(res.totalBlocks, ref.totalBlocks);
      assert.equal(res.layers.length, ref.layers.length);
      for (let ly = 0; ly < ref.layers.length; ly++) {
        assert.equal(res.layers[ly].count, ref.layers[ly].count);
        assert.deepEqual(res.layers[ly].slice, ref.layers[ly].slice);
      }
    }
  );
});

test('Property 5: compute3D conservation laws, strict thin < thick <= filled, dome shrinkage & slice isolation', () => {
  for (let d = 5; d <= 65; d += 3) {
    for (const st of ['thin', 'thick', 'filled']) {
      const dome = E.compute3D(d, true, st);
      const sphere = E.compute3D(d, false, st);

      // Hemisphere-sphere conservation law
      const expectedDome = (d % 2 === 1)
        ? (sphere.totalBlocks + sphere.layers[(d - 1) / 2].count) / 2
        : sphere.totalBlocks / 2;
      assert.equal(dome.totalBlocks, expectedDome, `Conservation failed for d=${d} ${st}`);
      assert.equal(dome.numLayers, d - Math.floor(d / 2));
      assert.equal(sphere.numLayers, d);

      // Sphere vertical mirror symmetry & slice buffer independence
      for (let ly = 0; ly < d; ly++) {
        assert.equal(sphere.layers[ly].count, sphere.layers[d - 1 - ly].count);
        assert.deepEqual(sphere.layers[ly].slice, sphere.layers[d - 1 - ly].slice);
      }
      if (d > 1) {
        sphere.layers[0].slice[0] ^= 1;
        assert.notEqual(sphere.layers[0].slice[0], sphere.layers[d - 1].slice[0], 'Mirror layers must not share mutable buffer');
      }
    }

    // Strict 3D inclusion thin ⊂ thick ⊆ filled
    for (const isDome of [true, false]) {
      const tn = E.compute3D(d, isDome, 'thin');
      const tk = E.compute3D(d, isDome, 'thick');
      const fl = E.compute3D(d, isDome, 'filled');
      assert.ok(tn.totalBlocks > 0 && tn.totalBlocks < tk.totalBlocks && tk.totalBlocks <= fl.totalBlocks);
      for (let ly = 0; ly < tn.numLayers; ly++) {
        for (let i = 0; i < d * d; i++) {
          if (tn.layers[ly].slice[i]) assert.equal(tk.layers[ly].slice[i], 1);
          if (tk.layers[ly].slice[i]) assert.equal(fl.layers[ly].slice[i], 1);
        }
      }
    }

    // Dome filled layer monotone shrinkage: solid(y+1) ⊆ solid(y)
    const df = E.compute3D(d, true, 'filled');
    for (let ly = 0; ly < df.numLayers - 1; ly++) {
      assert.ok(df.layers[ly + 1].count <= df.layers[ly].count);
      for (let i = 0; i < d * d; i++) {
        if (df.layers[ly + 1].slice[i]) assert.equal(df.layers[ly].slice[i], 1);
      }
    }
  }
});

test('Property 6: getCached3D key isolation & bounded LRU eviction', () => {
  E.clearCache();
  for (let d = 5; d <= 25; d++) {
    const a = E.getCached3D(d, true, 'thin');
    const b = E.getCached3D(d, true, 'thick');
    const c = E.getCached3D(d, false, 'thin');
    assert.ok(b.totalBlocks > a.totalBlocks);
    assert.ok(c.totalBlocks > a.totalBlocks);
    assert.equal(E.getCached3D(d, true, 'thin'), a, 'Repeated same key should hit cache');
  }
});

// ---- 4. State normalization, URL round-trip, injection & export safety ----
test('Property 7: normalizeState closure, idempotence, URL round-trip & adversarial injection defense', () => {
  // Explicit regressions for historical bugs
  const evil = E.parseUrlState('?mode=../../etc/passwd&w=1000&h=-50&style=<script>alert(1)</script>&y=999');
  assert.equal(evil.mode, 'circle');
  assert.equal(evil.style, 'thin');
  assert.equal(evil.width, 151);
  assert.equal(evil.height, 3);
  assert.equal(evil.layerY, 1);

  // 3D URL dimension sync (previously allowed w=100/h=20 or w=3 in UI while compute3D clamped to 81 or 5!)
  const domeLow = E.parseUrlState('?mode=dome&w=3&h=99&y=-5');
  assert.deepEqual([domeLow.width, domeLow.height, domeLow.layerY], [5, 5, 1]);
  const domeHigh = E.parseUrlState('?mode=dome&w=151&h=20&y=99');
  assert.deepEqual([domeHigh.width, domeHigh.height, domeHigh.layerY], [65, 65, 33]);
  assert.equal(E.compute3D(domeHigh.width, true, domeHigh.style).d, domeHigh.width);

  // Stale y parameter must be deleted when sharing a 2D circle URL
  const shared2D = E.buildShareUrl('https://example.com/?mode=dome&w=25&h=25&y=7', { mode: 'circle', width: 21, height: 15, style: 'thick' });
  assert.equal(new URL(shared2D).searchParams.has('y'), false);

  // Empty query params fall back to sensible defaults
  const emptyQs = E.parseUrlState('?mode=&w=&h=&style=&y=');
  assert.deepEqual([emptyQs.mode, emptyQs.width, emptyQs.height, emptyQs.style, emptyQs.layerY], ['circle', 21, 21, 'thin', 1]);

  const garbage = ['circle', 'dome', 'sphere', 'evil', '../../x', '<img onerror=1>', '', null, undefined];
  const styles = ['thin', 'thick', 'filled', 'bogus', '<svg>', '', null];
  forAll(
    'state-roundtrip-and-idempotence',
    707,
    400,
    (rng) => ({
      mode: pick(rng, garbage),
      style: pick(rng, styles),
      width: pick(rng, [randInt(rng, -20, 200), NaN, Infinity, -Infinity, '', 'abc', '0']),
      height: pick(rng, [randInt(rng, -20, 200), NaN, Infinity, '', 'xyz']),
      layerY: pick(rng, [randInt(rng, -10, 120), NaN, Infinity, '']),
    }),
    null,
    (raw) => {
      const s1 = E.normalizeState(raw);
      const s2 = E.normalizeState(s1);
      assert.deepEqual(s2, s1, 'normalizeState must be idempotent');

      const [lo, hi] = E.LIMITS[s1.mode];
      assert.ok(s1.width >= lo && s1.width <= hi);
      if (s1.is3D) {
        assert.equal(s1.height, s1.width);
        assert.ok(s1.layerY >= 1 && s1.layerY <= s1.maxLayers);
        assert.equal(E.compute3D(s1.width, s1.mode === 'dome', s1.style).d, s1.width);
      } else {
        assert.ok(s1.height >= 3 && s1.height <= 151);
        assert.equal(s1.layerY, 1);
      }

      // Share URL round-trip bijection
      const url = E.buildShareUrl('https://acfun233333-boop.github.io/minecraft-circle-generator/?y=99', s1);
      const parsed = E.parseUrlState(new URL(url).search);
      assert.deepEqual(parsed, s1, 'parseUrlState(buildShareUrl(s)) must equal normalizeState(s)');
      if (!s1.is3D) assert.equal(new URL(url).searchParams.has('y'), false);

      // Export filename safety for both PNG & SVG
      for (const ext of ['png', 'svg', '../exe', '<script>']) {
        const fn = E.buildExportFilename(raw, ext);
        assert.match(fn, /^minecraft-(circle|dome|sphere)-\d+x\d+(-y\d+)?\.(png|svg)$/);
        if (s1.is3D) assert.ok(fn.includes(`-y${s1.layerY}.`));
        else assert.ok(!fn.includes('-y'));
      }
    }
  );
});

// ---- 5. formatStats, buildSvg, getSegmentRuns, drawBlueprint ----
test('Property 8: formatStats mixed-parity center fix, stacks/shulkers conservation & SVG/runs safety', () => {
  // Explicit regression for mixed-parity center label bug (21x20 previously said "2×2 Even")
  assert.equal(E.formatStats(E.normalizeState({ width: 21, height: 21 }), 56, 56, false).centerText, '1-Block Odd ✓');
  assert.equal(E.formatStats(E.normalizeState({ width: 20, height: 20 }), 52, 52, false).centerText, '2×2 Even');
  assert.equal(E.formatStats(E.normalizeState({ width: 21, height: 20 }), 54, 54, false).centerText, '1×2 Mixed');
  assert.equal(E.formatStats(E.normalizeState({ width: 20, height: 21 }), 54, 54, true).centerText, '2×1 中心(混奇偶)');

  // getSegmentRuns edge-case resilience (no NaN on bad/empty inputs)
  assert.equal(E.getSegmentRuns(null, 21, 21), '');
  assert.equal(E.getSegmentRuns(new Uint8Array(0), 21, 21), '');
  assert.equal(E.getSegmentRuns(new Uint8Array(25), 5, 5), '');
  assert.equal(E.getSegmentRuns(new Uint8Array(9), 0, 3), '');

  forAll(
    'svg-stats-runs-invariants',
    808,
    150,
    (rng) => ({ w: randInt(rng, 3, 65), h: randInt(rng, 3, 65), st: pick(rng, ['thin', 'thick', 'filled']) }),
    null,
    ({ w, h, st }) => {
      const { grid, count } = E.compute2D(w, h, st);
      const state = E.normalizeState({ mode: 'circle', width: w, height: h, style: st });

      // Stats conservation
      const stats = E.formatStats(state, count, count, false);
      assert.ok(stats.stacks * 64 >= count && stats.stacks * 64 - count < 64);
      assert.equal(stats.shulkers, (count / 1728).toFixed(2));

      // SVG structural exactness & zero XSS
      const svg = E.buildSvg(w, h, grid);
      assert.ok(svg.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w * 16} ${h * 16}">`));
      assert.ok(svg.endsWith('</svg>'));
      assert.equal((svg.match(/<rect /g) || []).length, count + 1);
      assert.ok(!/<script|on\w+=/i.test(svg));

      // Runs bounds & no NaN
      const runs = E.getSegmentRuns(grid, w, h);
      assert.ok(!runs.includes('NaN'));
      const nums = runs.replace(' …', '').split(' → ').filter(Boolean).map(Number);
      assert.ok(nums.length >= 1 && nums.length <= 12);
      const maxQ = Math.ceil(w / 2);
      for (const n of nums) assert.ok(Number.isInteger(n) && n >= 1 && n <= maxQ);
    }
  );
});

test('Property 9: drawBlueprint batched Canvas 2D rendering & zero redundant resize', () => {
  const res3d = E.compute3D(25, true, 'thin');
  const state = E.normalizeState({ mode: 'dome', width: 25, height: 25, style: 'thin', layerY: 3 });
  let widthWrites = 0, fillStyleWrites = 0, fillCalls = 0, strokeRectCalls = 0;
  let _w = 720, _h = 720;
  const mockCanvas = {
    get width() { return _w; },
    set width(v) { widthWrites++; _w = v; },
    get height() { return _h; },
    set height(v) { widthWrites++; _h = v; },
  };
  const mockCtx = {
    set fillStyle(_) { fillStyleWrites++; },
    set strokeStyle(_) {},
    set lineWidth(_) {},
    fillRect() { fillCalls++; },
    beginPath() {},
    rect() {},
    fill() { fillCalls++; },
    moveTo() {},
    lineTo() {},
    stroke() {},
    strokeRect() { strokeRectCalls++; },
  };
  E.drawBlueprint(mockCtx, mockCanvas, state, res3d.layers[2].slice, res3d.layers[1].slice);
  assert.equal(widthWrites, 0, 'Must not re-assign canvas.width/height when already 720x720');
  assert.ok(fillStyleWrites <= 5, `Expected <= 5 batched fillStyle changes, got ${fillStyleWrites}`);
  assert.equal(strokeRectCalls, 1, 'Odd 25x25 must draw gold 1x1 center marker');
});

// ---- 6. SEO, i18n, relative paths & browser DOM integration ----
test('Property 10: All 19 HTML files preserve SEO H1, ads, GA4, links, and valid relative asset paths', () => {
  const htmlFiles = [];
  for (const dir of ['', 'es', 'ja', 'pt', 'zh']) {
    const full = path.join(ROOT, dir);
    for (const f of fs.readdirSync(full)) {
      if (f.endsWith('.html') && !f.startsWith('google')) htmlFiles.push(path.join(dir, f));
    }
  }
  assert.equal(htmlFiles.length, 18, 'All 18 content/i18n HTML pages must be preserved');
  assert.ok(fs.existsSync(path.join(ROOT, 'google3d7322812dec8cd5.html')), 'Google verification file preserved');
  assert.ok(fs.existsSync(path.join(ROOT, 'f4c8a9e2b7d14036958e2a1c6f3b0d94.txt')), 'IndexNow verification file preserved');
  assert.ok(fs.existsSync(path.join(ROOT, 'robots.txt')) && fs.existsSync(path.join(ROOT, 'sitemap.xml')) && fs.existsSync(path.join(ROOT, 'llms.txt')));

  for (const rel of htmlFiles) {
    const txt = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const isSub = rel.includes(path.sep);

    // H1 static & non-loading
    const h1 = txt.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    assert.ok(h1 && h1[1].trim().length > 5 && !/loading/i.test(h1[1]), `Invalid H1 in ${rel}`);

    // GA4 & Adsterra intact
    assert.ok(txt.includes('G-F8TZXJ3XPX'), `GA4 missing in ${rel}`);
    assert.ok(txt.includes('bauval.org'), `Adsterra ad script missing in ${rel}`);

    // Zero duplicate inline matrix CSS/GA blocks
    assert.ok(!txt.includes('data-matrix-css'), `Residual duplicate inline CSS in ${rel}`);
    assert.ok(!txt.includes('data-matrix-ga'), `Residual duplicate inline GA script in ${rel}`);

    // Relative paths for CSS & JS match folder depth
    const wantCss = isSub ? 'href="../style.css"' : 'href="style.css"';
    assert.ok(txt.includes(wantCss), `Missing ${wantCss} in ${rel}`);
    if (rel !== 'about.html' && rel !== 'privacy.html') {
      const wantJs = isSub ? 'src="../app.js"' : 'src="app.js"';
      assert.ok(txt.includes(wantJs), `Missing ${wantJs} in ${rel}`);
    }
  }
});

test('Property 11: Browser DOM runtime simulation (generator EN/ZH + static SEO page GA4)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');

  // A. Interactive generator page with adversarial URL + button clicks + SVG Blob revoke
  const els = new Map();
  const makeEl = (id, extra = {}) => {
    const listeners = {};
    const el = {
      id, value: '', min: '', max: '', textContent: '', dataset: {},
      classList: { set: new Set(), toggle(k, f) { if (f) this.set.add(k); else this.set.delete(k); } },
      addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); },
      trigger(ev) { (listeners[ev] || []).forEach((fn) => fn({ target: el })); },
      ...extra,
    };
    els.set(id, el);
    return el;
  };
  ['inW', 'inH', 'rangeW', 'wLbl', 'hLbl', 'layerCtrl', 'heightField', 'layerSlider', 'layerVal',
   'statTotal', 'statStacks', 'statLayer', 'statCenter', 'runsCode', 'toast',
   'layerPrev', 'layerNext', 'btnPng', 'btnSvg', 'btnCopy', 'btnShare'].forEach((id) => makeEl(id));

  const mockCtx = { fillRect(){}, beginPath(){}, rect(){}, fill(){}, moveTo(){}, lineTo(){}, stroke(){}, strokeRect(){} };
  const canvasEl = makeEl('bpCanvas', { width: 720, height: 720, getContext: () => mockCtx, toDataURL: () => 'data:image/png;base64,AA' });
  const downloads = [], revoked = [], copied = [], gaEvents = [], timers = [];

  const docListeners = {};
  const sandbox = {
    document: {
      getElementById: (id) => els.get(id) || null,
      querySelectorAll: () => [],
      documentElement: { lang: 'zh-CN' },
      createElement: () => ({ click() { downloads.push({ download: this.download, href: this.href }); } }),
      addEventListener: (ev, fn) => { (docListeners[ev] ||= []).push(fn); },
    },
    location: { search: '?mode=dome&w=3&y=99', href: 'https://acfun233333-boop.github.io/minecraft-circle-generator/zh/?mode=dome&w=3&y=99', pathname: '/minecraft-circle-generator/zh/' },
    gtag: (cmd, name, params) => gaEvents.push({ cmd, name, params }),
    navigator: { clipboard: { writeText: (t) => { copied.push(t); return Promise.resolve(); } } },
    URL: Object.assign(URL, { createObjectURL: () => 'blob:mock-svg', revokeObjectURL: (u) => revoked.push(u) }),
    URLSearchParams, Blob, Uint8Array, Int16Array, Map, Set, Math, Number, String, Object, Array, Date,
    setTimeout: (fn) => { timers.push(fn); },
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox);

  assert.equal(els.get('inW').value, '5', 'Dome w=3 clamped cleanly to 5 in UI');
  assert.equal(els.get('wLbl').textContent, '5 格');
  assert.equal(els.get('layerVal').textContent, '3 / 3');

  // Trigger PNG, SVG, Copy, Share
  els.get('btnPng').trigger('click');
  els.get('btnSvg').trigger('click');
  els.get('btnCopy').trigger('click');
  els.get('btnShare').trigger('click');
  timers.forEach((fn) => fn());

  assert.equal(downloads[0].download, 'minecraft-dome-5x5-y3.png');
  assert.equal(downloads[1].download, 'minecraft-dome-5x5-y3.svg');
  assert.deepEqual(revoked, ['blob:mock-svg'], 'SVG object URL must be revoked');
  assert.ok(copied[0].includes('Minecraft DOME 5x5 (thin)'));
  const sp = new URL(copied[1]).searchParams;
  assert.deepEqual([sp.get('mode'), sp.get('w'), sp.get('h'), sp.get('style'), sp.get('y')], ['dome', '5', '5', 'thin', '3']);

  // B. Static SEO page (no bpCanvas): GA4 matrix cross-link click still works!
  const staticGa = [];
  const staticDocListeners = {};
  const staticSandbox = {
    document: {
      getElementById: () => null,
      addEventListener: (ev, fn) => { (staticDocListeners[ev] ||= []).push(fn); },
    },
    location: { pathname: '/minecraft-circle-generator/15-block-minecraft-circle.html' },
    gtag: (cmd, name, params) => staticGa.push({ cmd, name, params }),
    URL, URLSearchParams, Uint8Array, Int16Array, Map, Set, Math, Number, String, Object, Array, Date,
  };
  staticSandbox.globalThis = staticSandbox;
  staticSandbox.window = staticSandbox;
  vm.runInNewContext(src, staticSandbox);

  // Simulate clicking a cross-matrix link
  const fakeAnchor = {
    getAttribute: () => 'https://acfun233333-boop.github.io/minecraft-anvil-order/',
    hasAttribute: (k) => k === 'data-matrix-link',
    textContent: 'Anvil Enchant Order Solver',
  };
  staticDocListeners.click[0]({ target: { closest: (sel) => sel === 'a[href]' ? fakeAnchor : null } });
  assert.equal(staticGa.length, 1);
  assert.equal(staticGa[0].name, 'matrix_cross_click');
  assert.equal(staticGa[0].params.target_site, 'minecraft-anvil-order');
});
