/*
 * Procedural textures, drawn once into canvases when the scene is created.
 * Nothing is downloaded, so the door works offline and adds no image files.
 */

/* ---------- Noise ---------- */

function hash(x: number, y: number, seed: number) {
  let h = (x * 374761393 + y * 668265263 + seed * 2246822519) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise in [0, 1]. */
export function noise2(x: number, y: number, seed = 0) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi, seed);
  const b = hash(xi + 1, yi, seed);
  const c = hash(xi, yi + 1, seed);
  const d = hash(xi + 1, yi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function fbm(x: number, y: number, seed: number, octaves = 4) {
  let sum = 0;
  let amp = 0.5;
  let f = 1;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2(x * f, y * f, seed + i * 17);
    f *= 2.03;
    amp *= 0.5;
  }
  return sum / (1 - Math.pow(0.5, octaves));
}

function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/* ---------- Wood ---------- */

export interface WoodRegion {
  /** Rectangle in metres on the door face. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Grain runs vertically (stiles, mullions, panels) or horizontally (rails). */
  vertical: boolean;
  seed: number;
}

export interface WoodTextureSet {
  color: HTMLCanvasElement;
  /** Greyscale: bright = glossier latewood and pores filled with finish. */
  roughness: HTMLCanvasElement;
  bump: HTMLCanvasElement;
}

/** Mahogany under a medium-dark stain and clear varnish. sRGB 0-255. */
const WOOD_LIGHT = [128, 62, 38];
const WOOD_DARK = [70, 30, 18];
const WOOD_PORE = [36, 14, 8];

/**
 * Paints a whole door face, region by region, so stiles, rails and panels each
 * get their own board with grain running the right way and a hairline at the
 * joints. `width`/`height` are the door's size in metres.
 */
export function paintDoorWood(width: number, height: number, regions: WoodRegion[], pxPerMetre = 820): WoodTextureSet {
  const W = Math.round(width * pxPerMetre);
  const H = Math.round(height * pxPerMetre);
  const color = canvas(W, H);
  const rough = canvas(W, H);
  const bump = canvas(W, H);
  const cctx = color.getContext("2d")!;
  const rctx = rough.getContext("2d")!;
  const bctx = bump.getContext("2d")!;
  const cimg = cctx.createImageData(W, H);
  const rimg = rctx.createImageData(W, H);
  const bimg = bctx.createImageData(W, H);
  const cd = cimg.data;
  const rd = rimg.data;
  const bd = bimg.data;

  // Later regions paint over earlier ones (panels over the frame behind them).
  for (const r of regions) {
    const px0 = Math.max(0, Math.floor(r.x0 * pxPerMetre));
    const px1 = Math.min(W, Math.ceil(r.x1 * pxPerMetre));
    // Canvas y runs down; door y runs up.
    const py0 = Math.max(0, Math.floor(H - r.y1 * pxPerMetre));
    const py1 = Math.min(H, Math.ceil(H - r.y0 * pxPerMetre));
    const tone = 0.88 + 0.22 * hash(r.seed, 3, 99); // each board a slightly different colour
    const ribbonFreq = 14 + 10 * hash(r.seed, 5, 7); // ribbon stripes per metre across the board
    const offset = hash(r.seed, 11, 3) * 100;
    for (let py = py0; py < py1; py++) {
      const my = (H - py) / pxPerMetre;
      for (let px = px0; px < px1; px++) {
        const mx = px / pxPerMetre;
        // along: metres along the grain; across: metres across it.
        const along = (r.vertical ? my : mx) + offset;
        const across = (r.vertical ? mx : my) + offset * 0.37;
        // Interlocked grain gives mahogany soft light and dark ribbons running with the board.
        const drift = fbm(along * 0.5, across * 3, r.seed, 3) - 0.5;
        const ribbon = Math.sin((across + drift * 0.03) * ribbonFreq * Math.PI * 2);
        // Fine, nearly straight grain lines.
        const lineCoord = across * 230 + drift * 6 + (fbm(along * 2.2, across * 40, r.seed + 2, 2) - 0.5) * 1.6;
        const line = Math.pow(0.5 + 0.5 * Math.sin(lineCoord * Math.PI * 2), 3);
        const streak = noise2(along * 6, across * 520, r.seed + 3);
        // Open pores: short dark flecks drawn out along the grain.
        const pore = noise2(along * 95, across * 650, r.seed + 5) > 0.83 ? 1 : 0;
        const blotch = fbm(along * 1.1, across * 2.5, r.seed + 9, 3);
        let t = 0.5 + 0.1 * ribbon + 0.2 * (line - 0.3) + 0.22 * (streak - 0.5) + 0.25 * (blotch - 0.5);
        t = clamp01(t);
        const k = (1 - t) * tone;
        const late = line;
        const i = (py * W + px) * 4;
        for (let ch = 0; ch < 3; ch++) {
          let v = WOOD_DARK[ch] + (WOOD_LIGHT[ch] - WOOD_DARK[ch]) * clamp01(k);
          if (pore) v = v * 0.55 + WOOD_PORE[ch] * 0.45;
          cd[i + ch] = v;
        }
        cd[i + 3] = 255;
        const rv = 120 + 60 * streak + 50 * pore - 30 * late;
        rd[i] = rd[i + 1] = rd[i + 2] = rv;
        rd[i + 3] = 255;
        const bv = 128 + 30 * late - 60 * pore + 18 * streak;
        bd[i] = bd[i + 1] = bd[i + 2] = bv;
        bd[i + 3] = 255;
      }
    }
  }

  cctx.putImageData(cimg, 0, 0);
  rctx.putImageData(rimg, 0, 0);
  bctx.putImageData(bimg, 0, 0);

  // Hairline glue joints where boards meet: a faint darker line around each region.
  cctx.strokeStyle = "rgba(25,8,3,0.55)";
  cctx.lineWidth = 1.2;
  bctx.strokeStyle = "rgba(40,40,40,0.9)";
  bctx.lineWidth = 1.5;
  for (const r of regions) {
    const x = r.x0 * pxPerMetre;
    const y = H - r.y1 * pxPerMetre;
    const w = (r.x1 - r.x0) * pxPerMetre;
    const h = (r.y1 - r.y0) * pxPerMetre;
    cctx.strokeRect(x, y, w, h);
    bctx.strokeRect(x, y, w, h);
  }
  return { color, roughness: rough, bump };
}

