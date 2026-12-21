import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

await import('../app.js');
const engine = globalThis.MinecraftCircleEngine;

// Exact baseline algorithms from original app.js (commit 3f261b1)
function baselineCompute2D(w, h, st) {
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
      let edge = false;
      for (const [dx, dy] of dirs) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || !inside[ny * w + nx]) { edge = true; break; }
      }
      if (edge) out[y * w + x] = 1;
    }
  }
  return out;
}

function baselineCompute3D(diameter, isDome, style) {
  const d = Math.max(5, Math.min(81, diameter));
  const c = (d - 1) / 2, r = d / 2;
  const yStart = isDome ? Math.floor(d / 2) : 0;
  const numLayers = d - yStart;
  const solid = new Uint8Array(d * d * d);
  const idx = (x, y, z) => (y * d + z) * d + x;
  for (let y = 0; y < d; y++) {
    for (let z = 0; z < d; z++) {
      for (let x = 0; x < d; x++) {
        if (Math.hypot(x - c, y - c, z - c) <= r - 0.01) solid[idx(x, y, z)] = 1;
      }
    }
  }
  const shell = new Uint8Array(d * d * d);
  const nbrs = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
  let totalBlocks = 0;
  const layers = [];
  for (let ly = 0; ly < numLayers; ly++) {
    const y = yStart + ly;
    const slice = new Uint8Array(d * d);
    let count = 0;
    for (let z = 0; z < d; z++) {
      for (let x = 0; x < d; x++) {
        if (!solid[idx(x, y, z)]) continue;
        let keep = (style === 'filled');
        if (!keep) {
          for (const [dx, dy, dz] of nbrs) {
            const nx = x + dx, ny = y + dy, nz = z + dz;
            if (nx < 0 || ny < 0 || nz < 0 || nx >= d || ny >= d || nz >= d || !solid[idx(nx, ny, nz)]) {
              keep = true; break;
            }
          }
        }
        if (keep) { shell[idx(x, y, z)] = 1; slice[z * d + x] = 1; count++; }
      }
    }
    totalBlocks += count;
    layers.push({ slice, count });
  }
  return { d, numLayers, totalBlocks, layers };
}

function baselineGetSegmentRuns(grid, w, h) {
  const runs = [];
  const halfY = Math.ceil(h / 2);
  for (let y = 0; y < halfY; y++) {
    let rowRun = 0;
    for (let x = 0; x < w; x++) if (grid[y * w + x]) rowRun++;
    if (y === 0) runs.push(`Row 1: ${rowRun}`);
  }
  const segs = [];
  for (let y = 0; y < Math.ceil(h / 2); y++) {
    let c = 0;
    for (let x = Math.floor(w / 2); x < w; x++) if (grid[y * w + x]) c++;
    if (c > 0) segs.push(c);
  }
  return segs.slice(0, 12).join(' → ') + (segs.length > 12 ? ' …' : '');
}

// Verify exact bit-for-bit equivalence before timing
{
  const b2d = baselineCompute2D(151, 151, 'thin');
  const o2d = engine.compute2D(151, 151, 'thin');
  assert.deepEqual(o2d.grid, b2d, '2D 151x151 thin must match baseline bit-for-bit');
  assert.equal(engine.getSegmentRuns(o2d.grid, 151, 151), baselineGetSegmentRuns(b2d, 151, 151));

  const b3d = baselineCompute3D(65, false, 'thin');
  const o3d = engine.compute3D(65, false, 'thin');
  assert.equal(o3d.totalBlocks, b3d.totalBlocks, '3D 65 sphere totalBlocks must match baseline');
  for (let i = 0; i < b3d.numLayers; i++) {
    assert.deepEqual(o3d.layers[i].slice, b3d.layers[i].slice, `3D layer ${i} mismatch`);
  }
}

function bench(name, baseFn, baseIters, optFn, optIters) {
  for (let i = 0; i < Math.min(5, baseIters); i++) baseFn();
  for (let i = 0; i < Math.min(20, optIters); i++) optFn();

  const t0 = performance.now();
  for (let i = 0; i < baseIters; i++) baseFn();
  const baseMs = (performance.now() - t0) / baseIters;

  const t1 = performance.now();
  for (let i = 0; i < optIters; i++) optFn();
  const optMs = (performance.now() - t1) / optIters;

  const speedup = baseMs / optMs;
  console.log(
    `${name.padEnd(40)} | base=${baseMs.toFixed(4).padStart(9)} ms | opt=${optMs.toFixed(5).padStart(9)} ms | ${speedup.toFixed(1).padStart(8)}x`
  );
  return { name, baseMs, optMs, speedup };
}

console.log('=== Minecraft Circle Generator — Reproducible Benchmark (Node ' + process.version + ') ===');
const grid151 = engine.compute2D(151, 151, 'thin').grid;

const results = [
  bench('2D 151x151 thin (cold)', () => baselineCompute2D(151, 151, 'thin'), 400, () => engine.compute2D(151, 151, 'thin'), 5000),
  bench('2D 151x101 thick oval (cold)', () => baselineCompute2D(151, 101, 'thick'), 400, () => engine.compute2D(151, 101, 'thick'), 5000),
  bench('3D 65 sphere thin (cold)', () => baselineCompute3D(65, false, 'thin'), 15, () => engine.compute3D(65, false, 'thin'), 400),
  bench('3D 65 dome thin (cold)', () => baselineCompute3D(65, true, 'thin'), 15, () => engine.compute3D(65, true, 'thin'), 400),
  bench('3D 81 sphere thin (cold)', () => baselineCompute3D(81, false, 'thin'), 8, () => engine.compute3D(81, false, 'thin'), 250),
  bench(
    '3D 65 sphere full 65-layer sweep',
    () => { for (let y = 0; y < 65; y++) baselineCompute3D(65, false, 'thin').layers[y]; },
    2,
    () => { engine.clearCache(); for (let y = 0; y < 65; y++) engine.getCached3D(65, false, 'thin').layers[y]; },
    200
  ),
  bench('getSegmentRuns 151x151', () => baselineGetSegmentRuns(grid151, 151, 151), 5000, () => engine.getSegmentRuns(grid151, 151, 151), 50000),
];

// Also measure Canvas 2D draw state transitions on 65x65 (cell >= 5 checkerboard + blocks)
let baseFillStyleSets = 0, baseRects = 0, optFillStyleSets = 0, optFills = 0;
const state65 = engine.normalizeState({ mode: 'circle', width: 65, height: 65, style: 'thin' });
const g65 = engine.compute2D(65, 65, 'thin').grid;
{
  const cell = (720 - 56) / 65;
  for (let y = 0; y < 65; y++) for (let x = 0; x < 65; x++) {
    baseFillStyleSets++; baseRects++;
  }
  const mockCanvas = { width: 720, height: 720 };
  const mockCtx = {
    set fillStyle(_) { optFillStyleSets++; },
    set strokeStyle(_) {},
    set lineWidth(_) {},
    fillRect() { optFills++; },
    beginPath() {},
    rect() {},
    fill() { optFills++; },
    moveTo() {},
    lineTo() {},
    stroke() {},
    strokeRect() {},
  };
  engine.drawBlueprint(mockCtx, mockCanvas, state65, g65, null);
}
console.log(
  `${'Canvas 65x65 fillStyle/fill draws'.padEnd(40)} | base=${String(baseFillStyleSets).padStart(6)} ops   | opt=${String(optFillStyleSets).padStart(6)} ops   | ${(baseFillStyleSets / optFillStyleSets).toFixed(1).padStart(8)}x`
);
