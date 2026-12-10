/*
 * PocketSlicer engine — an FDM slicer written from scratch in plain JavaScript.
 * Runs in a Web Worker inside the Android WebView (and in Node for testing).
 *
 * Pipeline: STL -> layer outlines -> walls (polygon offsets, elephant's foot comp)
 *        -> top/bottom skin detection (raster masks) -> infill / ironing (scanlines)
 *        -> tree supports (distance fields + branch growth) -> skirt / brim -> G-code.
 */
(function (root) {
  'use strict';

  // ------------------------------------------------------------------ STL
  function parseSTL(buf) {
    const dv = new DataView(buf);
    if (buf.byteLength >= 84) {
      const n = dv.getUint32(80, true);
      if (84 + n * 50 === buf.byteLength) return parseBinary(dv, n);
    }
    const headLen = Math.min(buf.byteLength, 1024);
    const head = new TextDecoder().decode(new Uint8Array(buf, 0, headLen));
    if (/^\s*solid/i.test(head)) {
      const text = new TextDecoder().decode(new Uint8Array(buf));
      if (/facet/i.test(text)) return parseAscii(text);
    }
    if (buf.byteLength > 84) return parseBinary(dv, Math.floor((buf.byteLength - 84) / 50));
    throw new Error('This does not look like an STL file.');
  }
  function parseBinary(dv, n) {
    const out = new Float32Array(n * 9);
    let o = 84;
    for (let i = 0; i < n; i++) {
      o += 12; // skip normal (recomputed)
      for (let k = 0; k < 9; k++) { out[i * 9 + k] = dv.getFloat32(o, true); o += 4; }
      o += 2;
    }
    return out;
  }
  function parseAscii(text) {
    const re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g;
    const arr = [];
    let m;
    while ((m = re.exec(text))) arr.push(+m[1], +m[2], +m[3]);
    arr.length -= arr.length % 9;
    return new Float32Array(arr);
  }

  function bounds(pos) {
    const b = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      if (x < b.minX) b.minX = x; if (x > b.maxX) b.maxX = x;
      if (y < b.minY) b.minY = y; if (y > b.maxY) b.maxY = y;
      if (z < b.minZ) b.minZ = z; if (z > b.maxZ) b.maxZ = z;
    }
    return b;
  }

  // ------------------------------------------------------------------ 2D polygon helpers (flat [x0,y0,x1,y1,...])
  function polyArea(p) {
    let a = 0;
    const n = p.length;
    for (let i = 0, j = n - 2; i < n; j = i, i += 2) a += p[j] * p[i + 1] - p[i] * p[j + 1];
    return a / 2;
  }
  function pointInPoly(x, y, p) {
    let c = false;
    const n = p.length;
    for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
      const yi = p[i + 1], yj = p[j + 1];
      if ((yi > y) !== (yj > y)) {
        const xi = p[i], xj = p[j];
        if (x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
      }
    }
    return c;
  }
  function reversePoly(p) {
    const out = new Array(p.length);
    const n = p.length / 2;
    for (let i = 0; i < n; i++) { out[2 * i] = p[2 * (n - 1 - i)]; out[2 * i + 1] = p[2 * (n - 1 - i) + 1]; }
    return out;
  }
  function simplify(p, tol) {
    let pts = [];
    const n = p.length / 2, t2 = tol * tol;
    for (let i = 0; i < n; i++) {
      const x = p[2 * i], y = p[2 * i + 1];
      if (pts.length) {
        const dx = x - pts[pts.length - 2], dy = y - pts[pts.length - 1];
        if (dx * dx + dy * dy < t2) continue;
      }
      pts.push(x, y);
    }
    while (pts.length >= 6) {
      const dx = pts[0] - pts[pts.length - 2], dy = pts[1] - pts[pts.length - 1];
      if (dx * dx + dy * dy < t2) pts.length -= 2; else break;
    }
    for (let pass = 0; pass < 3 && pts.length >= 8; pass++) {
      const out = [];
      const m = pts.length / 2;
      let removed = false;
      for (let i = 0; i < m; i++) {
        const px = out.length ? out[out.length - 2] : pts[2 * ((i - 1 + m) % m)];
        const py = out.length ? out[out.length - 1] : pts[2 * ((i - 1 + m) % m) + 1];
        const x = pts[2 * i], y = pts[2 * i + 1];
        const nx = pts[2 * ((i + 1) % m)], ny = pts[2 * ((i + 1) % m) + 1];
        const dx = nx - px, dy = ny - py, L = Math.hypot(dx, dy);
        const d = L > 1e-9 ? Math.abs((x - px) * dy - (y - py) * dx) / L : Math.hypot(x - px, y - py);
        if (d < tol && m - (removed ? 1 : 0) > 3) { removed = true; continue; }
        out.push(x, y);
      }
      if (!removed || out.length < 6) break;
      pts = out;
    }
    return pts;
  }

  function lineIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
    const r1x = bx - ax, r1y = by - ay, r2x = dx - cx, r2y = dy - cy;
    const den = r1x * r2y - r1y * r2x;
    if (Math.abs(den) < 1e-12) return null;
    const t = ((cx - ax) * r2y - (cy - ay) * r2x) / den;
    return [ax + t * r1x, ay + t * r1y];
  }

  // Miter offset of a closed loop to its LEFT by d (with outer loops CCW and holes CW,
  // a positive d shrinks material, a negative d grows it).
  function offsetRaw(p, d) {
    const n = p.length / 2, out = new Array(p.length);
    for (let i = 0; i < n; i++) {
      const pi = (i - 1 + n) % n, ni = (i + 1) % n;
      let ax = p[2 * i] - p[2 * pi], ay = p[2 * i + 1] - p[2 * pi + 1];
      const la = Math.hypot(ax, ay) || 1; ax /= la; ay /= la;
      let bx = p[2 * ni] - p[2 * i], by = p[2 * ni + 1] - p[2 * i + 1];
      const lb = Math.hypot(bx, by) || 1; bx /= lb; by /= lb;
      const n1x = -ay, n1y = ax, n2x = -by, n2y = bx;
      let mx = n1x + n2x, my = n1y + n2y;
      let lm = Math.hypot(mx, my);
      if (lm < 1e-9) { mx = n1x; my = n1y; lm = 1; }
      mx /= lm; my /= lm;
      let cos = mx * n1x + my * n1y;
      if (cos < 0.3) cos = 0.3; // miter limit
      out[2 * i] = p[2 * i] + mx * d / cos;
      out[2 * i + 1] = p[2 * i + 1] + my * d / cos;
    }
    return out;
  }

  function offsetLoop(p, d, minArea) {
    if (Math.abs(d) < 1e-9) return p.slice();
    let poly = p;
    const a0 = polyArea(p);
    for (let iter = 0; iter < 60; iter++) {
      const n = poly.length / 2;
      if (n < 3) return null;
      const o = offsetRaw(poly, d);
      const rev = new Uint8Array(n);
      let any = false;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const ex = poly[2 * j] - poly[2 * i], ey = poly[2 * j + 1] - poly[2 * i + 1];
        const fx = o[2 * j] - o[2 * i], fy = o[2 * j + 1] - o[2 * i + 1];
        if (ex * fx + ey * fy < 0) { rev[i] = 1; any = true; }
      }
      if (!any || iter === 59) {
        const a1 = polyArea(o);
        if (Math.sign(a1) !== Math.sign(a0) || Math.abs(a1) < minArea) return null;
        return o;
      }
      // collapse reversed edges (non-adjacent ones in this pass)
      const col = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        if (!rev[i]) continue;
        if (col[(i - 1 + n) % n]) continue;
        if (i === n - 1 && col[0]) continue;
        col[i] = 1;
      }
      const np = [];
      for (let t = 0; t < n; t++) {
        if (col[(t - 1 + n) % n]) continue; // vertex t was merged into previous edge
        if (col[t]) {
          const h = (t - 1 + n) % n, j = (t + 1) % n, k = (t + 2) % n;
          let P = lineIntersect(poly[2 * h], poly[2 * h + 1], poly[2 * t], poly[2 * t + 1],
            poly[2 * j], poly[2 * j + 1], poly[2 * k], poly[2 * k + 1]);
          const mx = (poly[2 * t] + poly[2 * j]) / 2, my = (poly[2 * t + 1] + poly[2 * j + 1]) / 2;
          const lim = Math.abs(d) * 4 + Math.hypot(poly[2 * j] - poly[2 * t], poly[2 * j + 1] - poly[2 * t + 1]);
          if (!P || Math.hypot(P[0] - mx, P[1] - my) > lim) P = [mx, my];
          np.push(P[0], P[1]);
        } else np.push(poly[2 * t], poly[2 * t + 1]);
      }
      poly = np;
    }
    return null;
  }

  function offsetLoops(loops, d, minArea) {
    const out = [];
    for (const l of loops) { const o = offsetLoop(l, d, minArea); if (o) out.push(o); }
    return out;
  }

  function convexHull(points) { // points flat
    const pts = [];
    for (let i = 0; i < points.length; i += 2) pts.push([points[i], points[i + 1]]);
    if (pts.length < 3) return null;
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [], upper = [];
    for (const p of pts) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
    for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
    upper.pop(); lower.pop();
    const h = lower.concat(upper);
    if (h.length < 3) return null;
    const flat = [];
    for (const p of h) flat.push(p[0], p[1]);
    return flat; // CCW
  }

  function circleLoop(cx, cy, r) {
    const n = Math.max(8, Math.min(64, Math.ceil(2 * Math.PI * r / 0.6)));
    const p = new Array(2 * n);
    for (let i = 0; i < n; i++) { const a = 2 * Math.PI * i / n; p[2 * i] = cx + r * Math.cos(a); p[2 * i + 1] = cy + r * Math.sin(a); }
    return p;
  }

  // ------------------------------------------------------------------ scanline machinery
  // edges from loops in a rotated frame. Returns {edges sorted by ymin, minY, maxY}
  function buildEdges(loops, cosA, sinA) {
    const edges = [];
    let minY = Infinity, maxY = -Infinity;
    for (const p of loops) {
      const n = p.length / 2;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const x1 = p[2 * i] * cosA - p[2 * i + 1] * sinA, y1 = p[2 * i] * sinA + p[2 * i + 1] * cosA;
        const x2 = p[2 * j] * cosA - p[2 * j + 1] * sinA, y2 = p[2 * j] * sinA + p[2 * j + 1] * cosA;
        if (y1 === y2) continue;
        const e = y1 < y2 ? { y0: y1, y1: y2, x0: x1, k: (x2 - x1) / (y2 - y1) } : { y0: y2, y1: y1, x0: x2, k: (x1 - x2) / (y1 - y2) };
        edges.push(e);
        if (e.y0 < minY) minY = e.y0;
        if (e.y1 > maxY) maxY = e.y1;
      }
    }
    edges.sort((a, b) => a.y0 - b.y0);
    return { edges, minY, maxY };
  }
  // calls cb(y, xsSorted, k) for scanlines y = k*step + phase within range
  function sweep(E, step, phase, cb) {
    if (!E.edges.length) return;
    const kStart = Math.ceil((E.minY - phase) / step), kEnd = Math.floor((E.maxY - phase) / step);
    let ptr = 0;
    let active = [];
    const edges = E.edges;
    for (let k = kStart; k <= kEnd; k++) {
      const y = k * step + phase;
      while (ptr < edges.length && edges[ptr].y0 <= y) active.push(edges[ptr++]);
      active = active.filter(e => e.y1 > y);
      const xs = [];
      for (const e of active) if (e.y0 <= y) xs.push(e.x0 + (y - e.y0) * e.k);
      if (xs.length < 2) continue;
      xs.sort((a, b) => a - b);
      cb(y, xs, k);
    }
  }

  // ------------------------------------------------------------------ raster grid
  function makeGrid(minX, minY, maxX, maxY, res) {
    const nx = Math.max(1, Math.ceil((maxX - minX) / res)), ny = Math.max(1, Math.ceil((maxY - minY) / res));
    return { x0: minX, y0: minY, res, nx, ny, size: nx * ny };
  }
  function rasterize(g, loops) {
    const m = new Uint8Array(g.size);
    if (!loops.length) return m;
    const E = buildEdges(loops, 1, 0);
    sweep(E, g.res, g.y0 + g.res / 2 - Math.floor(g.y0 / g.res) * 0, (y, xs) => {
      const cy = Math.round((y - g.y0 - g.res / 2) / g.res);
      if (cy < 0 || cy >= g.ny) return;
      const row = cy * g.nx;
      for (let i = 0; i + 1 < xs.length; i += 2) {
        let c0 = Math.ceil((xs[i] - g.x0) / g.res - 0.5), c1 = Math.floor((xs[i + 1] - g.x0) / g.res - 0.5);
        if (c0 < 0) c0 = 0; if (c1 >= g.nx) c1 = g.nx - 1;
        for (let c = c0; c <= c1; c++) m[row + c] = 1;
      }
    });
    return m;
  }
  function gridLookup(g, m, x, y) {
    const cx = Math.floor((x - g.x0) / g.res), cy = Math.floor((y - g.y0) / g.res);
    if (cx < 0 || cy < 0 || cx >= g.nx || cy >= g.ny) return 0;
    return m[cy * g.nx + cx];
  }
  function dilate(g, m) {
    const o = new Uint8Array(m);
    const nx = g.nx, ny = g.ny;
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      if (!m[y * nx + x]) continue;
      if (x > 0) o[y * nx + x - 1] = 1; if (x < nx - 1) o[y * nx + x + 1] = 1;
      if (y > 0) o[(y - 1) * nx + x] = 1; if (y < ny - 1) o[(y + 1) * nx + x] = 1;
    }
    return o;
  }
  // chamfer distance transform: distance (mm) from each cell to the nearest filled cell
  function distanceField(g, m) {
    const nx = g.nx, ny = g.ny, INF = 1e9, D = Math.SQRT2;
    const d = new Float32Array(g.size);
    for (let i = 0; i < g.size; i++) d[i] = m[i] ? 0 : INF;
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const i = y * nx + x; let v = d[i];
      if (x > 0 && d[i - 1] + 1 < v) v = d[i - 1] + 1;
      if (y > 0) {
        if (d[i - nx] + 1 < v) v = d[i - nx] + 1;
        if (x > 0 && d[i - nx - 1] + D < v) v = d[i - nx - 1] + D;
        if (x < nx - 1 && d[i - nx + 1] + D < v) v = d[i - nx + 1] + D;
      }
      d[i] = v;
    }
    for (let y = ny - 1; y >= 0; y--) for (let x = nx - 1; x >= 0; x--) {
      const i = y * nx + x; let v = d[i];
      if (x < nx - 1 && d[i + 1] + 1 < v) v = d[i + 1] + 1;
      if (y < ny - 1) {
        if (d[i + nx] + 1 < v) v = d[i + nx] + 1;
        if (x < nx - 1 && d[i + nx + 1] + D < v) v = d[i + nx + 1] + D;
        if (x > 0 && d[i + nx - 1] + D < v) v = d[i + nx - 1] + D;
      }
      d[i] = v;
    }
    for (let i = 0; i < g.size; i++) d[i] = d[i] >= INF ? 1e6 : Math.max(0, d[i] * g.res - g.res * 0.5);
    return d;
  }
  function fieldAt(g, f, x, y) {
    const cx = Math.floor((x - g.x0) / g.res), cy = Math.floor((y - g.y0) / g.res);
    if (cx < 0 || cy < 0 || cx >= g.nx || cy >= g.ny) return 1e6;
    return f[cy * g.nx + cx];
  }
  function fieldGrad(g, f, x, y) {
    const h = g.res;
    const gx = fieldAt(g, f, x + h, y) - fieldAt(g, f, x - h, y);
    const gy = fieldAt(g, f, x, y + h) - fieldAt(g, f, x, y - h);
    const L = Math.hypot(gx, gy);
    if (L < 1e-9 || !isFinite(L) || L > 1e5) return null;
    return [gx / L, gy / L];
  }

  // ------------------------------------------------------------------ mesh slicing
  function sliceMesh(pos, planes, progress) {
    // index vertices so cut points can be chained exactly through shared edges
    const nT = pos.length / 9;
    const vmap = new Map();
    const vx = [], vy = [], vz = [];
    const tris = new Uint32Array(nT * 3);
    const q = 1e4;
    for (let i = 0; i < nT * 3; i++) {
      const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
      const key = Math.round(x * q) + ',' + Math.round(y * q) + ',' + Math.round(z * q);
      let id = vmap.get(key);
      if (id === undefined) { id = vx.length; vmap.set(key, id); vx.push(x); vy.push(y); vz.push(z); }
      tris[i] = id;
    }
    const NV = vx.length;
    const tmin = new Float64Array(nT), tmax = new Float64Array(nT);
    const order = new Array(nT);
    for (let t = 0; t < nT; t++) {
      const a = vz[tris[3 * t]], b = vz[tris[3 * t + 1]], c = vz[tris[3 * t + 2]];
      tmin[t] = Math.min(a, b, c); tmax[t] = Math.max(a, b, c); order[t] = t;
    }
    order.sort((a, b) => tmin[a] - tmin[b]);
    let ptr = 0;
    let active = [];
    const result = [];
    for (let L = 0; L < planes.length; L++) {
      const z = planes[L] + 1e-5;
      while (ptr < nT && tmin[order[ptr]] <= z) active.push(order[ptr++]);
      active = active.filter(t => tmax[t] >= z);
      const pts = new Map();
      const segA = [], segB = [];
      const adj = new Map();
      const cut = (i, j) => {
        const a = Math.min(i, j), b = Math.max(i, j);
        const key = a * NV + b;
        if (!pts.has(key)) {
          const t = (z - vz[a]) / (vz[b] - vz[a]);
          pts.set(key, [vx[a] + (vx[b] - vx[a]) * t, vy[a] + (vy[b] - vy[a]) * t]);
        }
        return key;
      };
      for (const t of active) {
        const ia = tris[3 * t], ib = tris[3 * t + 1], ic = tris[3 * t + 2];
        const sa = vz[ia] > z, sb = vz[ib] > z, sc = vz[ic] > z;
        if (sa === sb && sb === sc) continue;
        const keys = [];
        if (sa !== sb) keys.push(cut(ia, ib));
        if (sb !== sc) keys.push(cut(ib, ic));
        if (sc !== sa) keys.push(cut(ic, ia));
        if (keys.length !== 2 || keys[0] === keys[1]) continue;
        const s = segA.length;
        segA.push(keys[0]); segB.push(keys[1]);
        for (const k of keys) { let l = adj.get(k); if (!l) adj.set(k, l = []); l.push(s); }
      }
      const used = new Uint8Array(segA.length);
      const loops = [];
      for (let s = 0; s < segA.length; s++) {
        if (used[s]) continue;
        used[s] = 1;
        const start = segA[s];
        let cur = segB[s];
        const loop = [];
        let p = pts.get(start); loop.push(p[0], p[1]);
        let guard = 0;
        while (cur !== start && guard++ < 1e6) {
          p = pts.get(cur); loop.push(p[0], p[1]);
          const lst = adj.get(cur);
          let next = -1;
          for (const t of lst) if (!used[t]) { next = t; break; }
          if (next < 0) break;
          used[next] = 1;
          cur = segA[next] === cur ? segB[next] : segA[next];
        }
        if (loop.length >= 6) {
          const sl = simplify(loop, 0.01);
          if (sl.length >= 6 && Math.abs(polyArea(sl)) > 0.01) loops.push(sl);
        }
      }
      result.push(orientLoops(loops));
      if (progress && (L % 10 === 0)) progress('Slicing layers', L / planes.length);
    }
    return result;
  }

  // outer loops CCW, holes CW, using nesting depth (even-odd)
  function orientLoops(loops) {
    const out = [], depth = [];
    for (let i = 0; i < loops.length; i++) {
      let d = 0;
      const x = loops[i][0], y = loops[i][1];
      for (let j = 0; j < loops.length; j++) if (j !== i && pointInPoly(x, y, loops[j])) d++;
      let l = loops[i];
      const a = polyArea(l);
      if ((d % 2 === 0 && a < 0) || (d % 2 === 1 && a > 0)) l = reversePoly(l);
      out.push(l); depth.push(d);
    }
    return { loops: out, depth };
  }

  // ------------------------------------------------------------------ main slice
  function slice(pos, s, progress) {
    progress = progress || (() => {});
    const t0 = Date.now();
    const b = bounds(pos);
    if (!isFinite(b.minX)) throw new Error('The model has no triangles.');
    if (b.maxZ - b.minZ < s.firstLayerHeight) throw new Error('The model is thinner than one layer.');
    // Engine expects the model placed on the bed (minZ = 0)
    if (Math.abs(b.minZ) > 1e-3) {
      pos = new Float32Array(pos);
      for (let i = 2; i < pos.length; i += 3) pos[i] -= b.minZ;
      b.maxZ -= b.minZ; b.minZ = 0;
    }
    const warnings = [];
    if (b.minX < 0 || b.minY < 0 || b.maxX > s.bedX || b.maxY > s.bedY) warnings.push('Model extends past the bed edges.');
    if (b.maxZ > s.bedZ) warnings.push('Model is taller than the printer.');

    // layer schedule
    const tops = [s.firstLayerHeight], planes = [s.firstLayerHeight / 2], heights = [s.firstLayerHeight];
    for (;;) {
      const nt = tops[tops.length - 1] + s.layerHeight;
      if (nt - s.layerHeight / 2 >= b.maxZ) break;
      tops.push(nt); planes.push(nt - s.layerHeight / 2); heights.push(s.layerHeight);
    }
    const nL = tops.length;

    progress('Slicing layers', 0);
    const sliced = sliceMesh(pos, planes, progress);

    // ---- walls
    const W = s.lineWidth;
    const layers = [];
    for (let L = 0; L < nL; L++) {
      const wl = L === 0 ? W * s.firstLayerWidthPct / 100 : W;
      const minA = wl * wl * 0.3;
      const raw = sliced[L];
      let comp = -s.xyCompensation;
      if (s.elephantFoot > 0 && L < s.elephantFootLayers) comp += s.elephantFoot * (1 - L / s.elephantFootLayers);
      const outlines = [], depth = [];
      for (let i = 0; i < raw.loops.length; i++) {
        let o = raw.loops[i];
        if (Math.abs(comp) > 1e-6) {
          // Thin-feature protection: if full compensation would leave no room for even one wall,
          // back off to half, then to none, so thin parts (hinge pins, stand edges) never vanish.
          const tries = comp > 0 ? [comp, comp / 2, 0] : [comp];
          let chosen = null;
          for (const c of tries) {
            const cand = c === 0 ? raw.loops[i] : offsetLoop(raw.loops[i], c, minA * 0.5);
            if (cand && (c === 0 || offsetLoop(cand, wl / 2, minA))) { chosen = cand; break; }
          }
          o = chosen;
        }
        if (o) { outlines.push(o); depth.push(raw.depth[i]); }
      }
      const vaseLayer = s.vase && L >= s.bottomLayers;
      const wallCount = vaseLayer ? 1 : s.wallCount;
      const islands = [];
      const region = [];
      let vaseLoop = null;
      for (let i = 0; i < outlines.length; i++) {
        if (vaseLayer) {
          if (depth[i] !== 0) continue;
          const w0 = offsetLoop(outlines[i], wl / 2, minA);
          if (w0 && (!vaseLoop || Math.abs(polyArea(w0)) > Math.abs(polyArea(vaseLoop)))) vaseLoop = w0;
          continue;
        }
        const walls = [];
        for (let k = 0; k < wallCount; k++) {
          const w = offsetLoop(outlines[i], wl / 2 + k * wl, minA);
          if (!w) break;
          walls.push(w);
        }
        if (walls.length) islands.push({ walls, hole: depth[i] % 2 === 1 });
        if (walls.length === wallCount) {
          const r = offsetLoop(outlines[i], wallCount * wl + wl / 2 - (s.infillOverlap / 100) * wl, minA);
          if (r) region.push(r);
        }
      }
      if (vaseLoop) islands.push({ walls: [vaseLoop], hole: false });
      layers.push({ z: tops[L], h: heights[L], wl, raw: raw.loops, outlines, islands, region, vase: vaseLayer });
      if (L % 10 === 0) progress('Building walls', L / nL);
    }

    // ---- skins, infill, ironing
    const gridRes = Math.max(0.2, W);
    const g = makeGrid(b.minX - 2, b.minY - 2, b.maxX + 2, b.maxY + 2, gridRes);
    const masks = new Map();
    const interior = (L) => {
      if (L < 0 || L >= nL) return null;
      let m = masks.get(L);
      if (!m) { m = rasterize(g, layers[L].region); masks.set(L, m); }
      return m;
    };
    const density = Math.max(0, Math.min(100, s.infillDensity)) / 100;
    for (let L = 0; L < nL; L++) {
      const ly = layers[L];
      ly.skin = []; ly.infill = []; ly.ironing = [];
      if (!ly.region.length) { masks.delete(L - s.bottomLayers - 1); continue; }
      const fullSolid = L < s.bottomLayers || (!s.vase && L >= nL - s.topLayers) || density >= 0.999;
      const skinAngle = (L % 2 === 0) ? 45 : 135;
      const skinSpacing = ly.wl * (L === 0 ? s.firstLayerSpacingPct / 100 : 1);
      let solidMask = null;
      if (!fullSolid) {
        const me = interior(L);
        const solid = new Uint8Array(g.size);
        let anySolid = false;
        const above = [], below = [];
        for (let k = 1; k <= s.topLayers; k++) above.push(interior(L + k) || new Uint8Array(g.size));
        for (let k = 1; k <= s.bottomLayers; k++) below.push(interior(L - k) || new Uint8Array(g.size));
        for (let c = 0; c < g.size; c++) {
          if (!me[c]) continue;
          let sol = false;
          for (const a of above) if (!a[c]) { sol = true; break; }
          if (!sol) for (const a of below) if (!a[c]) { sol = true; break; }
          if (sol) { solid[c] = 1; anySolid = true; }
        }
        solidMask = anySolid ? dilate(g, solid) : null;
      }
      if (fullSolid) {
        ly.skin = scanFill(ly.region, skinAngle, skinSpacing, null, ly.wl);
      } else {
        if (solidMask) ly.skin = scanFill(ly.region, skinAngle, skinSpacing, (x, y) => gridLookup(g, solidMask, x, y) === 1, ly.wl);
        if (density > 0) {
          const angles = s.infillPattern === 'lines' ? [(L % 2 === 0) ? 45 : 135]
            : s.infillPattern === 'triangles' ? [0, 60, 120] : [45, 135];
          const spacing = ly.wl * angles.length / density;
          const test = solidMask ? (x, y) => gridLookup(g, solidMask, x, y) === 0 : null;
          for (const a of angles) ly.infill.push(...scanFill(ly.region, a, spacing, test, ly.wl));
        }
      }
      if (s.ironing && !s.vase) {
        const me = interior(L), up = interior(L + 1);
        let top = null;
        if (!up) top = me;
        else {
          top = new Uint8Array(g.size);
          let any = false;
          for (let c = 0; c < g.size; c++) if (me[c] && !up[c]) { top[c] = 1; any = true; }
          if (!any) top = null;
        }
        if (top) ly.ironing = scanFill(ly.region, skinAngle + 90, s.ironingSpacing, (x, y) => gridLookup(g, top, x, y) === 1, ly.wl);
      }
      masks.delete(L - s.bottomLayers - 1);
      if (L % 10 === 0) progress('Infill and skins', L / nL);
    }
    masks.clear();

    // ---- tree supports
    const support = s.supportEnable && !s.vase ? buildTreeSupport(pos, b, layers, tops, s, progress) : null;

    // ---- skirt / brim
    if (s.adhesion !== 'none' && nL) {
      const l0 = layers[0];
      const wl = l0.wl;
      const adh = [];
      if (s.adhesion === 'brim') {
        const n = Math.max(1, Math.round(s.brimWidth / wl));
        for (let i = 0; i < l0.outlines.length; i++) {
          if (l0.islands.length === 0) break;
          const o = l0.outlines[i];
          if (polyArea(o) <= 0) continue; // outer outlines only
          for (let k = n - 1; k >= 0; k--) { const r = offsetLoop(o, -(wl / 2 + k * wl), 0); if (r) adh.push(r); }
        }
      } else {
        const pts = [];
        for (const o of l0.outlines) for (let i = 0; i < o.length; i++) pts.push(o[i]);
        if (support && support.layers[0]) for (const c of support.layers[0]) pts.push(c.x - c.r, c.y, c.x + c.r, c.y, c.x, c.y - c.r, c.x, c.y + c.r);
        const hull = convexHull(pts);
        if (hull) for (let k = s.skirtLines - 1; k >= 0; k--) { const r = offsetLoop(hull, -(s.skirtDistance + wl / 2 + k * wl), 0); if (r) adh.push(r); }
      }
      l0.adhesion = adh;
    }

    progress('Writing G-code', 0);
    const out = writeGcode(layers, support, s, b, progress);
    out.stats.layers = nL;
    out.stats.sliceMs = Date.now() - t0;
    out.warnings = warnings;
    return out;
  }

  // scanline fill of region loops at angle (deg). test(x,y) filters which parts to keep.
  function scanFill(region, angleDeg, spacing, test, wl) {
    const a = angleDeg * Math.PI / 180;
    const cosA = Math.cos(-a), sinA = Math.sin(-a);   // rotate into scan frame
    const cosB = Math.cos(a), sinB = Math.sin(a);     // rotate back
    const E = buildEdges(region, cosA, sinA);
    const segs = [];
    const step = 0.15;
    const minLen = wl * 0.6;
    sweep(E, spacing, spacing / 2, (y, xs, k) => {
      const line = [];
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const xa = xs[i], xb = xs[i + 1];
        if (xb - xa < minLen) continue;
        if (!test) { line.push(xa, xb); continue; }
        let runStart = null;
        for (let x = xa; ; x += step) {
          const xx = x > xb ? xb : x;
          const ok = test(xx * cosB - y * sinB, xx * sinB + y * cosB);
          if (ok && runStart === null) runStart = xx;
          if (runStart !== null && (!ok || xx === xb)) {
            const end = ok ? xx : xx - step / 2;
            if (end - runStart >= minLen) line.push(runStart, end);
            runStart = null;
          }
          if (xx === xb) break;
        }
      }
      if (k % 2 !== 0) { // zig-zag direction
        line.reverse();
      }
      for (let i = 0; i + 1 < line.length; i += 2) {
        const x1 = line[i], x2 = line[i + 1];
        segs.push([x1 * cosB - y * sinB, x1 * sinB + y * cosB, x2 * cosB - y * sinB, x2 * sinB + y * cosB]);
      }
    });
    return segs;
  }

  // ------------------------------------------------------------------ tree supports
  function buildTreeSupport(pos, b, layers, tops, s, progress) {
    const nL = layers.length;
    const lh = s.layerHeight;
    const thr = Math.sin(s.overhangAngle * Math.PI / 180);
    const sp = s.treeTipSpacing;
    const tipsByLayer = Array.from({ length: nL }, () => []);
    const seen = new Set();
    const nT = pos.length / 9;
    const layerFor = (z) => { // highest layer whose top <= z
      let lo = 0, hi = nL - 1, ans = -1;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (tops[m] <= z + 1e-6) { ans = m; lo = m + 1; } else hi = m - 1; }
      return ans;
    };
    for (let t = 0; t < nT; t++) {
      const o = t * 9;
      const ax = pos[o], ay = pos[o + 1], az = pos[o + 2];
      const bx = pos[o + 3], by = pos[o + 4], bz = pos[o + 5];
      const cx = pos[o + 6], cy = pos[o + 7], cz = pos[o + 8];
      const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz);
      if (nl < 1e-12) continue;
      nz /= nl;
      if (-nz <= thr) continue;
      if (Math.min(az, bz, cz) < s.firstLayerHeight + s.supportZDistance) continue;
      const minX = Math.min(ax, bx, cx), maxX = Math.max(ax, bx, cx), minY = Math.min(ay, by, cy), maxY = Math.max(ay, by, cy);
      const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (Math.abs(den) < 1e-12) continue;
      for (let gx = Math.ceil(minX / sp); gx * sp <= maxX; gx++) {
        for (let gy = Math.ceil(minY / sp); gy * sp <= maxY; gy++) {
          const px = gx * sp, py = gy * sp;
          const l1 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / den;
          const l2 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / den;
          const l3 = 1 - l1 - l2;
          if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue;
          const z = l1 * az + l2 * bz + l3 * cz;
          const L = layerFor(z - s.supportZDistance);
          if (L < 1) continue;
          const key = gx + ',' + gy + ',' + L;
          if (seen.has(key)) continue;
          seen.add(key);
          tipsByLayer[L].push([px, py]);
        }
      }
    }

    const margin = 15;
    const g = makeGrid(Math.max(0, b.minX - margin), Math.max(0, b.minY - margin),
      Math.min(s.bedX, b.maxX + margin), Math.min(s.bedY, b.maxY + margin), 0.5);
    const fieldCache = new Map();
    const field = (L) => {
      let f = fieldCache.get(L);
      if (!f) { f = distanceField(g, rasterize(g, layers[L].raw)); fieldCache.set(L, f); fieldCache.delete(L + 2); }
      return f;
    };

    const tipR = s.treeTipDiameter / 2, branchR = s.treeBranchDiameter / 2;
    const growth = Math.tan(s.treeDiameterAngle * Math.PI / 180);
    const radius = (dist) => {
      const dz = dist * lh;
      return Math.min(25, Math.min(branchR, tipR + dz * 0.5) + dz * growth);
    };
    const maxMove = lh * Math.tan(s.treeBranchAngle * Math.PI / 180);
    const xy = s.supportXYDistance;
    const mergeRange = Math.max(6, branchR * 3);
    const out = Array.from({ length: nL }, () => []);
    const killLineage = (n) => {
      const st = [n];
      while (st.length) { const c = st.pop(); if (c.dead) continue; c.dead = true; for (const p of c.parents) st.push(p); }
    };

    let active = [];
    for (let L = nL - 1; L >= 0; L--) {
      const f = (active.length || tipsByLayer[L].length) ? field(L) : null;
      for (const [x, y] of tipsByLayer[L]) {
        let px = x, py = y;
        let d = fieldAt(g, f, px, py);
        if (d < tipR + xy) {
          if (d <= 0) continue; // tip would be inside the model
          const gr = fieldGrad(g, f, px, py);
          if (!gr) continue;
          px += gr[0] * (tipR + xy - d + 0.05); py += gr[1] * (tipR + xy - d + 0.05);
          if (fieldAt(g, f, px, py) < tipR + xy * 0.5) continue;
        }
        active.push({ x: px, y: py, dist: 0, parents: [], dead: false, r: tipR });
      }
      if (!active.length) continue;
      for (const n of active) out[L].push(n);
      if (L === 0) break;
      if (L % 5 === 0) progress('Growing tree supports', 1 - L / nL);

      // move every node one layer down
      const fb = field(L - 1);
      const next = [];
      for (const n of active) {
        if (n.dead) continue;
        const nr = radius(n.dist + 1);
        // pull toward nearest neighbour to merge branches
        let best = null, bd = mergeRange;
        for (const m of active) {
          if (m === n || m.dead) continue;
          const d = Math.hypot(m.x - n.x, m.y - n.y);
          if (d < bd) { bd = d; best = m; }
        }
        let x = n.x, y = n.y;
        if (best) {
          const step = Math.min(maxMove, bd / 2);
          x += (best.x - n.x) / (bd || 1) * step; y += (best.y - n.y) / (bd || 1) * step;
        }
        let ok = fieldAt(g, fb, x, y) >= nr + xy;
        let r = nr;
        if (!ok) { // try to steer away from the model
          for (let k = 1; k <= 3 && !ok; k++) {
            const gr = fieldGrad(g, fb, x, y);
            if (!gr) break;
            const tx = x + gr[0] * maxMove * k, ty = y + gr[1] * maxMove * k;
            if (fieldAt(g, fb, tx, ty) >= nr + xy) { x = tx; y = ty; ok = true; }
          }
        }
        if (!ok) {
          const free = fieldAt(g, fb, x, y) - xy;
          if (free >= Math.max(tipR, s.lineWidth)) { r = free; ok = true; } // squeeze: thinner branch
        }
        if (!ok) {
          if (fieldAt(g, fb, n.x, n.y) <= 0 && !s.supportBuildplateOnly) continue; // rests on model
          if (s.supportBuildplateOnly) { killLineage(n); continue; }
          continue; // ends here
        }
        if (x < 1 || y < 1 || x > s.bedX - 1 || y > s.bedY - 1) { killLineage(n); continue; }
        next.push({ x, y, dist: n.dist + 1, parents: [n], dead: false, r });
      }
      // merge nodes that came together
      const merged = [];
      for (const n of next) {
        let target = null;
        for (const m of merged) {
          if (Math.hypot(m.x - n.x, m.y - n.y) < Math.max(maxMove * 1.5, Math.min(m.r, n.r) * 0.5)) { target = m; break; }
        }
        if (target) {
          const wt = target.parents.length, wn = n.parents.length;
          target.x = (target.x * wt + n.x * wn) / (wt + wn);
          target.y = (target.y * wt + n.y * wn) / (wt + wn);
          target.dist = Math.max(target.dist, n.dist);
          target.r = Math.max(target.r, n.r);
          target.parents.push(...n.parents);
        } else merged.push(n);
      }
      active = merged;
    }
    const res = [];
    let count = 0;
    for (let L = 0; L < nL; L++) {
      res.push(out[L].filter(n => !n.dead).map(n => ({ x: n.x, y: n.y, r: n.r })));
      count += res[L].length;
    }
    return { layers: res, nodes: count };
  }

  // ------------------------------------------------------------------ G-code
  const T_TRAVEL = 0, T_OUTER = 1, T_INNER = 2, T_SKIN = 3, T_INFILL = 4, T_SUPPORT = 5, T_SKIRT = 6, T_IRON = 7;
  const TYPE_NAMES = ['TRAVEL', 'WALL-OUTER', 'WALL-INNER', 'SKIN', 'FILL', 'SUPPORT', 'SKIRT', 'IRONING'];

  function writeGcode(layers, support, s, b, progress) {
    const filArea = Math.PI * (s.filamentDiameter / 2) ** 2;
    const lines = [];
    const fmt = (v) => (Math.round(v * 1000) / 1000).toString();
    const fill = (tpl) => tpl
      .replace(/\{first_layer_nozzle_temp\}/g, s.firstLayerNozzleTemp)
      .replace(/\{first_layer_bed_temp\}/g, s.firstLayerBedTemp)
      .replace(/\{nozzle_temp\}/g, s.nozzleTemp)
      .replace(/\{bed_temp\}/g, s.bedTemp)
      .replace(/\{bed_x\}/g, s.bedX)
      .replace(/\{bed_y\}/g, s.bedY);

    const header = [];
    const body = [];
    let E = 0, totalExtruded = 0, time = 0;
    let cx = 0, cy = 0, cz = 0, retracted = false;
    let lastF = 0;
    let rng = 12345;
    const rand = () => { rng = (rng * 1103515245 + 12345) & 0x7fffffff; return rng / 0x7fffffff; };
    const previews = [];

    const retract = () => {
      if (!s.retractEnable || retracted || s.retractLength <= 0) return;
      E -= s.retractLength;
      body.push('G1 F' + Math.round(s.retractSpeed * 60) + ' E' + fmt(E));
      time += s.retractLength / s.retractSpeed;
      retracted = true;
      if (s.zHop > 0) body.push('G1 F' + Math.round(s.travelSpeed * 60) + ' Z' + fmt(cz + s.zHop));
    };
    const unretract = () => {
      if (!retracted) return;
      if (s.zHop > 0) body.push('G1 F' + Math.round(s.travelSpeed * 60) + ' Z' + fmt(cz));
      E += s.retractLength;
      body.push('G1 F' + Math.round(s.retractSpeed * 60) + ' E' + fmt(E));
      time += s.retractLength / s.retractSpeed;
      retracted = false;
    };

    body.push('M82 ; absolute extrusion', 'G92 E0');
    const nL = layers.length;
    let vaseStartZ = null;

    for (let L = 0; L < nL; L++) {
      const ly = layers[L];
      const z = ly.z + s.zOffset;
      const h = ly.h;
      const wl = ly.wl;
      const flow = (s.flowPct / 100) * (L === 0 ? s.firstLayerFlowPct / 100 : 1);
      const first = L === 0;
      const sp = (v) => first ? Math.min(v, s.firstLayerSpeed) : v;

      // build ordered path list: {type, pts, closed, speed, w, fl}
      const paths = [];
      if (ly.adhesion) for (const l of ly.adhesion) paths.push({ type: T_SKIRT, pts: l, closed: true, speed: sp(s.supportSpeed), w: wl, fl: 1 });
      if (support && support.layers[L]) {
        const sw = first ? wl : s.lineWidth;
        for (const c of support.layers[L]) {
          for (let k = 0; k < s.treeWalls; k++) {
            const rr = c.r - sw / 2 - k * sw;
            if (rr < sw * 0.3) { if (k === 0) paths.push({ type: T_SUPPORT, pts: circleLoop(c.x, c.y, sw * 0.3), closed: true, speed: sp(s.supportSpeed), w: sw, fl: 1 }); break; }
            paths.push({ type: T_SUPPORT, pts: circleLoop(c.x, c.y, rr), closed: true, speed: sp(s.supportSpeed), w: sw, fl: 1 });
          }
        }
      }
      const wallPaths = [];
      for (const isl of ly.islands) {
        const seq = [];
        for (let k = 0; k < isl.walls.length; k++) {
          seq.push({ type: k === 0 ? T_OUTER : T_INNER, pts: isl.walls[k], closed: true, speed: sp(k === 0 ? s.outerWallSpeed : s.innerWallSpeed), w: wl, fl: 1 });
        }
        if (!s.outerWallFirst) seq.reverse();
        wallPaths.push(seq);
      }
      const fillPaths = [];
      for (const sg of ly.skin) fillPaths.push({ type: T_SKIN, pts: sg, closed: false, speed: sp(s.skinSpeed), w: wl, fl: 1 });
      for (const sg of ly.infill) fillPaths.push({ type: T_INFILL, pts: sg, closed: false, speed: sp(s.infillSpeed), w: wl, fl: 1 });
      const ironPaths = [];
      for (const sg of ly.ironing) ironPaths.push({ type: T_IRON, pts: sg, closed: false, speed: s.ironingSpeed, w: wl, fl: s.ironingFlow / 100, iron: true });

      // order islands by proximity
      const ordered = [];
      let px = cx, py = cy;
      const pushNearestLoops = (list) => {
        const rem = list.slice();
        while (rem.length) {
          let bi = 0, bd = Infinity;
          for (let i = 0; i < rem.length; i++) {
            const p = Array.isArray(rem[i]) ? rem[i][0].pts : rem[i].pts;
            const d = (p[0] - px) ** 2 + (p[1] - py) ** 2;
            if (d < bd) { bd = d; bi = i; }
          }
          const it = rem.splice(bi, 1)[0];
          const arr = Array.isArray(it) ? it : [it];
          for (const a of arr) ordered.push(a);
          const last = arr[arr.length - 1].pts;
          px = last[0]; py = last[1];
        }
      };
      pushNearestLoops(paths.filter(p => p.type === T_SKIRT));
      pushNearestLoops(paths.filter(p => p.type === T_SUPPORT));
      pushNearestLoops(wallPaths);
      // fills: keep scan order but start from the end closer to us
      if (fillPaths.length) {
        const f0 = fillPaths[0].pts, fl = fillPaths[fillPaths.length - 1].pts;
        const d0 = (f0[0] - px) ** 2 + (f0[1] - py) ** 2, d1 = (fl[2] - px) ** 2 + (fl[3] - py) ** 2;
        if (d1 < d0) { fillPaths.reverse(); for (const f of fillPaths) f.pts = [f.pts[2], f.pts[3], f.pts[0], f.pts[1]]; }
        for (const f of fillPaths) ordered.push(f);
      }
      for (const f of ironPaths) ordered.push(f);

      // expand into moves
      const moves = []; // {x,y,e:bool,type,speed,w,fl}
      let mx = cx, my = cy;
      for (const p of ordered) {
        const pts = p.pts;
        let start = 0;
        if (p.closed) {
          const n = pts.length / 2;
          if (s.seam === 'rear' || ly.vase) {
            let by = -Infinity;
            for (let i = 0; i < n; i++) if (pts[2 * i + 1] > by + 1e-6 || (Math.abs(pts[2 * i + 1] - by) <= 1e-6 && pts[2 * i] > pts[2 * start])) { by = pts[2 * i + 1]; start = i; }
          } else if (s.seam === 'nearest') {
            let bd = Infinity;
            for (let i = 0; i < n; i++) { const d = (pts[2 * i] - mx) ** 2 + (pts[2 * i + 1] - my) ** 2; if (d < bd) { bd = d; start = i; } }
          } else start = Math.floor(rand() * n);
          moves.push({ x: pts[2 * start], y: pts[2 * start + 1], e: false });
          for (let k = 1; k <= n; k++) {
            const i = (start + k) % n;
            moves.push({ x: pts[2 * i], y: pts[2 * i + 1], e: true, type: p.type, speed: p.speed, w: p.w, fl: p.fl });
          }
          mx = pts[2 * start]; my = pts[2 * start + 1];
        } else {
          moves.push({ x: pts[0], y: pts[1], e: false });
          moves.push({ x: pts[2], y: pts[3], e: true, type: p.type, speed: p.speed, w: p.w, fl: p.fl });
          mx = pts[2]; my = pts[3];
        }
      }

      // minimum layer time: slow down extrusion if the layer is too quick
      let lt = 0, ex = cx, ey = cy;
      for (const m of moves) { const d = Math.hypot(m.x - ex, m.y - ey); lt += d / (m.e ? m.speed : s.travelSpeed); ex = m.x; ey = m.y; }
      let slow = 1;
      if (s.minLayerTime > 0 && lt < s.minLayerTime && lt > 0) slow = lt / s.minLayerTime;

      // emit layer
      body.push(';LAYER:' + L);
      const fanPct = L === 0 ? 0 : s.fanSpeed * Math.min(1, L / Math.max(1, s.fanFullLayer));
      if (L <= s.fanFullLayer) body.push(fanPct > 0 ? 'M106 S' + Math.round(fanPct * 2.55) : 'M107');
      if (L === 1) {
        if (s.nozzleTemp !== s.firstLayerNozzleTemp) body.push('M104 S' + s.nozzleTemp);
        if (s.bedTemp !== s.firstLayerBedTemp) body.push('M140 S' + s.bedTemp);
      }
      const vaseRise = ly.vase && vaseStartZ !== null;
      if (!vaseRise) {
        retract();
        body.push('G0 F' + Math.round(s.travelSpeed * 60) + ' Z' + fmt(z));
        time += Math.abs(z - cz) / 10;
        cz = z;
      }
      const segs = [], types = [];
      let lastType = -1;
      // total extrusion length for vase Z ramp
      let vaseLen = 0, vaseAcc = 0;
      if (vaseRise) { let qx = cx, qy = cy; for (const m of moves) { if (m.e) vaseLen += Math.hypot(m.x - qx, m.y - qy); qx = m.x; qy = m.y; } }
      const zFrom = cz;
      for (const m of moves) {
        const d = Math.hypot(m.x - cx, m.y - cy);
        if (!m.e) {
          if (d < 1e-4) continue;
          if (d > s.retractMinTravel && !vaseRise) retract();
          body.push('G0 F' + Math.round(s.travelSpeed * 60) + ' X' + fmt(m.x) + ' Y' + fmt(m.y));
          time += d / s.travelSpeed;
          segs.push(cx, cy, m.x, m.y); types.push(T_TRAVEL);
          cx = m.x; cy = m.y; lastF = 0;
          continue;
        }
        if (d < 1e-4) continue;
        unretract();
        if (m.type !== lastType) { body.push(';TYPE:' + TYPE_NAMES[m.type]); lastType = m.type; }
        const area = (m.w - h) * h + Math.PI * (h / 2) ** 2;
        const de = d * area / filArea * flow * m.fl;
        E += de; totalExtruded += de;
        const speed = Math.max(Math.min(m.speed, s.minSpeed), m.speed * slow);
        const F = Math.round(speed * 60);
        let line = 'G1';
        if (F !== lastF) { line += ' F' + F; lastF = F; }
        line += ' X' + fmt(m.x) + ' Y' + fmt(m.y);
        if (vaseRise) {
          vaseAcc += d;
          cz = zFrom + (z - zFrom) * Math.min(1, vaseAcc / (vaseLen || 1));
          line += ' Z' + fmt(cz);
        }
        line += ' E' + fmt(E);
        body.push(line);
        time += d / speed;
        segs.push(cx, cy, m.x, m.y); types.push(m.type);
        cx = m.x; cy = m.y;
      }
      if (ly.vase) { cz = z; vaseStartZ = z; }
      previews.push({ z: ly.z, segs: new Float32Array(segs), types: new Uint8Array(types) });
      if (L % 10 === 0) progress('Writing G-code', L / nL);
    }
    retract();
    const lengthM = totalExtruded / 1000;
    const grams = totalExtruded * filArea / 1000 * s.filamentDensity;
    const stats = {
      timeSec: Math.round(time * 1.07 + 60), // small allowance for acceleration
      filamentM: lengthM,
      grams,
      cost: grams / 1000 * (s.filamentCostPerKg || 0),
      supportNodes: support ? support.nodes : 0
    };
    header.push(';FLAVOR:Marlin', ';Generated by PocketSlicer',
      ';TIME:' + stats.timeSec, ';Filament used: ' + lengthM.toFixed(3) + 'm', ';Layer height: ' + s.layerHeight,
      ';LAYER_COUNT:' + layers.length,
      ';MINX:' + fmt(b.minX) + ' ;MINY:' + fmt(b.minY) + ' ;MAXX:' + fmt(b.maxX) + ' ;MAXY:' + fmt(b.maxY) + ' ;MAXZ:' + fmt(b.maxZ),
      fill(s.startGcode), 'M104 S' + s.firstLayerNozzleTemp, 'M140 S' + s.firstLayerBedTemp, 'G90');
    const gcode = header.join('\n') + '\n' + body.join('\n') + '\n' + fill(s.endGcode) + '\n';
    return { gcode, preview: previews, stats };
  }

  const api = { parseSTL, bounds, slice, offsetLoop, polyArea, TYPE_NAMES };

  // ---- worker glue
  const isWorker = typeof importScripts === 'function' && typeof window === 'undefined' && typeof self !== 'undefined';
  if (isWorker) {
    self.onmessage = (ev) => {
      const { positions, settings } = ev.data;
      try {
        let last = 0;
        const res = slice(positions, settings, (msg, f) => {
          const now = Date.now();
          if (now - last > 120) { last = now; self.postMessage({ type: 'progress', msg, f }); }
        });
        const transfers = [];
        for (const p of res.preview) transfers.push(p.segs.buffer, p.types.buffer);
        self.postMessage({ type: 'done', result: res }, transfers);
      } catch (e) {
        self.postMessage({ type: 'error', message: e.message || String(e), stack: e.stack });
      }
    };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PSEngine = api;
})(typeof self !== 'undefined' ? self : this);