/* ---------- Paint, plaster, small surfaces ---------- */

/** Tileable-looking greyscale noise for brushed paint or plaster (used as roughness and bump). */
export function paintNoise(size = 256, seed = 1, streaky = true): HTMLCanvasElement {
  const c = canvas(size, size);
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      // Periodic sampling so the texture tiles.
      const a = Math.PI * 2 * u;
      const b = Math.PI * 2 * v;
      const n1 = fbm(Math.cos(a) * 2 + 10, Math.sin(a) * 2 + Math.cos(b) * (streaky ? 14 : 3), seed, 4);
      const n2 = noise2(Math.sin(b) * 40 + 7, Math.cos(a) * 3 + Math.cos(b) * 40, seed + 4);
      const val = 128 + (n1 - 0.5) * 70 + (n2 - 0.5) * 40;
      const i = (y * size + x) * 4;
      d[i] = d[i + 1] = d[i + 2] = val;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Oak floorboards running into the house. One tile covers 1.2 m x 1.2 m. */
export function paintFloor(size = 1024): { color: HTMLCanvasElement; roughness: HTMLCanvasElement } {
  const color = canvas(size, size);
  const rough = canvas(size, size);
  const ctx = color.getContext("2d")!;
  const rctx = rough.getContext("2d")!;
  const img = ctx.createImageData(size, size);
  const rimg = rctx.createImageData(size, size);
  const d = img.data;
  const rd = rimg.data;
  const boards = 9; // 9 boards of 13 cm across 1.2 m
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const bx = (x / size) * boards;
      const board = Math.floor(bx);
      const inBoard = bx - board;
      // Stagger the board ends.
      const along = y / size + hash(board, 1, 42) * 3;
      const seg = Math.floor(along * 1.6);
      const seed = board * 31 + seg * 7;
      const tone = 0.78 + 0.35 * hash(seed, 2, 8);
      const ring = ((inBoard * 9 + fbm(along * 1.5, inBoard * 2, seed, 3) * 1.1) % 1 + 1) % 1;
      const late = Math.pow(Math.abs(Math.sin(Math.PI * ring)), 6);
      const streak = noise2(along * 30, inBoard * 160, seed);
      let t = clamp01(0.5 * late + 0.35 * streak + 0.15 * hash(x, y, 1));
      // Dark seam between boards and at the butt joints.
      const edge = Math.min(inBoard, 1 - inBoard) * (size / boards);
      const end = Math.abs(((along * 1.6) % 1) - 0) * (size / 1.6);
      const seam = edge < 1.4 || end < 1.2 ? 1 : 0;
      const i = (y * size + x) * 4;
      const base = [178, 120, 70];
      const dark = [112, 66, 34];
      for (let ch = 0; ch < 3; ch++) {
        let v = (dark[ch] + (base[ch] - dark[ch]) * (1 - t)) * tone;
        if (seam) v *= 0.35;
        d[i + ch] = v;
      }
      d[i + 3] = 255;
      const rv = seam ? 230 : 95 + 70 * streak + 40 * late;
      rd[i] = rd[i + 1] = rd[i + 2] = rv;
      rd[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  rctx.putImageData(rimg, 0, 0);
  return { color, roughness: rough };
}

/** An oil painting of a fir forest at dusk under one bright star. */
export function paintPainting(w = 640, h = 460): HTMLCanvasElement {
  const c = canvas(w, h);
  const ctx = c.getContext("2d")!;
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, "#0d1730");
  sky.addColorStop(0.45, "#2b3456");
  sky.addColorStop(0.72, "#a8644a");
  sky.addColorStop(0.86, "#e0a35c");
  sky.addColorStop(1, "#3b2a22");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
  // The star.
  const sx = w * 0.62;
  const sy = h * 0.2;
  const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, w * 0.16);
  glow.addColorStop(0, "rgba(255,244,214,0.95)");
  glow.addColorStop(0.08, "rgba(255,230,180,0.6)");
  glow.addColorStop(1, "rgba(255,220,160,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "rgba(255,246,222,0.85)";
  ctx.lineWidth = 1.4;
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 4;
    const len = k % 2 ? w * 0.03 : w * 0.06;
    ctx.beginPath();
    ctx.moveTo(sx - Math.cos(a) * len, sy - Math.sin(a) * len);
    ctx.lineTo(sx + Math.cos(a) * len, sy + Math.sin(a) * len);
    ctx.stroke();
  }
  // Rows of firs, farther rows paler.
  const rows = [
    { base: 0.8, size: 0.13, color: "#3a3240", n: 22 },
    { base: 0.88, size: 0.2, color: "#211d24", n: 15 },
    { base: 1.0, size: 0.34, color: "#0d0c0f", n: 9 },
  ];
  rows.forEach((row, ri) => {
    ctx.fillStyle = row.color;
    for (let i = 0; i < row.n; i++) {
      const x = ((i + hash(i, ri, 4) * 0.8) / row.n) * w * 1.1 - w * 0.05;
      const th = row.size * h * (0.7 + 0.6 * hash(i, ri, 9));
      const bw = th * 0.38;
      const by = row.base * h;
      ctx.beginPath();
      ctx.moveTo(x, by - th);
      for (let s = 1; s <= 5; s++) {
        const yy = by - th + (th * s) / 5;
        const ww = (bw * s) / 5;
        ctx.lineTo(x + ww, yy);
        ctx.lineTo(x + ww * 0.45, yy - th * 0.03);
      }
      for (let s = 5; s >= 1; s--) {
        const yy = by - th + (th * s) / 5;
        const ww = (bw * s) / 5;
        ctx.lineTo(x - ww * 0.45, yy - th * 0.03);
        ctx.lineTo(x - ww, yy);
      }
      ctx.closePath();
      ctx.fill();
    }
  });
  // Brush texture and craquelure-free varnish: subtle noise over everything.
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const n = (noise2(x * 0.35, y * 0.08, 5) - 0.5) * 22 + (hash(x, y, 2) - 0.5) * 10;
      d[i] += n;
      d[i + 1] += n;
      d[i + 2] += n;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** A wool runner: deep red field, patterned border. */
export function paintRug(w = 256, h = 768): HTMLCanvasElement {
  const c = canvas(w, h);
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#1f2a33";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#6b1e1a";
  ctx.fillRect(w * 0.1, w * 0.1, w * 0.8, h - w * 0.2);
  ctx.strokeStyle = "#c79a55";
  ctx.lineWidth = 3;
  ctx.strokeRect(w * 0.13, w * 0.13, w * 0.74, h - w * 0.26);
  ctx.fillStyle = "rgba(199,154,85,0.55)";
  for (let y = w * 0.4; y < h - w * 0.4; y += w * 0.5) {
    ctx.save();
    ctx.translate(w / 2, y);
    ctx.rotate(Math.PI / 4);
    ctx.fillRect(-w * 0.12, -w * 0.12, w * 0.24, w * 0.24);
    ctx.restore();
  }
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const n = (hash(x, y, 7) - 0.5) * 28 + (noise2(x * 0.5, y * 0.5, 2) - 0.5) * 18;
      d[i] += n;
      d[i + 1] += n;
      d[i + 2] += n;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
