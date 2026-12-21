(() => {
  const MODES = new Set(['circle', 'dome', 'sphere']);
  const STYLES = new Set(['thin', 'thick', 'filled']);
  const LIMITS = { circle: [3, 151], dome: [5, 65], sphere: [5, 65] };
  const LIM_2D = 1.0 - 1e-6;
  const xLBuf2D = new Int16Array(160);
  const xLBuf3D = new Int16Array(81 * 81);
  const cache3D = new Map();

  function clamp(v, lo, hi) {
    if (lo > hi) { const t = lo; lo = hi; hi = t; }
    if (v === '' || v === null || v === undefined || typeof v === 'boolean') return lo || 0;
    const n = Number(v);
    return Number.isFinite(n) ? (Math.max(lo, Math.min(hi, Math.round(n))) || 0) : (lo || 0);
  }

  const normalizeMode = (m) => (MODES.has(m) ? m : 'circle');
  const normalizeStyle = (s) => (STYLES.has(s) ? s : 'thin');

  function normalizeState(raw = {}) {
    const mode = normalizeMode(raw.mode);
    const style = normalizeStyle(raw.style);
    const is3D = mode !== 'circle';
    const [lo, hi] = LIMITS[mode];
    const width = clamp(raw.width ?? 21, lo, hi);
    const height = is3D ? width : clamp(raw.height ?? width, 3, 151);
    const maxLayers = mode === 'dome' ? width - (width >> 1) : (mode === 'sphere' ? width : 1);
    const layerY = is3D ? clamp(raw.layerY ?? 1, 1, maxLayers) : 1;
    return { mode, style, width, height, layerY, maxLayers, is3D, lockCircle: is3D || width === height };
  }

  // Fill symmetric span [l, w-1-l] excluding interior [inL, w-1-inL]; return blocks written
  function fillSymmetricSpan(buf, rowOff, w, l, inL) {
    const r = w - 1 - l;
    const inR = w - 1 - inL;
    if (inL > inR) {
      buf.fill(1, rowOff + l, rowOff + r + 1);
      return r - l + 1;
    }
    buf.fill(1, rowOff + l, rowOff + inL);
    buf.fill(1, rowOff + inR + 1, rowOff + r + 1);
    return 2 * (inL - l);
  }

  // O(h) exact analytical interval rasterizer for 2D circles & ellipses
  function compute2D(rawW, rawH, rawStyle = 'thin') {
    const w = clamp(rawW, 3, 151);
    const h = clamp(rawH, 3, 151);
    const st = normalizeStyle(rawStyle);
    const cx = (w - 1) / 2, cy = (h - 1) / 2, rx = w / 2, ry = h / 2;

    for (let y = 0; y < ((h + 1) >> 1); y++) {
      const dy = (y - cy) / ry, dy2 = dy * dy;
      const rem = LIM_2D - dy2;
      let x = w;
      if (rem >= 0) {
        x = Math.max(0, Math.ceil(cx - rx * Math.sqrt(rem)));
        while (x > 0) { const dx = (x - 1 - cx) / rx; if (dx * dx + dy2 <= LIM_2D) x--; else break; }
        while (x <= cx) { const dx = (x - cx) / rx; if (dx * dx + dy2 > LIM_2D) x++; else break; }
        if (x > cx) x = w;
      }
      xLBuf2D[y] = xLBuf2D[h - 1 - y] = x;
    }

    const grid = new Uint8Array(w * h);
    let count = 0;
    const pad = st === 'thick' ? 1 : 0;
    for (let y = 0; y < h; y++) {
      const l = xLBuf2D[y];
      if (l >= w) continue;
      let inL = w;
      if (st !== 'filled') {
        const adj = Math.max(y > 0 ? xLBuf2D[y - 1] : w, y + 1 < h ? xLBuf2D[y + 1] : w) + pad;
        inL = l + 1 > adj ? l + 1 : adj;
      }
      count += fillSymmetricSpan(grid, y * w, w, l, inL);
    }
    return { grid, count, w, h, style: st };
  }

  // O(d^2 / 4) exact octahedral-symmetry interval voxel slicer for 3D domes & spheres
  function compute3D(diameter, isDome, rawStyle = 'thin') {
    const d = clamp(diameter, 5, 81);
    const st = normalizeStyle(rawStyle);
    const c = (d - 1) / 2, thresh = d / 2 - 0.01, thresh2 = thresh * thresh;
    const yStart = isDome ? (d >> 1) : 0;
    const numLayers = d - yStart;
    const half = (d - 1) >> 1;
    const xL = xLBuf3D;

    for (let y = 0; y <= half; y++) {
      const dy = y - c, dy2 = dy * dy, ym = d - 1 - y;
      for (let z = y; z <= half; z++) {
        const dz = z - c, r2 = dy2 + dz * dz, rem = thresh2 - r2;
        let x = d;
        if (rem >= 0) {
          x = Math.max(0, Math.ceil(c - Math.sqrt(rem)));
          while (x > 0) { const dx = x - 1 - c; if (dx * dx + r2 <= thresh2) x--; else break; }
          while (x <= c) { const dx = x - c; if (dx * dx + r2 > thresh2) x++; else break; }
          if (x > c) x = d;
        }
        const zm = d - 1 - z;
        xL[y * d + z] = xL[y * d + zm] = xL[ym * d + z] = xL[ym * d + zm] = x;
        xL[z * d + y] = xL[z * d + ym] = xL[zm * d + y] = xL[zm * d + ym] = x;
      }
    }

    const layers = new Array(numLayers);
    const uniqueLayers = isDome ? numLayers : ((d + 1) >> 1);
    let totalBlocks = 0;

    for (let ly = 0; ly < uniqueLayers; ly++) {
      const y = yStart + ly, yOff = y * d;
      const slice = new Uint8Array(d * d);
      let count = 0;

      for (let z = 0; z <= half; z++) {
        const l = xL[yOff + z];
        if (l >= d) continue;
        let inL = d;
        if (st === 'thin') {
          inL = Math.max(
            l + 1,
            y > 0 ? xL[yOff - d + z] : d, y + 1 < d ? xL[yOff + d + z] : d,
            z > 0 ? xL[yOff + z - 1] : d, z + 1 < d ? xL[yOff + z + 1] : d
          );
        } else if (st === 'thick') {
          let mx = l;
          for (let dy = -1; dy <= 1 && mx < d; dy++) {
            const ny = y + dy;
            if (ny < 0 || ny >= d) { mx = d; break; }
            for (let dz = -1; dz <= 1; dz++) {
              const nz = z + dz;
              const v = (nz < 0 || nz >= d) ? d : xL[ny * d + nz];
              if (v > mx) mx = v;
            }
          }
          inL = mx + 1;
        }
        const zm = d - 1 - z;
        const wrote = fillSymmetricSpan(slice, z * d, d, l, inL);
        count += wrote;
        if (zm !== z) count += fillSymmetricSpan(slice, zm * d, d, l, inL);
      }

      layers[ly] = { slice, count };
      totalBlocks += count;
      if (!isDome && d - 1 - ly !== ly) {
        layers[d - 1 - ly] = { slice: slice.slice(), count };
        totalBlocks += count;
      }
    }
    return { d, numLayers, totalBlocks, layers, style: st, isDome: Boolean(isDome) };
  }

  function getCached3D(diameter, isDome, rawStyle = 'thin') {
    const d = clamp(diameter, 5, 81), st = normalizeStyle(rawStyle);
    const key = `${d}:${isDome ? 1 : 0}:${st}`;
    let hit = cache3D.get(key);
    if (hit) { cache3D.delete(key); cache3D.set(key, hit); return hit; }
    hit = compute3D(d, isDome, st);
    if (cache3D.size >= 16) cache3D.delete(cache3D.keys().next().value);
    cache3D.set(key, hit);
    return hit;
  }

  function getSegmentRuns(grid, w, h) {
    if (!grid || w <= 0 || h <= 0 || grid.length < w * h) return '';
    const segs = [];
    for (let y = 0; y < ((h + 1) >> 1); y++) {
      let c = 0;
      for (let x = w >> 1, base = y * w; x < w; x++) c += grid[base + x] ? 1 : 0;
      if (c > 0) {
        if (segs.length === 12) return segs.join(' → ') + ' …';
        segs.push(c);
      }
    }
    return segs.join(' → ');
  }

  function buildSvg(gw, gh, grid) {
    const w = clamp(gw, 3, 151), h = clamp(gh, 3, 151), c = 16;
    const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w * c} ${h * c}"><rect width="${w * c}" height="${h * c}" fill="#070e14"/>`];
    if (grid && grid.length >= w * h) {
      for (let y = 0; y < h; y++) {
        const row = y * w, py = y * c + 1;
        for (let x = 0; x < w; x++) {
          if (grid[row + x]) parts.push(`<rect x="${x * c + 1}" y="${py}" width="14" height="14" fill="#34d399"/>`);
        }
      }
    }
    parts.push('</svg>');
    return parts.join('');
  }

  function formatStats(state, totalBlocks, layerBlocks, isZh) {
    const total = Math.max(0, Math.round(Number(totalBlocks) || 0));
    const stacks = Math.ceil(total / 64);
    const shulkers = (total / 1728).toFixed(2);
    const cw = state.width & 1 ? 1 : 2, ch = state.height & 1 ? 1 : 2;
    const centerText = cw === 1 && ch === 1
      ? (isZh ? '单格中心(奇数) ✓' : '1-Block Odd ✓')
      : cw === 2 && ch === 2
        ? (isZh ? '2×2 中心(偶数)' : '2×2 Even')
        : (isZh ? `${cw}×${ch} 中心(混奇偶)` : `${cw}×${ch} Mixed`);
    return {
      totalText: total.toLocaleString(), stacks, shulkers, centerText,
      stacksText: isZh ? `${stacks} 组 (${shulkers} 盒)` : `${stacks} (${shulkers} SB)`,
      layerText: state.is3D ? `${layerBlocks} (Y=${state.layerY})` : `${state.width} × ${state.height}`,
    };
  }

  function parseUrlState(search) {
    const qs = new URLSearchParams(search || '');
    const mode = normalizeMode(qs.get('mode'));
    const w = qs.get('w') || undefined;
    const h = qs.get('h') || undefined;
    return normalizeState({
      mode, width: w ?? 21,
      height: mode === 'circle' ? (h ?? w ?? 21) : (w ?? 21),
      style: qs.get('style') || 'thin', layerY: (qs.get('y') || undefined) ?? 1,
    });
  }

  function buildShareUrl(href, rawState) {
    const st = normalizeState(rawState);
    const u = new URL(href, 'https://acfun233333-boop.github.io/minecraft-circle-generator/');
    u.searchParams.set('mode', st.mode);
    u.searchParams.set('w', String(st.width));
    u.searchParams.set('h', String(st.height));
    u.searchParams.set('style', st.style);
    if (st.is3D) u.searchParams.set('y', String(st.layerY));
    else u.searchParams.delete('y');
    return u.toString();
  }

  function buildExportFilename(rawState, ext = 'png') {
    const st = normalizeState(rawState);
    return `minecraft-${st.mode}-${st.width}x${st.height}${st.is3D ? '-y' + st.layerY : ''}.${ext === 'svg' ? 'svg' : 'png'}`;
  }

  function drawBlueprint(ctx, canvas, state, activeGrid, ghostGrid) {
    const SIZE = 720, PAD = 28, gw = state.width, gh = state.height;
    if (canvas.width !== SIZE) canvas.width = SIZE;
    if (canvas.height !== SIZE) canvas.height = SIZE;
    const cell = (SIZE - PAD * 2) / Math.max(gw, gh);
    const offX = (SIZE - gw * cell) / 2, offY = (SIZE - gh * cell) / 2;
    const bw = Math.max(1, cell - 1.2);

    ctx.fillStyle = '#070e14';
    ctx.fillRect(0, 0, SIZE, SIZE);

    if (cell >= 5) {
      for (let p = 0; p < 2; p++) {
        ctx.fillStyle = p === 0 ? '#0c1720' : '#0a141c';
        ctx.beginPath();
        for (let y = 0; y < gh; y++) {
          const py = offY + y * cell + 0.4;
          for (let x = (y & 1) ^ p; x < gw; x += 2) ctx.rect(offX + x * cell + 0.4, py, cell - 0.8, cell - 0.8);
        }
        ctx.fill();
      }
    }

    const drawMask = (color, grid, exclude) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let y = 0; y < gh; y++) {
        const row = y * gw, py = offY + y * cell + 0.6;
        for (let x = 0; x < gw; x++) {
          if (grid[row + x] && (!exclude || !exclude[row + x])) ctx.rect(offX + x * cell + 0.6, py, bw, bw);
        }
      }
      ctx.fill();
    };
    if (ghostGrid) drawMask('rgba(56, 189, 248, 0.25)', ghostGrid, activeGrid);
    drawMask('#34d399', activeGrid, null);

    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(offX + (gw * cell) / 2, offY);
    ctx.lineTo(offX + (gw * cell) / 2, offY + gh * cell);
    ctx.moveTo(offX, offY + (gh * cell) / 2);
    ctx.lineTo(offX + gw * cell, offY + (gh * cell) / 2);
    ctx.stroke();

    if ((gw & 1) && (gh & 1) && cell >= 6) {
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2;
      ctx.strokeRect(offX + (gw >> 1) * cell + 1.5, offY + (gh >> 1) * cell + 1.5, cell - 3, cell - 3);
    }
  }

  const api = {
    MODES, STYLES, LIMITS, clamp, normalizeMode, normalizeStyle, normalizeState,
    compute2D, compute3D, getCached3D, clearCache: () => cache3D.clear(),
    getSegmentRuns, buildSvg, formatStats, parseUrlState, buildShareUrl,
    buildExportFilename, drawBlueprint,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof globalThis !== 'undefined') globalThis.MinecraftCircleEngine = api;
  if (typeof document === 'undefined') return;

  // Shared Matrix GA4 telemetry (generator + all static SEO/guide pages)
  if (!globalThis.__matrixGaBound) {
    globalThis.__matrixGaBound = true;
    const siteSlug = (location.pathname.split('/').filter(Boolean)[0]) || 'root';
    let lastToolTs = 0;
    const sendEvt = (name, params) => {
      try { if (typeof globalThis.gtag === 'function') globalThis.gtag('event', name, Object.assign({ site_slug: siteSlug }, params)); } catch {}
    };
    const sendTool = (lbl) => {
      const now = Date.now();
      if (now - lastToolTs > 4000) { lastToolTs = now; sendEvt('tool_use', { action_label: lbl.slice(0, 60) }); }
    };
    document.addEventListener('click', (e) => {
      const a = e.target?.closest?.('a[href]');
      if (a) {
        const href = a.getAttribute('href') || '';
        if (a.hasAttribute('data-matrix-link') || (href.includes('acfun233333-boop.github.io/') && !href.includes(`/${siteSlug}/`))) {
          const m = href.match(/github\.io\/([^\/?#]+)/);
          sendEvt('matrix_cross_click', { target_site: m ? m[1] : href, link_text: (a.textContent || '').trim().slice(0, 60) });
        }
        return;
      }
      const btn = e.target?.closest?.('button, [role="button"]');
      if (!btn) return;
      const lbl = (btn.id || btn.textContent || '').trim();
      if (/download|share|copy|png|export|certificate|challenge|导出|下载|分享|复制|证书/i.test(`${btn.id || ''} ${btn.textContent || ''}`)) {
        sendEvt('share_or_download', { action_label: lbl.slice(0, 60) });
      } else sendTool(lbl);
    }, { passive: true });
    document.addEventListener('change', (e) => {
      const el = e.target;
      if (el && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) sendTool(el.id || el.name || el.tagName);
    }, { passive: true });
  }

  const $ = (id) => document.getElementById(id);
  const canvas = $('bpCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const IS_ZH = /^zh/i.test(document.documentElement.lang || '');

  let state = parseUrlState(location.search);
  let lastRender = null;
  const setText = (id, val) => { const el = $(id); if (el) el.textContent = val; };
  const toggleGroup = (sel, attr, active) => document.querySelectorAll(sel).forEach((x) => x.classList.toggle('active', x.dataset[attr] === active));
  const toast = (msg) => { const t = $('toast'); if (t) { t.textContent = msg; setTimeout(() => { if (t.textContent === msg) t.textContent = ''; }, 3000); } };

  function render() {
    state = normalizeState(state);
    $('layerCtrl')?.classList.toggle('hidden', !state.is3D);
    $('heightField')?.classList.toggle('hidden', state.is3D);

    let activeGrid, ghostGrid = null, layerBlocks = 0, totalBlocks = 0;
    if (state.is3D) {
      const res3d = getCached3D(state.width, state.mode === 'dome', state.style);
      const sl = $('layerSlider');
      if (sl) { sl.max = String(res3d.numLayers); sl.value = String(state.layerY); }
      setText('layerVal', `${state.layerY} / ${res3d.numLayers}`);
      activeGrid = res3d.layers[state.layerY - 1].slice;
      ghostGrid = state.layerY > 1 ? res3d.layers[state.layerY - 2].slice : null;
      layerBlocks = res3d.layers[state.layerY - 1].count;
      totalBlocks = res3d.totalBlocks;
    } else {
      const res2d = compute2D(state.width, state.height, state.style);
      activeGrid = res2d.grid;
      layerBlocks = totalBlocks = res2d.count;
    }

    drawBlueprint(ctx, canvas, state, activeGrid, ghostGrid);
    const stats = formatStats(state, totalBlocks, layerBlocks, IS_ZH);
    const runsStr = getSegmentRuns(activeGrid, state.width, state.height);
    setText('statTotal', stats.totalText);
    setText('statStacks', stats.stacksText);
    setText('statLayer', stats.layerText);
    setText('statCenter', stats.centerText);
    setText('runsCode', runsStr);
    lastRender = { state, activeGrid, totalBlocks, layerBlocks, runsStr };
  }

  function syncInputs() {
    state = normalizeState(state);
    const [lo, hi] = LIMITS[state.mode];
    const inW = $('inW'), inH = $('inH'), rangeW = $('rangeW');
    if (inW) { inW.min = String(lo); inW.max = String(hi); inW.value = String(state.width); }
    if (inH) inH.value = String(state.height);
    if (rangeW) { rangeW.min = String(lo); rangeW.max = String(Math.min(101, hi)); rangeW.value = String(Math.min(101, state.width)); }
    setText('wLbl', IS_ZH ? `${state.width} 格` : `${state.width} blocks`);
    setText('hLbl', IS_ZH ? `${state.height} 格` : `${state.height} blocks`);
    toggleGroup('.mode-tab', 'mode', state.mode);
    toggleGroup('[data-style]', 'style', state.style);
    render();
  }

  const updateWidth = (val, cap) => {
    const [lo, hi] = LIMITS[state.mode];
    const w = clamp(val, lo, cap ? Math.min(cap, hi) : hi);
    state = normalizeState({ ...state, width: w, height: (state.lockCircle || state.is3D) ? w : state.height });
    syncInputs();
  };

  document.querySelectorAll('.mode-tab').forEach((b) => b.addEventListener('click', () => {
    const m = normalizeMode(b.dataset.mode);
    state = normalizeState({ ...state, mode: m, layerY: m === state.mode ? state.layerY : 1 });
    syncInputs();
  }));
  document.querySelectorAll('[data-style]').forEach((b) => b.addEventListener('click', () => {
    state = normalizeState({ ...state, style: b.dataset.style });
    toggleGroup('[data-style]', 'style', state.style);
    render();
  }));
  $('inW')?.addEventListener('input', () => updateWidth($('inW').value));
  $('rangeW')?.addEventListener('input', () => updateWidth($('rangeW').value, 101));
  $('inH')?.addEventListener('input', () => {
    state = normalizeState({ ...state, height: clamp($('inH').value, 3, 151) });
    syncInputs();
  });
  $('layerSlider')?.addEventListener('input', () => { state = normalizeState({ ...state, layerY: $('layerSlider').value }); render(); });
  $('layerPrev')?.addEventListener('click', () => { state = normalizeState({ ...state, layerY: state.layerY - 1 }); render(); });
  $('layerNext')?.addEventListener('click', () => { state = normalizeState({ ...state, layerY: state.layerY + 1 }); render(); });
  document.querySelectorAll('.preset-btn[data-p]').forEach((btn) => btn.addEventListener('click', () => {
    const [mode, width, height, style] = btn.dataset.p.split(',');
    state = normalizeState({ mode, width, height, style: style || 'thin', layerY: 1 });
    syncInputs();
  }));

  const triggerDownload = (url, name, revoke) => {
    const a = document.createElement('a');
    a.download = name; a.href = url; a.click();
    if (revoke) setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  $('btnPng')?.addEventListener('click', () => {
    triggerDownload(canvas.toDataURL('image/png'), buildExportFilename(state, 'png'), false);
    toast(IS_ZH ? '已下载高清 PNG 建筑蓝图！' : 'Downloaded high-res PNG blueprint!');
  });
  $('btnSvg')?.addEventListener('click', () => {
    if (!lastRender) return;
    const svg = buildSvg(lastRender.state.width, lastRender.state.height, lastRender.activeGrid);
    triggerDownload(URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })), buildExportFilename(state, 'svg'), true);
    toast(IS_ZH ? '已下载无损 SVG 矢量蓝图！' : 'Downloaded crisp SVG vector blueprint!');
  });
  $('btnCopy')?.addEventListener('click', () => {
    if (!lastRender) return;
    const { state: s, totalBlocks, runsStr } = lastRender;
    const txt = `Minecraft ${s.mode.toUpperCase()} ${s.width}x${s.height} (${s.style}): ${totalBlocks} blocks (${Math.ceil(totalBlocks / 64)} stacks) | Top-right quadrant runs: ${runsStr}`;
    navigator.clipboard?.writeText(txt)?.catch(() => {});
    toast(IS_ZH ? '已复制方块数量与象限分段计数！' : 'Copied block count & quadrant build runs!');
  });
  $('btnShare')?.addEventListener('click', () => {
    navigator.clipboard?.writeText(buildShareUrl(location.href, state))?.catch(() => {});
    toast(IS_ZH ? '已复制可分享的蓝图链接！' : 'Shareable blueprint link copied!');
  });

  syncInputs();
})();
