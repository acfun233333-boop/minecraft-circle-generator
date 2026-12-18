(() => {
  const $ = (id) => document.getElementById(id);
  const canvas = $('bpCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const IS_ZH = /^zh/i.test(document.documentElement.lang || '');

  let mode = 'circle'; // 'circle' | 'dome' | 'sphere'
  let style = 'thin';  // 'thin' | 'thick' | 'filled'
  let width = 21;
  let height = 21;
  let layerY = 1;
  let lockCircle = true;

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, Math.round(Number(v) || lo))); }

  // Rasterize 2D ellipse/circle of size (w, h)
  function compute2D(w, h, st) {
    const cx = (w - 1) / 2;
    const cy = (h - 1) / 2;
    const rx = w / 2;
    const ry = h / 2;
    const inside = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = (x - cx) / rx;
        const dy = (y - cy) / ry;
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

  // Compute 3D sphere/dome voxel shell and extract slice at yIndex (0..maxLayers-1)
  function compute3D(diameter, isDome) {
    const d = Math.max(5, Math.min(81, diameter));
    const c = (d - 1) / 2;
    const r = d / 2;
    const yStart = isDome ? Math.floor(d / 2) : 0;
    const numLayers = d - yStart;
    const solid = new Uint8Array(d * d * d);
    const idx = (x, y, z) => (y * d + z) * d + x;
    for (let y = 0; y < d; y++) {
      for (let z = 0; z < d; z++) {
        for (let x = 0; x < d; x++) {
          const dist = Math.hypot(x - c, y - c, z - c);
          if (dist <= r - 0.01) solid[idx(x, y, z)] = 1;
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
          if (keep) {
            shell[idx(x, y, z)] = 1;
            slice[z * d + x] = 1;
            count++;
          }
        }
      }
      totalBlocks += count;
      layers.push({ slice, count });
    }
    return { d, numLayers, totalBlocks, layers };
  }

  // Compute readable top-edge segment runs (e.g., 5, 2, 1, 1, 2, 5) for survival building
  function getSegmentRuns(grid, w, h) {
    const runs = [];
    const halfY = Math.ceil(h / 2);
    for (let y = 0; y < halfY; y++) {
      let rowRun = 0;
      for (let x = 0; x < w; x++) if (grid[y * w + x]) rowRun++;
      if (y === 0) runs.push(`Row 1: ${rowRun}`);
    }
    // Extract horizontal contiguous block runs along the top-right octant
    const segs = [];
    for (let y = 0; y < Math.ceil(h / 2); y++) {
      let c = 0;
      for (let x = Math.floor(w / 2); x < w; x++) if (grid[y * w + x]) c++;
      if (c > 0) segs.push(c);
    }
    return segs.slice(0, 12).join(' → ') + (segs.length > 12 ? ' …' : '');
  }

  let lastState = null;

  function render() {
    const is3D = (mode === 'dome' || mode === 'sphere');
    $('layerCtrl')?.classList.toggle('hidden', !is3D);
    $('heightField')?.classList.toggle('hidden', is3D);

    let gw = width, gh = is3D ? width : height;
    let activeGrid, ghostGrid = null;
    let layerBlocks = 0, totalBlocks = 0, maxLayers = 1;

    if (is3D) {
      const res3d = compute3D(width, mode === 'dome');
      gw = gh = res3d.d;
      maxLayers = res3d.numLayers;
      layerY = clamp(layerY, 1, maxLayers);
      if ($('layerSlider')) { $('layerSlider').max = String(maxLayers); $('layerSlider').value = String(layerY); }
      if ($('layerVal')) $('layerVal').textContent = `${layerY} / ${maxLayers}`;
      activeGrid = res3d.layers[layerY - 1].slice;
      ghostGrid = layerY > 1 ? res3d.layers[layerY - 2].slice : null;
      layerBlocks = res3d.layers[layerY - 1].count;
      totalBlocks = res3d.totalBlocks;
    } else {
      activeGrid = compute2D(gw, gh, style);
      for (let i = 0; i < activeGrid.length; i++) if (activeGrid[i]) layerBlocks++;
      totalBlocks = layerBlocks;
    }

    // Draw crisp high-DPI canvas
    const SIZE = 720;
    const PAD = 28;
    canvas.width = SIZE;
    canvas.height = SIZE;
    ctx.fillStyle = '#070e14';
    ctx.fillRect(0, 0, SIZE, SIZE);

    const maxDim = Math.max(gw, gh);
    const cell = (SIZE - PAD * 2) / maxDim;
    const offX = (SIZE - gw * cell) / 2;
    const offY = (SIZE - gh * cell) / 2;

    // Grid background & cells
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const px = offX + x * cell;
        const py = offY + y * cell;
        const on = activeGrid[y * gw + x] === 1;
        const ghost = ghostGrid && ghostGrid[y * gw + x] === 1;
        if (on) {
          ctx.fillStyle = '#34d399';
          ctx.fillRect(px + 0.6, py + 0.6, Math.max(1, cell - 1.2), Math.max(1, cell - 1.2));
        } else if (ghost) {
          ctx.fillStyle = 'rgba(56, 189, 248, 0.25)';
          ctx.fillRect(px + 0.6, py + 0.6, Math.max(1, cell - 1.2), Math.max(1, cell - 1.2));
        } else if (cell >= 5) {
          ctx.fillStyle = ((x + y) % 2 === 0) ? '#0c1720' : '#0a141c';
          ctx.fillRect(px + 0.4, py + 0.4, cell - 0.8, cell - 0.8);
        }
      }
    }

    // Center axes crosshair
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(offX + (gw * cell) / 2, offY);
    ctx.lineTo(offX + (gw * cell) / 2, offY + gh * cell);
    ctx.moveTo(offX, offY + (gh * cell) / 2);
    ctx.lineTo(offX + gw * cell, offY + (gh * cell) / 2);
    ctx.stroke();

    // Center block marker for odd diameters
    if (gw % 2 === 1 && gh % 2 === 1 && cell >= 6) {
      const cx = offX + Math.floor(gw / 2) * cell;
      const cy = offY + Math.floor(gh / 2) * cell;
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2;
      ctx.strokeRect(cx + 1.5, cy + 1.5, cell - 3, cell - 3);
    }

    // Stats update
    const stacks = Math.ceil(totalBlocks / 64);
    const shulkers = (totalBlocks / 1728).toFixed(2);
    if ($('statTotal')) $('statTotal').textContent = totalBlocks.toLocaleString();
    if ($('statStacks')) $('statStacks').textContent = IS_ZH ? `${stacks} 组 (${shulkers} 盒)` : `${stacks} (${shulkers} SB)`;
    if ($('statLayer')) $('statLayer').textContent = is3D ? `${layerBlocks} (Y=${layerY})` : `${gw} × ${gh}`;
    if ($('statCenter')) $('statCenter').textContent = (gw % 2 === 1 && gh % 2 === 1) ? (IS_ZH ? '单格中心(奇数) ✓' : '1-Block Odd ✓') : (IS_ZH ? '2×2 中心(偶数)' : '2×2 Even');

    const runsStr = getSegmentRuns(activeGrid, gw, gh);
    if ($('runsCode')) $('runsCode').textContent = runsStr;

    lastState = { gw, gh, activeGrid, ghostGrid, totalBlocks, layerBlocks, runsStr, is3D, maxLayers };
  }

  function syncInputs() {
    if ($('inW')) $('inW').value = String(width);
    if ($('inH')) $('inH').value = String(height);
    if ($('rangeW')) $('rangeW').value = String(Math.min(101, width));
    if ($('wLbl')) $('wLbl').textContent = IS_ZH ? `${width} 格` : `${width} blocks`;
    if ($('hLbl')) $('hLbl').textContent = IS_ZH ? `${height} 格` : `${height} blocks`;
    render();
  }

  document.querySelectorAll('.mode-tab').forEach((b) => b.addEventListener('click', () => {
    mode = b.dataset.mode;
    document.querySelectorAll('.mode-tab').forEach((x) => x.classList.toggle('active', x.dataset.mode === mode));
    if (mode !== 'circle') { width = clamp(width, 5, 65); height = width; layerY = 1; }
    syncInputs();
  }));

  document.querySelectorAll('[data-style]').forEach((b) => b.addEventListener('click', () => {
    style = b.dataset.style;
    document.querySelectorAll('[data-style]').forEach((x) => x.classList.toggle('active', x.dataset.style === style));
    render();
  }));

  $('inW')?.addEventListener('input', () => {
    width = clamp($('inW').value, 3, mode === 'circle' ? 151 : 65);
    if (lockCircle || mode !== 'circle') height = width;
    syncInputs();
  });
  $('rangeW')?.addEventListener('input', () => {
    width = clamp($('rangeW').value, 3, mode === 'circle' ? 101 : 65);
    if (lockCircle || mode !== 'circle') height = width;
    syncInputs();
  });
  $('inH')?.addEventListener('input', () => {
    height = clamp($('inH').value, 3, 151);
    lockCircle = (height === width);
    syncInputs();
  });
  $('layerSlider')?.addEventListener('input', () => { layerY = Number($('layerSlider').value); render(); });
  $('layerPrev')?.addEventListener('click', () => { layerY = Math.max(1, layerY - 1); render(); });
  $('layerNext')?.addEventListener('click', () => { layerY = Math.min(lastState?.maxLayers || 1, layerY + 1); render(); });

  document.querySelectorAll('.preset-btn[data-p]').forEach((btn) => btn.addEventListener('click', () => {
    const [m, w, h, st] = btn.dataset.p.split(',');
    mode = m; width = Number(w); height = Number(h); style = st || 'thin'; layerY = 1; lockCircle = (width === height);
    document.querySelectorAll('.mode-tab').forEach((x) => x.classList.toggle('active', x.dataset.mode === mode));
    document.querySelectorAll('[data-style]').forEach((x) => x.classList.toggle('active', x.dataset.style === style));
    syncInputs();
  }));

  const toast = (msg) => {
    const t = $('toast'); if (!t) return; t.textContent = msg;
    setTimeout(() => { if (t.textContent === msg) t.textContent = ''; }, 3000);
  };

  $('btnPng')?.addEventListener('click', () => {
    const a = document.createElement('a');
    a.download = `minecraft-${mode}-${width}x${height}${mode !== 'circle' ? '-y' + layerY : ''}.png`;
    a.href = canvas.toDataURL('image/png');
    a.click();
    toast(IS_ZH ? '已下载高清 PNG 建筑蓝图！' : 'Downloaded high-res PNG blueprint!');
  });

  $('btnSvg')?.addEventListener('click', () => {
    if (!lastState) return;
    const { gw, gh, activeGrid } = lastState;
    const c = 16;
    let rects = `<rect width="${gw*c}" height="${gh*c}" fill="#070e14"/>`;
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        if (activeGrid[y * gw + x]) rects += `<rect x="${x*c+1}" y="${y*c+1}" width="${c-2}" height="${c-2}" fill="#34d399"/>`;
      }
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${gw*c} ${gh*c}">${rects}</svg>`;
    const blob = new Blob([svg], { type: 'image/svg+xml' });
    const a = document.createElement('a');
    a.download = `minecraft-${mode}-${width}x${height}.svg`;
    a.href = URL.createObjectURL(blob);
    a.click();
    toast(IS_ZH ? '已下载无损 SVG 矢量蓝图！' : 'Downloaded crisp SVG vector blueprint!');
  });

  $('btnCopy')?.addEventListener('click', () => {
    if (!lastState) return;
    const txt = `Minecraft ${mode.toUpperCase()} ${lastState.gw}x${lastState.gh} (${style}): ${lastState.totalBlocks} blocks (${Math.ceil(lastState.totalBlocks/64)} stacks) | Top-right quadrant runs: ${lastState.runsStr}`;
    navigator.clipboard?.writeText(txt);
    toast(IS_ZH ? '已复制方块数量与象限分段计数！' : 'Copied block count & quadrant build runs!');
  });

  $('btnShare')?.addEventListener('click', () => {
    const u = new URL(location.href);
    u.searchParams.set('mode', mode);
    u.searchParams.set('w', String(width));
    u.searchParams.set('h', String(height));
    u.searchParams.set('style', style);
    if (mode !== 'circle') u.searchParams.set('y', String(layerY));
    navigator.clipboard?.writeText(u.toString());
    toast(IS_ZH ? '已复制可分享的蓝图链接！' : 'Shareable blueprint link copied!');
  });

  // Read URL params
  const qs = new URLSearchParams(location.search);
  if (qs.get('mode')) mode = qs.get('mode');
  if (qs.get('w')) width = clamp(qs.get('w'), 3, 151);
  if (qs.get('h')) { height = clamp(qs.get('h'), 3, 151); lockCircle = (height === width); } else { height = width; }
  if (qs.get('style')) style = qs.get('style');
  if (qs.get('y')) layerY = clamp(qs.get('y'), 1, 65);
  document.querySelectorAll('.mode-tab').forEach((x) => x.classList.toggle('active', x.dataset.mode === mode));
  document.querySelectorAll('[data-style]').forEach((x) => x.classList.toggle('active', x.dataset.style === style));
  syncInputs();
})();
