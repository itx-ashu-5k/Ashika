/*
 * Ashika — Animated ASCII Portrait (HD, 60fps Lag-Free)
 * ------------------------------------------------------
 * - HD Sobel edge-aware ASCII grid, capped & style-sorted for fast rendering
 * - Offscreen staticCanvas cache after intro reveal -> silky 60fps on mobile & PC
 * - Gap-free iris tracking on PC mouse only (disabled on phone touch)
 * - Reel-matched asymmetric smooth almond eye blink + natural hair & breathing
 */
(() => {
  "use strict";

  const RAMP = " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$";
  const BG_RAMP = " .,:;~-";
  const SCRAMBLE = "!<>-_\\/[]{}=+*^?#%@$&01";
  const FONT = "'Courier New', ui-monospace, Menlo, monospace";
  const CHAR_ASPECT = 0.6;
  const REVEAL_SECONDS = 2.4;
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const isNarrow = window.innerWidth < 640;

  const CFG = {
    charSize: isNarrow ? 3.2 : 4.6,
    sharpness: 2.2,
    contrast: 1.35,
    brightness: 0.05,
    bloom: 0.10,
    feather: 10,
    bgThresh: 0.80,
  };

  const canvas = document.getElementById("portrait");
  const ctx = canvas.getContext("2d", { alpha: false });

  const settings = window.PORTRAIT_SETTINGS || {};
  let theme = "dark";
  let image = null;
  let cells = [];
  let staticCells = [];
  let liveCells = []; // hair + eyes drawn every frame
  let grid = [];
  let eyes = [];
  let cols = 0, rows = 0, cellW = 0, cellH = 0, offsetX = 0, offsetY = 0;
  let toneLo = 0, toneHi = 1;
  let stage = { x: 0, y: 0, w: 0, h: 0, dpr: 1 };
  let bg = { cols: 0, rows: 0, w: 0, h: 0, skip: null };
  let mouseRadius = 180;
  let startTime = performance.now();
  let debug = false;

  // Offscreen caches for 60fps mobile performance
  const staticCanvas = document.createElement("canvas");
  const sctx = staticCanvas.getContext("2d");
  const vignetteCanvas = document.createElement("canvas");
  const vctx = vignetteCanvas.getContext("2d");
  const bloomCanvas = document.createElement("canvas");
  const bctx = bloomCanvas.getContext("2d");

  const mouse = { x: 0, y: 0, sx: 0, sy: 0, active: false, presence: 0 };
  const gaze = { x: 0, y: 0 };
  const ripples = [];
  const dust = Array.from({ length: 50 }, () => ({
    x: Math.random(), y: Math.random(), s: 0.2 + Math.random() * 0.8, p: Math.random() * 6.28,
  }));

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const easeOut = (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
  const hash = (a, b, c = 0) => {
    const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
    return s - Math.floor(s);
  };

  const pointInPoly = (x, y, poly) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };

  function build() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const W = window.innerWidth, H = window.innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = W + "px";
    canvas.style.height = H + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    stage = { x: 0, y: 0, w: W, h: H, dpr };
    if (!image) return;

    const imgAspect = image.width / image.height;
    const portraitH = W >= H
      ? stage.h * (imgAspect > 1 ? 0.96 : 1.02)
      : Math.min(stage.h * 0.88, (stage.w * 0.98) / imgAspect);

    rows = clamp(Math.round(portraitH / CFG.charSize), 45, 210);
    cols = Math.max(20, Math.round((rows * imgAspect) / CHAR_ASPECT));
    cellH = portraitH / rows;
    cellW = cellH * CHAR_ASPECT;
    offsetX = stage.x + (stage.w - cols * cellW) / 2;
    offsetY = W >= H
      ? stage.y + Math.max(8, (stage.h - rows * cellH) * 0.35)
      : stage.y + (stage.h - rows * cellH) * 0.45;
    mouseRadius = Math.max(100, stage.h * 0.16);

    const off = document.createElement("canvas");
    off.width = cols; off.height = rows;
    const octx = off.getContext("2d", { willReadFrequently: true });
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = "high";
    octx.drawImage(image, 0, 0, cols, rows);
    const px = octx.getImageData(0, 0, cols, rows).data;

    const lumBuf = new Float32Array(cols * rows);
    for (let i = 0; i < cols * rows; i++) {
      const j = i * 4;
      lumBuf[i] = (0.299 * px[j] + 0.587 * px[j + 1] + 0.114 * px[j + 2]) / 255;
    }
    const lumAt = (c, r) => lumBuf[clamp(r, 0, rows - 1) * cols + clamp(c, 0, cols - 1)];
    const localMean = (c, r) => {
      let sum = 0, n = 0;
      for (let y = r - 2; y <= r + 2; y++) {
        for (let x = c - 3; x <= c + 3; x++) { sum += lumAt(x, y); n++; }
      }
      return sum / n;
    };

    const isBackdrop = (c, r) => {
      const j = (r * cols + c) * 4;
      if (px[j + 3] < 190) return true;
      const sat = Math.max(px[j], px[j + 1], px[j + 2]) - Math.min(px[j], px[j + 1], px[j + 2]);
      return lumBuf[r * cols + c] > CFG.bgThresh && sat < 36;
    };
    const bgMask = new Uint8Array(cols * rows);
    const stack = [];
    for (let c = 0; c < cols; c++) stack.push(c, 0, c, rows - 1);
    for (let r = 0; r < rows; r++) stack.push(0, r, cols - 1, r);
    while (stack.length) {
      const r = stack.pop(), c = stack.pop();
      if (c < 0 || r < 0 || c >= cols || r >= rows || bgMask[r * cols + c] || !isBackdrop(c, r)) continue;
      bgMask[r * cols + c] = 1;
      stack.push(c + 1, r, c - 1, r, c, r + 1, c, r - 1);
    }
    const bgAt = (c, r) => (c < 0 || r < 0 || c >= cols || r >= rows) ? r < rows : bgMask[r * cols + c];

    const face = settings.face || { x: 0.385, y: 0.400, w: 0.195, h: 0.240 };
    const fcx = face.x * cols, fcy = face.y * rows;
    cells = [];
    grid = Array.from({ length: rows }, () => new Array(cols).fill(null));

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const i = idx * 4;
        if (bgAt(c, r)) continue;
        if ((bgAt(c - 1, r) || bgAt(c + 1, r) || bgAt(c, r - 1) || bgAt(c, r + 1)) && lumBuf[idx] > 0.72) continue;

        const R = px[i], G = px[i + 1], B = px[i + 2];
        const base = lumBuf[idx];
        const detail = base - localMean(c, r);

        const gx = -lumAt(c - 1, r - 1) + lumAt(c + 1, r - 1)
                   - 2 * lumAt(c - 1, r) + 2 * lumAt(c + 1, r)
                   - lumAt(c - 1, r + 1) + lumAt(c + 1, r + 1);
        const gy = -lumAt(c - 1, r - 1) - 2 * lumAt(c, r - 1) - lumAt(c + 1, r - 1)
                   + lumAt(c - 1, r + 1) + 2 * lumAt(c, r + 1) + lumAt(c + 1, r + 1);
        const edge = Math.min(1, Math.hypot(gx, gy) * 0.45);
        const lum = clamp(base + detail * CFG.sharpness - edge * CFG.sharpness * 0.14, 0, 1);

        const cell = { c, r, R, G, B, lum, base, fade: 1 };
        const fd = Math.hypot((c - fcx) / (face.w * cols), (r - fcy) / (face.h * rows));
        const onBody = (settings.body || []).some((poly) => pointInPoly(c / cols, r / rows, poly));
        cell.hair = fd > 1 && base < 0.34 && !onBody
          ? clamp((fd - 1) * 1.35, 0, 1) * smooth(fcy - face.h * rows, rows * 0.7, r)
          : 0;
        cell.body = r / rows;
        cell.delay = 0.20 + clamp(fd / 3.2, 0, 1) * (REVEAL_SECONDS - 0.9) + hash(c, r) * 0.40;
        cell.seed = hash(r, c, 7);

        if (cell.hair) {
          const strand = Math.floor((c + Math.sin(r * 0.08) * 2.5) / 1.8);
          cell.sPhase = hash(strand, 1) * 6.283;
          cell.sSpeed = 0.6 + hash(strand, 2) * 0.8;
          cell.strand = strand;
          cell.windSide = smooth(face.x - 0.05, face.x + 0.3, c / cols);
        }
        cells.push(cell);
        grid[r][c] = cell;
      }
    }

    // Lightweight drifting backdrop
    bg.h = Math.max(22, cellH * 4.5);
    bg.w = bg.h * CHAR_ASPECT;
    bg.cols = Math.ceil(stage.w / bg.w);
    bg.rows = Math.ceil(stage.h / bg.h);
    bg.skip = new Uint8Array(bg.cols * bg.rows);
    for (let r = 0; r < bg.rows; r++) {
      for (let c = 0; c < bg.cols; c++) {
        const gc = Math.floor((stage.x + (c + 0.5) * bg.w - offsetX) / cellW);
        const gr = Math.floor((stage.y + (r + 0.5) * bg.h - offsetY) / cellH);
        if (grid[gr] && grid[gr][gc]) bg.skip[r * bg.cols + c] = 1;
      }
    }

    if (cells.length) {
      const sorted = cells.map((k) => k.lum).sort((a, b) => a - b);
      toneLo = sorted[Math.floor(sorted.length * 0.02)] ?? 0;
      toneHi = sorted[Math.floor(sorted.length * 0.98)] ?? 1;
      if (toneHi - toneLo < 0.1) { toneLo = 0; toneHi = 1; }
    }

    const FEATHER = Math.max(0, Math.round(CFG.feather / cellH));
    if (FEATHER > 0) {
      const dist = new Float32Array(cols * rows).fill(FEATHER);
      const queue = [];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          if (bgMask[i]) { dist[i] = 0; queue.push(i); }
          else {
            const edge = Math.min(c + 1, cols - c, r + 1, rows - r);
            if (edge < FEATHER) { dist[i] = edge; queue.push(i); }
          }
        }
      }
      for (let q = 0; q < queue.length; q++) {
        const i = queue[q], c = i % cols, r = (i / cols) | 0, d = dist[i] + 1;
        if (d >= FEATHER) continue;
        for (const j of [c > 0 ? i - 1 : -1, c < cols - 1 ? i + 1 : -1, r > 0 ? i - cols : -1, r < rows - 1 ? i + cols : -1]) {
          if (j >= 0 && dist[j] > d) { dist[j] = d; queue.push(j); }
        }
      }
      for (const k of cells) {
        const f = smooth(0, FEATHER, dist[k.r * cols + k.c]);
        k.fade = f;
        if (k.hair) {
          const loose = f < 0.9;
          const active = hash(k.strand, 4) > 0.72 || (loose && hash(k.strand, 5) > 0.4);
          k.sAmp = active ? (0.6 + hash(k.strand, 3) * 0.9) * (0.3 + 0.7 * k.windSide) : 0.08;
        }
      }
    }

    addFlyaways();
    applyTheme();
    buildEyes();
    splitAndBakeStatic();
    bakeVignette();
  }

  function addFlyaways() {
    const SUB = 4, w = cols * SUB, h = rows * SUB;
    const hi = document.createElement("canvas");
    hi.width = w; hi.height = h;
    const hctx = hi.getContext("2d", { willReadFrequently: true });
    hctx.drawImage(image, 0, 0, w, h);
    const d = hctx.getImageData(0, 0, w, h).data;
    const dark = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const j = i * 4;
      if (d[j + 3] < 128) continue;
      if ((0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]) / 255 < 0.78) dark[i] = 1;
    }
    const face = settings.face || { x: 0.385 };
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (grid[r][c]) continue;
        let touching = false;
        for (let y = r - 1; y <= r + 1 && !touching; y++) {
          for (let x = c - 1; x <= c + 1; x++) if (grid[y]?.[x]) { touching = true; break; }
        }
        if (touching) continue;
        let n = 0, R = 0, G = 0, B = 0;
        for (let y = r * SUB; y < (r + 1) * SUB; y++) {
          for (let x = c * SUB; x < (c + 1) * SUB; x++) {
            const i = y * w + x;
            if (dark[i]) { n++; R += d[i * 4]; G += d[i * 4 + 1]; B += d[i * 4 + 2]; }
          }
        }
        const cover = n / (SUB * SUB);
        if (cover < 0.06 || cover > 0.55) continue;
        let m = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
        for (let y = (r - 1) * SUB; y < (r + 2) * SUB; y++) {
          for (let x = (c - 1) * SUB; x < (c + 2) * SUB; x++) {
            if (x < 0 || y < 0 || x >= w || y >= h || !dark[y * w + x]) continue;
            const X = x * CHAR_ASPECT, Y = y;
            m++; sx += X; sy += Y; sxx += X * X; syy += Y * Y; sxy += X * Y;
          }
        }
        const mx = sx / m, my = sy / m;
        const cxx = sxx / m - mx * mx, cyy = syy / m - my * my, cxy = sxy / m - mx * my;
        const angle = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
        const spread = Math.sqrt((cxx - cyy) ** 2 + 4 * cxy * cxy) / (cxx + cyy + 1e-6);
        let ch = "~";
        if (spread > 0.35) {
          const a = ((angle % Math.PI) + Math.PI) % Math.PI;
          ch = a < Math.PI / 8 || a > (7 * Math.PI) / 8 ? "-" : a < (3 * Math.PI) / 8 ? "\\" : a < (5 * Math.PI) / 8 ? "|" : "/";
        }
        const strand = Math.floor((c + Math.sin(r * 0.08) * 2.5) / 1.8);
        cells.push({
          c, r, R: R / n, G: G / n, B: B / n, lum: 0.25, base: 0.25, wisp: ch,
          fade: clamp(cover * 2.0, 0.22, 0.8),
          hair: 1, strand, body: r / rows,
          sPhase: hash(strand, 1) * 6.283, sSpeed: 0.6 + hash(strand, 2) * 0.8,
          sAmp: (0.7 + hash(strand, 3) * 0.8) * (0.4 + 0.6 * smooth(face.x - 0.05, face.x + 0.3, c / cols)),
          delay: 0.25 + (REVEAL_SECONDS - 0.9) + hash(c, r) * 0.40, seed: hash(r, c, 7),
        });
      }
    }
  }

  function applyTheme() {
    document.body.dataset.theme = theme;
    const dark = theme === "dark";
    const sat = 1.18;

    for (const cell of cells) {
      const norm = clamp((cell.lum - toneLo) / (toneHi - toneLo || 1), 0, 1);
      const adj = clamp((norm - 0.5) * CFG.contrast + 0.5 + CFG.brightness, 0, 1);
      const n = dark ? Math.pow(adj, 0.92) : Math.pow(1 - adj, 0.95);
      const ink = (0.04 + 0.96 * n) * (0.4 + 0.6 * cell.fade);
      cell.ink = ink;
      cell.ch = cell.wisp || RAMP[clamp(Math.round(ink * (RAMP.length - 1)), 0, RAMP.length - 1)];

      const { R, G, B } = cell;
      const grey = (R + G + B) / 3;
      let r = grey + (R - grey) * sat, g = grey + (G - grey) * sat, b = grey + (B - grey) * sat;
      const m = Math.max(r, g, b, 1);
      const value = dark ? 48 + ink * 207 : 210 - ink * 200;
      r = clamp((r / m) * value, 0, 255) & 0xf8;
      g = clamp((g / m) * value, 0, 255) & 0xf8;
      b = clamp((b / m) * value, 0, 255) & 0xf8;
      cell.color = `rgb(${r},${g},${b})`;
      cell.alphaQ = Math.round(cell.fade * 10) / 10;
    }

    // Sort cells by alpha + color so Canvas fillStyle changes ~150x instead of ~15,000x
    cells.sort((a, b) => (a.alphaQ - b.alphaQ) || (a.color < b.color ? -1 : a.color > b.color ? 1 : 0));
  }

  function buildEyes() {
    eyes = (settings.eyes || []).map((e) => {
      const cx = e.x * cols, cy = e.y * rows;
      const rx = Math.max(2.5, (e.w * cols) / 2);
      const ry = Math.max(2.0, (e.h * rows) / 2);
      const list = [];

      for (let r = Math.floor(cy - ry); r <= Math.ceil(cy + ry); r++) {
        for (let c = Math.floor(cx - rx); c <= Math.ceil(cx + rx); c++) {
          const cell = grid[r] && grid[r][c];
          if (!cell) continue;
          const u = (c - cx) / rx, v = (r - cy) / ry;
          if (u * u + v * v <= 1) list.push(cell);
        }
      }

      const byLum = [...list].sort((a, b) => a.base - b.base);
      const sclera = byLum[Math.floor(byLum.length * 0.8)] || { ch: "o", color: "rgb(212,204,200)" };

      let ixSum = 0, iySum = 0, iwSum = 0;
      for (const cell of list) {
        const u = (cell.c - cx) / rx, v = (cell.r - cy) / ry;
        if (Math.abs(u) < 0.78 && Math.abs(v) < 0.8 && cell.base < 0.56) {
          const wt = 0.56 - cell.base;
          ixSum += cell.c * wt; iySum += cell.r * wt; iwSum += wt;
        }
      }
      const irisCx = iwSum > 0 ? ixSum / iwSum : cx;
      const irisCy = iwSum > 0 ? iySum / iwSum : cy;
      const irisRx = Math.max(1.8, ry * 0.95 / CHAR_ASPECT);
      const irisRy = Math.max(1.5, ry * 0.95);

      const lidCandidates = [];
      for (let r = Math.round(cy - ry * 1.85); r <= Math.round(cy - ry * 1.15); r++) {
        for (let c = Math.round(cx - rx * 0.65); c <= Math.round(cx + rx * 0.65); c++) {
          const cell = grid[r]?.[c];
          if (cell && cell.base > 0.50) lidCandidates.push(cell);
        }
      }
      lidCandidates.sort((a, b) => a.base - b.base);
      const fallbackLid = lidCandidates[Math.floor(lidCandidates.length * 0.5)] || sclera;

      const sampleColSkin = (c, rStart, rEnd) => {
        const lo = Math.min(rStart, rEnd), hi = Math.max(rStart, rEnd);
        for (let r = lo; r <= hi; r++) {
          const cell = grid[r]?.[c];
          if (cell && cell.base > 0.46) return cell;
        }
        return fallbackLid;
      };

      const eyeObj = { cells: list, cx, cy, rx, ry, irisCx, irisCy, irisRx, irisRy, sclera, lid: fallbackLid };
      for (const cell of list) {
        const u = (cell.c - cx) / rx, v = (cell.r - cy) / ry;
        const irDist = Math.hypot((cell.c - irisCx) / irisRx, (cell.r - irisCy) / irisRy);
        const upperLid = sampleColSkin(cell.c, Math.round(cy - ry * 1.15), Math.round(cy - ry * 1.75));
        const lowerLid = sampleColSkin(cell.c, Math.round(cy + ry * 1.10), Math.round(cy + ry * 1.60));
        cell.eye = { u, v, isIris: irDist <= 1.05, upperLid, lowerLid, eye: eyeObj };
      }
      return eyeObj;
    });
  }

  // Split cells into static face/body (pre-baked to staticCanvas) and live hair/eyes
  function splitAndBakeStatic() {
    staticCells = [];
    liveCells = [];
    for (const cell of cells) {
      if (cell.hair || cell.eye) liveCells.push(cell);
      else staticCells.push(cell);
    }

    const { w: W, h: H, dpr } = stage;
    staticCanvas.width = Math.round(W * dpr);
    staticCanvas.height = Math.round(H * dpr);
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    sctx.clearRect(0, 0, W, H);
    sctx.font = `${cellH * 1.05}px ${FONT}`;
    sctx.textBaseline = "top";

    let lastColor = "", lastAlpha = -1;
    for (const cell of staticCells) {
      if (cell.ch === " " || cell.alphaQ <= 0.02) continue;
      if (cell.color !== lastColor) { sctx.fillStyle = cell.color; lastColor = cell.color; }
      if (cell.alphaQ !== lastAlpha) { sctx.globalAlpha = cell.alphaQ; lastAlpha = cell.alphaQ; }
      sctx.fillText(cell.ch, offsetX + cell.c * cellW, offsetY + cell.r * cellH);
    }
    sctx.globalAlpha = 1;
  }

  function bakeVignette() {
    const { w: W, h: H } = stage;
    vignetteCanvas.width = W;
    vignetteCanvas.height = H;
    const dark = theme === "dark";
    const cx = W / 2, cy = H / 2;
    const vig = vctx.createRadialGradient(cx, cy, H * 0.48, cx, cy, W * 0.72);
    vig.addColorStop(0, "rgba(0,0,0,0)");
    vig.addColorStop(1, dark ? "rgba(0,0,0,0.48)" : "rgba(0,0,0,0.18)");
    vctx.clearRect(0, 0, W, H);
    vctx.fillStyle = vig;
    vctx.fillRect(0, 0, W, H);
  }

  function blinkAmount(t) {
    const period = 3.8;
    const n = Math.floor(t / period);
    const local = t - n * period - hash(n, 3) * 1.1;
    const one = (x) => {
      if (x <= 0 || x >= 0.44) return 0;
      if (x < 0.15) {
        const s = x / 0.15;
        return s * s * (3 - 2 * s);
      }
      if (x < 0.22) return 1;
      const s = (x - 0.22) / 0.22;
      return Math.pow(1 - s, 2.1);
    };
    return Math.max(one(local), hash(n, 9) > 0.68 ? one(local - 0.56) : 0);
  }

  function drawCellList(list, t, nowParams) {
    const { mx, my, R, pres, rippleWorld, breathe, motion, chestX, dark, wind, blink, revealDone } = nowParams;
    ctx.font = `${cellH * 1.05}px ${FONT}`;
    ctx.textBaseline = "top";
    let lastColor = "", lastAlpha = -1;
    const glowing = [];

    for (let idx = 0; idx < list.length; idx++) {
      const cell = list[idx];
      let ch = cell.ch, color = cell.color, alpha = cell.alphaQ;
      let p = 1;
      if (!revealDone) {
        p = (t - cell.delay) / 0.65;
        if (p <= 0) continue;
        if (p < 1) {
          alpha = Math.round(alpha * p * 10) / 10;
          ch = SCRAMBLE[(Math.floor(t * 28 + cell.seed * 100)) % SCRAMBLE.length];
        }
      }
      if (ch === " " || alpha <= 0.02) continue;

      let x = offsetX + cell.c * cellW;
      let y = offsetY + cell.r * cellH;
      let glow = 0;

      const lower = smooth(0.45, 1, cell.body);
      y -= breathe * 2.8 * lower;
      x += (x - chestX) * 0.005 * breathe * lower + Math.sin(t * 0.55) * 1.3 * lower * motion;

      if (cell.hair) {
        const w = cell.hair * motion * cell.sAmp;
        const sp = cell.sSpeed, ph = cell.sPhase;
        const gust = Math.pow(0.5 + 0.5 * Math.sin(t * sp + ph - cell.r * 0.09), 2);
        const flutter = Math.sin(t * sp * 3.1 + cell.r * 0.35 + ph * 2) * 0.25;
        x += (wind.x * gust * 2.2 + flutter) * w * cellW;
        y += (wind.y * gust * 2.2) * w * cellH * 0.6;
      }

      if (cell.eye && p >= 1) {
        const eye = cell.eye.eye;
        const shiftC = Math.round(gaze.x * eye.rx * 0.34);
        const shiftR = Math.round(gaze.y * eye.ry * 0.28) + Math.round(blink * eye.ry * 0.22);

        if (shiftC !== 0 || shiftR !== 0) {
          const r2 = cell.eye.u * cell.eye.u + cell.eye.v * cell.eye.v;
          if (r2 <= 0.80) {
            const movedDist = Math.hypot(
              (cell.c - (eye.irisCx + shiftC)) / eye.irisRx,
              (cell.r - (eye.irisCy + shiftR)) / eye.irisRy
            );
            if (movedDist <= 1.05) {
              const src = grid[cell.r - shiftR]?.[cell.c - shiftC];
              if (src && src.eye && src.eye.eye === eye) {
                ch = src.ch;
                color = src.color;
              }
            } else if (cell.eye.isIris) {
              ch = eye.sclera.ch;
              color = eye.sclera.color;
            }
          }
        }

        if (blink > 0.02) {
          const u = cell.eye.u;
          const v = cell.eye.v;
          const arch = Math.sqrt(Math.max(0.05, 1 - u * u * 0.85));
          const meetV = 0.24 + 0.14 * (1 - u * u);
          const upperV = -arch + (meetV + arch) * blink;
          const lowerV = arch + (meetV - arch) * blink;
          const distTop = (v - upperV) * eye.ry;
          const distBot = (lowerV - v) * eye.ry;

          if (distTop < -0.22) {
            ch = cell.eye.upperLid.ch;
            color = cell.eye.upperLid.color;
          } else if (distBot < -0.18) {
            ch = cell.eye.lowerLid.ch;
            color = cell.eye.lowerLid.color;
          } else if (distTop < 0.42) {
            ch = Math.abs(u) > 0.52 ? "~" : "-";
            color = dark ? "#4c322b" : "#181212";
          }
        }
      }

      if (pres > 0.01) {
        const dx = x - mx, dy = y - my, d2 = dx * dx + dy * dy;
        if (d2 < R * R) {
          const d = Math.sqrt(d2) || 1;
          const f = Math.pow(1 - d2 / (R * R), 2) * pres;
          const wave = Math.sin(d * 0.09 - t * 6);
          const push = wave * f * 4.0 * motion;
          x += (dx / d) * push; y += (dy / d) * push;
          glow = Math.max(0, wave) * f * 0.45;
        }
      }

      for (let ri = 0; ri < rippleWorld.length; ri++) {
        const rp = rippleWorld[ri];
        const radius = rp.age * 420;
        const rdx = x - rp.x, rdy = y - rp.y, rd = Math.hypot(rdx, rdy);
        const band = 1 - Math.abs(rd - radius) / 50;
        if (band > 0) {
          const k = band * band * (1 - rp.age / 2.5);
          x += (rdx / (rd || 1)) * k * 9; y += (rdy / (rd || 1)) * k * 9;
          glow = Math.max(glow, k);
        }
      }

      if (color !== lastColor) { ctx.fillStyle = color; lastColor = color; }
      if (alpha !== lastAlpha) { ctx.globalAlpha = alpha; lastAlpha = alpha; }
      ctx.fillText(ch, x, y);
      if (glow > 0.05) glowing.push(ch, x, y, glow * cell.fade);
    }

    if (glowing.length) {
      ctx.fillStyle = dark ? "#ffffff" : "#000000";
      for (let i = 0; i < glowing.length; i += 4) {
        ctx.globalAlpha = Math.min(1, glowing[i + 3] * 0.65);
        ctx.fillText(glowing[i], glowing[i + 1], glowing[i + 2]);
      }
    }
    ctx.globalAlpha = 1;
  }

  function frame(now) {
    requestAnimationFrame(frame);
    const W = stage.w, H = stage.h, dpr = stage.dpr;
    const t = (now - startTime) / 1000;
    const motion = reduceMotion ? 0.2 : 1;
    const dark = theme === "dark";

    ctx.fillStyle = dark ? "#050506" : "#f2f2f2";
    ctx.fillRect(0, 0, W, H);
    if (!cells.length) return;

    mouse.sx += (mouse.x - mouse.sx) * 0.16;
    mouse.sy += (mouse.y - mouse.sy) * 0.16;
    mouse.presence += ((mouse.active ? 1 : 0) - mouse.presence) * 0.08;

    drawBackdrop(t, motion, dark);

    const face = settings.face || { x: 0.385, y: 0.400 };
    const eyeY = eyes.length ? eyes[0].cy / rows : face.y;
    const intro = easeOut(t / (REVEAL_SECONDS + 1.0));
    const fx = offsetX + face.x * cols * cellW;
    const fy = offsetY + (eyeY + (face.y - eyeY) * intro) * rows * cellH;
    const zoom = (1 + (1 - intro) * 0.72 * motion) *
                 (1 + motion * 0.04 * smooth(REVEAL_SECONDS, REVEAL_SECONDS + 5, t) * (0.5 - 0.5 * Math.cos(t * 0.14)));
    const driftX = Math.sin(t * 0.21) * 6 * motion, driftY = Math.cos(t * 0.17) * 4 * motion;
    const breathe = Math.sin(t * 1.25) * motion;

    ctx.save();
    ctx.translate(fx + driftX, fy + driftY);
    ctx.scale(zoom, zoom);
    ctx.translate(-fx, -fy);

    const toWorld = (sx, sy) => [(sx - fx - driftX) / zoom + fx, (sy - fy - driftY) / zoom + fy];
    const [mx, my] = toWorld(mouse.sx, mouse.sy);
    const R = mouseRadius / zoom, pres = mouse.presence;

    const eyeMidX = offsetX + (eyes.length ? eyes.reduce((s, e) => s + e.cx, 0) / eyes.length : 0) * cellW;
    const eyeMidY = offsetY + (eyes.length ? eyes.reduce((s, e) => s + e.cy, 0) / eyes.length : 0) * cellH;
    const rangeScale = Math.max(140, Math.min(W, H) * 0.36);
    const targetX = clamp((mx - eyeMidX) / rangeScale, -1, 1) * pres;
    const targetY = clamp((my - eyeMidY) / rangeScale, -1, 1) * pres;
    gaze.x += (targetX - gaze.x) * 0.14;
    gaze.y += (targetY - gaze.y) * 0.14;

    const blink = blinkAmount(t);
    const wind = settings.wind || { x: 1, y: 0 };
    const chestX = offsetX + cols * cellW * 0.5;

    for (let i = ripples.length - 1; i >= 0; i--) if (t - ripples[i].t > 2.5) ripples.splice(i, 1);
    const rippleWorld = ripples.map((rp) => { const [x, y] = toWorld(rp.x, rp.y); return { x, y, age: t - rp.t }; });

    const revealDone = t > REVEAL_SECONDS + 0.9;
    const params = { mx, my, R, pres, rippleWorld, breathe, motion, chestX, dark, wind, blink, revealDone };

    if (revealDone && pres < 0.02 && rippleWorld.length === 0) {
      // Ultra-fast 60fps GPU blit for static face/body + live hair & blinking eyes
      const splitCss = offsetY + rows * 0.45 * cellH;
      const splitPx = Math.max(0, Math.min(staticCanvas.height, Math.round(splitCss * dpr)));
      const sw = staticCanvas.width, sh = staticCanvas.height;

      if (splitPx > 0) {
        ctx.drawImage(staticCanvas, 0, 0, sw, splitPx, 0, 0, W, splitPx / dpr);
      }
      if (sh > splitPx) {
        const lowerH = (sh - splitPx) / dpr;
        const swayX = Math.sin(t * 0.55) * 1.1 * motion;
        const dy = splitPx / dpr;
        const dh = lowerH - breathe * 2.6;
        const dw = W * (1 + 0.005 * breathe);
        const dx = (W - dw) * 0.5 + swayX;
        ctx.drawImage(staticCanvas, 0, splitPx, sw, sh - splitPx, dx, dy, dw, dh);
      }
      drawCellList(liveCells, t, params);
    } else {
      drawCellList(cells, t, params);
    }

    if (debug) {
      ctx.globalAlpha = 0.45;
      ctx.drawImage(image, offsetX, offsetY, cols * cellW, rows * cellH);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = "lime"; ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(offsetX + face.x * cols * cellW, offsetY + face.y * rows * cellH, face.w * cols * cellW, face.h * rows * cellH, 0, 0, 6.29);
      for (const e of eyes) {
        ctx.moveTo(offsetX + (e.cx + e.rx) * cellW, offsetY + e.cy * cellH);
        ctx.ellipse(offsetX + e.cx * cellW, offsetY + e.cy * cellH, e.rx * cellW, e.ry * cellH, 0, 0, 6.29);
      }
      ctx.stroke();
    }
    ctx.restore();

    if (dark && CFG.bloom > 0) drawBloom(W, H, CFG.bloom);
    drawLens(t, W, H);
  }

  function drawBackdrop(t, motion, dark) {
    const S = stage;
    ctx.font = `${bg.h * 0.9}px ${FONT}`;
    ctx.textBaseline = "top";
    ctx.fillStyle = dark ? "rgb(170,170,180)" : "rgb(90,90,90)";
    const tm = t * motion;
    const fade = smooth(0, 1.5, t);
    for (let r = 0; r < bg.rows; r++) {
      for (let c = 0; c < bg.cols; c++) {
        if (bg.skip[r * bg.cols + c]) continue;
        const n = Math.sin(c * 0.09 + tm * 0.35) + Math.sin(r * 0.15 - tm * 0.25 + c * 0.03) +
                  Math.sin((c + r) * 0.05 + tm * 0.2);
        const v = (n + 3) / 6;
        const u = c / bg.cols, w = r / bg.rows;
        const beam = Math.exp(-Math.pow((u - 0.15 - w * 0.55) * 4.2, 2)) * (1 - w * 0.5);
        const level = v * (0.35 + beam * 0.9);
        if (level < 0.28) continue;
        ctx.globalAlpha = fade * clamp((level - 0.28) * (dark ? 0.50 : 0.35), 0, 0.28);
        ctx.fillText(BG_RAMP[clamp(Math.floor(level * BG_RAMP.length), 1, BG_RAMP.length - 1)], S.x + c * bg.w, S.y + r * bg.h);
      }
    }
    ctx.globalAlpha = 1;

    ctx.fillStyle = dark ? "rgba(255,255,255,0.26)" : "rgba(0,0,0,0.14)";
    for (const d of dust) {
      const x = S.x + ((d.x + t * 0.004 * d.s) % 1) * S.w;
      const y = S.y + ((d.y - t * 0.006 * d.s + 1) % 1) * S.h + Math.sin(t * 0.5 + d.p) * 8;
      ctx.fillRect(x, y, d.s * 1.5, d.s * 1.5);
    }
  }

  // Fast GPU downscale glow (no software blur filter lag!)
  function drawBloom(W, H, amount) {
    const bw = Math.ceil(W / 4), bh = Math.ceil(H / 4);
    if (bloomCanvas.width !== bw || bloomCanvas.height !== bh) {
      bloomCanvas.width = bw; bloomCanvas.height = bh;
    }
    bctx.clearRect(0, 0, bw, bh);
    bctx.drawImage(canvas, 0, 0, bw, bh);
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = amount * 0.55;
    ctx.drawImage(bloomCanvas, 0, 0, W, H);
    ctx.restore();
  }

  function drawLens(t, W, H) {
    ctx.drawImage(vignetteCanvas, 0, 0, W, H);
    const fadeIn = 1 - smooth(0, 0.85, t);
    if (fadeIn > 0) { ctx.fillStyle = `rgba(0,0,0,${fadeIn})`; ctx.fillRect(0, 0, W, H); }
  }

  function load(src) {
    const img = new Image();
    img.onload = () => {
      image = img;
      startTime = performance.now();
      build();
    };
    img.src = src;
  }

  const setMouse = (x, y) => {
    if (!mouse.active && mouse.presence < 0.05) { mouse.sx = x; mouse.sy = y; }
    mouse.x = x; mouse.y = y; mouse.active = true;
  };
  window.addEventListener("pointermove", (e) => {
    if (e.pointerType === "mouse") setMouse(e.clientX, e.clientY);
  });
  document.addEventListener("pointerleave", () => { mouse.active = false; });
  window.addEventListener("blur", () => { mouse.active = false; });
  window.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") setMouse(e.clientX, e.clientY);
    ripples.push({ x: e.clientX, y: e.clientY, t: (performance.now() - startTime) / 1000 });
  });

  window.addEventListener("keydown", (e) => {
    const k = e.key.toLowerCase();
    if (k === "t") { theme = theme === "dark" ? "paper" : "dark"; applyTheme(); splitAndBakeStatic(); bakeVignette(); }
    if (k === "r") startTime = performance.now();
    if (k === "d") debug = !debug;
  });

  let resizeTimer;
  window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(build, 150); });

  build();
  if (window.PORTRAIT_SRC) load(window.PORTRAIT_SRC);
  requestAnimationFrame(frame);
})();
