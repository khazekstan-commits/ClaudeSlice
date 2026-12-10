/* PocketSlicer UI: model loading, transforms, settings, profiles, slicing worker, viewers, saving. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const SCHEMA = PSSettings.SCHEMA;
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } }
  };

  // ------------------------------------------------------------ state
  const st = {
    fileName: 'model',
    models: [],          // models on the plate
    sel: 0,              // selected model index
    triModel: null,      // owner model of each merged triangle
    placed: null,        // transformed + placed on bed
    normals: null,
    rot: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    mirror: false,
    settings: Object.assign(PSSettings.defaults(), LS.get('ps.settings', {})),
    profile: LS.get('ps.currentProfile', 'Neptune 3 Pro PLA'),
    result: null,
    stale: true,
    view: 'model',
    layer: 0,
    cam: { yaw: -0.7, pitch: 0.95, dist: 1, panX: 0, panY: 0, zoom2d: 1 },
  };

  // ------------------------------------------------------------ toast / busy
  let toastTimer = 0;
  function toast(msg, ms) {
    const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), ms || 2600);
  }
  function busy(on, msg, f) {
    $('busy').classList.toggle('hidden', !on);
    if (msg) $('busyMsg').textContent = msg;
    $('busyBar').style.width = Math.round((f || 0) * 100) + '%';
  }

  // ------------------------------------------------------------ settings form
  function buildSettingsForm() {
    const host = $('settings');
    host.innerHTML = '';
    const defs = PSSettings.defaults();
    for (const sec of SCHEMA) {
      const det = document.createElement('details');
      det.className = 'group';
      det.dataset.sec = sec.id;
      if (sec.open) det.open = true;
      const sum = document.createElement('summary');
      sum.textContent = sec.title;
      det.appendChild(sum);
      const body = document.createElement('div');
      body.className = 'body';
      for (const f of sec.fields) {
        let wrap;
        if (f.type === 'text') {
          wrap = document.createElement('div');
          wrap.className = 'textrow';
          const lab = document.createElement('label'); lab.textContent = f.label; wrap.appendChild(lab);
          const ta = document.createElement('textarea'); ta.value = st.settings[f.key]; ta.spellcheck = false;
          ta.addEventListener('change', () => setSetting(f.key, ta.value));
          wrap.appendChild(ta);
        } else {
          wrap = document.createElement('div');
          wrap.className = 'row';
          const lab = document.createElement('label'); lab.textContent = f.label; wrap.appendChild(lab);
          let inp;
          if (f.type === 'bool') {
            inp = document.createElement('input'); inp.type = 'checkbox'; inp.checked = !!st.settings[f.key];
            inp.addEventListener('change', () => setSetting(f.key, inp.checked));
          } else if (f.type === 'range') {
            inp = document.createElement('input'); inp.type = 'range';
            inp.min = f.min; inp.max = f.max; inp.step = f.step; inp.value = st.settings[f.key];
            inp.className = 'slider';
            const tag = document.createElement('span'); tag.className = 'unit levelTag';
            const desc = document.createElement('div'); desc.className = 'help levelDesc';
            const show = () => {
              const lv = PSSettings.ANTI_SQUISH[+inp.value];
              tag.textContent = f.levels[+inp.value];
              desc.textContent = lv ? lv.desc : '';
            };
            inp.addEventListener('input', show);
            inp.addEventListener('change', () => setSetting(f.key, +inp.value));
            show();
            wrap.appendChild(inp); wrap.appendChild(tag);
            wrap.classList.add('rangeRow');
            wrap.dataset.key = f.key;
            wrap.dataset.search = (f.label + ' ' + sec.title + ' ' + (f.help || '') + ' elephant hinge squish').toLowerCase();
            body.appendChild(wrap);
            body.appendChild(desc);
            if (f.help) { const h = document.createElement('div'); h.className = 'help'; h.textContent = f.help; h.dataset.helpFor = f.key; body.appendChild(h); }
            continue;
          } else if (f.type === 'select') {
            inp = document.createElement('select');
            for (const [v, t] of f.options) { const o = document.createElement('option'); o.value = v; o.textContent = t; inp.appendChild(o); }
            inp.value = st.settings[f.key];
            inp.addEventListener('change', () => setSetting(f.key, inp.value));
          } else {
            inp = document.createElement('input'); inp.type = 'number'; inp.inputMode = 'decimal';
            inp.step = f.step; inp.min = f.min; inp.max = f.max; inp.value = st.settings[f.key];
            inp.addEventListener('change', () => {
              let v = parseFloat(inp.value);
              if (!isFinite(v)) v = f.def;
              v = Math.min(f.max, Math.max(f.min, v));
              if (f.step >= 1) v = Math.round(v);
              inp.value = v;
              setSetting(f.key, v);
            });
          }
          wrap.appendChild(inp);
          const u = document.createElement('span'); u.className = 'unit'; u.textContent = f.unit || ''; wrap.appendChild(u);
          if (st.settings[f.key] !== defs[f.key]) wrap.classList.add('changed');
        }
        wrap.dataset.key = f.key;
        wrap.dataset.search = (f.label + ' ' + sec.title + ' ' + (f.help || '')).toLowerCase();
        body.appendChild(wrap);
        if (f.help) {
          const h = document.createElement('div'); h.className = 'help'; h.textContent = f.help;
          h.dataset.helpFor = f.key; body.appendChild(h);
        }
      }
      det.appendChild(body);
      host.appendChild(det);
    }
    applySearch();
  }
  function setSetting(key, v) {
    st.settings[key] = v;
    LS.set('ps.settings', st.settings);
    const row = document.querySelector('[data-key="' + key + '"]');
    if (row && row.classList.contains('row')) row.classList.toggle('changed', v !== PSSettings.defaults()[key]);
    markStale();
    if (key === 'overhangAngle' || key === 'supportEnable' || key.startsWith('bed')) { if (st.models.length) placeModel(); draw(); }
  }
  function applySearch() {
    const q = $('search').value.trim().toLowerCase();
    for (const det of document.querySelectorAll('#settings details')) {
      let any = false;
      for (const el of det.querySelectorAll('[data-key]')) {
        const show = !q || el.dataset.search.includes(q);
        el.classList.toggle('hidden', !show);
        const h = det.querySelector('[data-help-for="' + el.dataset.key + '"]');
        if (h) h.classList.toggle('hidden', !show);
        if (show) any = true;
      }
      det.classList.toggle('hidden', !any);
      if (q && any) det.open = true;
    }
  }
  $('search').addEventListener('input', applySearch);

  // ------------------------------------------------------------ profiles
  function profiles() {
    const p = LS.get('ps.profiles', null);
    if (p && Object.keys(p).length) return p;
    const d = { 'Neptune 3 Pro PLA': PSSettings.defaults() };
    LS.set('ps.profiles', d);
    return d;
  }
  function refreshProfiles() {
    const p = profiles();
    const sel = $('profileSel');
    sel.innerHTML = '';
    for (const name of Object.keys(p)) { const o = document.createElement('option'); o.value = o.textContent = name; sel.appendChild(o); }
    if (!p[st.profile]) st.profile = Object.keys(p)[0];
    sel.value = st.profile;
  }
  $('profileSel').addEventListener('change', () => {
    const p = profiles();
    st.profile = $('profileSel').value;
    LS.set('ps.currentProfile', st.profile);
    st.settings = Object.assign(PSSettings.defaults(), p[st.profile]);
    LS.set('ps.settings', st.settings);
    buildSettingsForm(); markStale(); if (st.models.length) placeModel(); draw();
    toast('Loaded profile "' + st.profile + '"');
  });
  $('profSave').addEventListener('click', () => {
    const p = profiles(); p[st.profile] = Object.assign({}, st.settings); LS.set('ps.profiles', p); toast('Saved "' + st.profile + '"');
  });
  $('profSaveAs').addEventListener('click', () => {
    const name = (prompt('Profile name', st.profile + ' copy') || '').trim();
    if (!name) return;
    const p = profiles(); p[name] = Object.assign({}, st.settings); LS.set('ps.profiles', p);
    st.profile = name; LS.set('ps.currentProfile', name); refreshProfiles(); toast('Saved "' + name + '"');
  });
  $('profDelete').addEventListener('click', () => {
    const p = profiles();
    if (Object.keys(p).length <= 1) { toast('Keep at least one profile.'); return; }
    if (!confirm('Delete profile "' + st.profile + '"?')) return;
    delete p[st.profile]; LS.set('ps.profiles', p);
    st.profile = Object.keys(p)[0]; LS.set('ps.currentProfile', st.profile);
    refreshProfiles(); $('profileSel').dispatchEvent(new Event('change'));
  });
  $('profExport').addEventListener('click', () => {
    saveText(st.profile.replace(/[^\w .-]/g, '') + '.json', JSON.stringify({ name: st.profile, settings: st.settings }, null, 2), 'application/json');
  });
  $('profImport').addEventListener('click', () => $('profileInput').click());
  $('profileInput').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      const name = j.name || f.name.replace(/\.json$/i, '');
      const p = profiles(); p[name] = Object.assign(PSSettings.defaults(), j.settings || j); LS.set('ps.profiles', p);
      st.profile = name; refreshProfiles(); $('profileSel').dispatchEvent(new Event('change'));
    } catch (err) { toast('Could not read that profile: ' + err.message, 4000); }
  });
  $('profReset').addEventListener('click', () => {
    if (!confirm('Reset all settings to defaults?')) return;
    st.settings = PSSettings.defaults(); LS.set('ps.settings', st.settings); buildSettingsForm(); markStale(); draw();
  });

  // ------------------------------------------------------------ models (several per plate)
  // Each model keeps its own original mesh and transform; st.placed / st.normals hold the
  // whole plate merged, which is what gets drawn and sliced.
  const ID = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  let nextId = 1;
  function newModel(name, base) {
    return { id: nextId++, name, base, rot: ID.slice(), mirror: false, scale: 100, x: 0, y: 0, placed: null, bounds: null };
  }
  function sel() { return st.models[st.sel] || null; }

  $('btnOpen').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []); e.target.value = '';
    if (!files.length) return;
    let added = 0;
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      busy(true, 'Reading ' + f.name, (i + 0.5) / files.length);
      try {
        const tri = PSEngine.parseSTL(await f.arrayBuffer());
        if (!tri.length) throw new Error('No triangles found.');
        const m = newModel(f.name.replace(/\.[^.]+$/, '') || 'model', tri);
        transformModel(m);
        st.models.push(m); added++;
      } catch (err) {
        toast('Could not open ' + f.name + ': ' + err.message, 5000);
      }
    }
    busy(false);
    if (!added) return;
    st.sel = st.models.length - 1;
    arrange(false);
    $('empty').classList.add('hidden');
    $('modelGroup').open = true;
    setView('model');
    toast(added === 1 ? 'Added ' + sel().name : 'Added ' + added + ' models');
  });

  function mul3(a, b) {
    const r = new Array(9);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
    return r;
  }

  // Rotate/scale/mirror a model and put its centre at (m.x, m.y), sitting on the bed.
  function transformModel(m) {
    const src = m.base, n = src.length, out = new Float32Array(n);
    const R = m.rot, sc = Math.max(0.01, m.scale / 100), mx = m.mirror ? -1 : 1;
    for (let i = 0; i < n; i += 3) {
      const x = src[i] * mx, y = src[i + 1], z = src[i + 2];
      out[i] = (R[0] * x + R[1] * y + R[2] * z) * sc;
      out[i + 1] = (R[3] * x + R[4] * y + R[5] * z) * sc;
      out[i + 2] = (R[6] * x + R[7] * y + R[8] * z) * sc;
    }
    if (m.mirror) for (let t = 0; t < n; t += 9) for (let k = 0; k < 3; k++) { const a = out[t + 3 + k]; out[t + 3 + k] = out[t + 6 + k]; out[t + 6 + k] = a; }
    const b = PSEngine.bounds(out);
    const dx = m.x - (b.minX + b.maxX) / 2, dy = m.y - (b.minY + b.maxY) / 2;
    for (let i = 0; i < n; i += 3) { out[i] += dx; out[i + 1] += dy; out[i + 2] -= b.minZ; }
    m.placed = out;
    m.bounds = PSEngine.bounds(out);
  }

  // Shelf-pack all models' footprints with a gap, then centre the group on the bed.
  function arrange(announce) {
    const s = st.settings, gap = 6;
    if (!st.models.length) { rebuildPlate(); return; }
    for (const m of st.models) { m.x = 0; m.y = 0; transformModel(m); }
    const items = st.models.map(m => ({ m, w: m.bounds.maxX - m.bounds.minX, d: m.bounds.maxY - m.bounds.minY }));
    items.sort((a, b) => b.d - a.d);
    let x = 0, y = 0, rowD = 0, maxW = 0;
    const maxRow = Math.max(s.bedX - 10, ...items.map(i => i.w));
    for (const it of items) {
      if (x > 0 && x + it.w > maxRow) { x = 0; y += rowD + gap; rowD = 0; }
      it.px = x + it.w / 2; it.py = y + it.d / 2;
      x += it.w + gap; rowD = Math.max(rowD, it.d); maxW = Math.max(maxW, x - gap);
    }
    const totD = y + rowD;
    for (const it of items) {
      it.m.x = s.bedX / 2 - maxW / 2 + it.px;
      it.m.y = s.bedY / 2 + totD / 2 - it.py; // first row at the back
      transformModel(it.m);
    }
    rebuildPlate();
    if (announce) toast(plateFits() ? 'Arranged ' + st.models.length + ' models' : 'Arranged, but they do not all fit on the bed', 3000);
  }

  function plateFits() {
    const s = st.settings;
    return st.models.every(m => m.bounds.minX >= 0 && m.bounds.minY >= 0 && m.bounds.maxX <= s.bedX && m.bounds.maxY <= s.bedY && m.bounds.maxZ <= s.bedZ);
  }
  function overlaps() {
    const out = [];
    for (let i = 0; i < st.models.length; i++) for (let j = i + 1; j < st.models.length; j++) {
      const a = st.models[i].bounds, b = st.models[j].bounds;
      if (a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY) out.push([st.models[i].name, st.models[j].name]);
    }
    return out;
  }

  // Merge all models into one triangle list (for drawing and slicing).
  function rebuildPlate() {
    let total = 0;
    for (const m of st.models) total += m.placed.length;
    if (!total) { st.placed = null; st.normals = null; st.triModel = null; st.bounds = null; }
    else {
      const P = new Float32Array(total), owner = new Uint16Array(total / 9);
      let o = 0;
      st.models.forEach((m, mi) => { P.set(m.placed, o); owner.fill(mi, o / 9, (o + m.placed.length) / 9); o += m.placed.length; });
      const nt = total / 9, nr = new Float32Array(nt * 3);
      for (let t = 0; t < nt; t++) {
        const q = t * 9;
        const ux = P[q + 3] - P[q], uy = P[q + 4] - P[q + 1], uz = P[q + 5] - P[q + 2];
        const vx = P[q + 6] - P[q], vy = P[q + 7] - P[q + 1], vz = P[q + 8] - P[q + 2];
        const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
        const l = Math.hypot(x, y, z) || 1;
        nr[t * 3] = x / l; nr[t * 3 + 1] = y / l; nr[t * 3 + 2] = z / l;
      }
      st.placed = P; st.normals = nr; st.triModel = owner; st.bounds = PSEngine.bounds(P);
    }
    $('btnSlice').disabled = !st.placed;
    $('empty').classList.toggle('hidden', !!st.placed);
    refreshModelPanel();
    markStale();
    if (st.view === 'model') setView('model'); else draw();
  }

  function refreshModelPanel() {
    const list = $('modelList');
    list.innerHTML = '';
    st.models.forEach((m, i) => {
      const b = document.createElement('button');
      b.className = 'chip' + (i === st.sel ? ' active' : '');
      b.textContent = m.name;
      b.addEventListener('click', () => { st.sel = i; refreshModelPanel(); if (st.view !== 'model') setView('model'); else draw(); });
      list.appendChild(b);
    });
    const m = sel();
    $('modelEdit').classList.toggle('hidden', !m);
    if (!st.models.length) { $('modelInfo').textContent = 'No models. Tap Open STL (you can pick several at once).'; return; }
    const s = st.settings;
    let info = st.models.length + (st.models.length === 1 ? ' model' : ' models') + ' on the plate.';
    if (!plateFits()) info += ' <span style="color:var(--warn)">Something is off the bed.</span>';
    const ov = overlaps();
    if (ov.length) info += ' <span style="color:var(--warn)">Overlapping: ' + ov.map(p => p.join(' & ')).join(', ') + ' — tap Arrange.</span>';
    if (m) {
      const B = m.bounds;
      info += '<br>Selected: <b>' + m.name + '</b> — ' + (B.maxX - B.minX).toFixed(1) + ' × ' + (B.maxY - B.minY).toFixed(1) + ' × ' + (B.maxZ - B.minZ).toFixed(1) + ' mm';
      $('scale').value = m.scale;
      $('posX').value = (m.x).toFixed(1); $('posY').value = (m.y).toFixed(1);
    }
    $('modelInfo').innerHTML = info;
  }

  function editSel(fn) { const m = sel(); if (!m) return; fn(m); transformModel(m); rebuildPlate(); }
  document.querySelectorAll('[data-rot]').forEach(btn => btn.addEventListener('click', () => editSel(m => {
    const ax = btn.dataset.rot;
    const R = ax === 'x' ? [1, 0, 0, 0, 0, -1, 0, 1, 0] : ax === 'y' ? [0, 0, 1, 0, 1, 0, -1, 0, 0] : [0, -1, 0, 1, 0, 0, 0, 0, 1];
    m.rot = mul3(R, m.rot);
  })));
  $('mirrorX').addEventListener('click', () => editSel(m => { m.mirror = !m.mirror; }));
  $('resetModel').addEventListener('click', () => editSel(m => { m.rot = ID.slice(); m.mirror = false; m.scale = 100; }));
  $('scale').addEventListener('change', () => editSel(m => { m.scale = Math.max(1, parseFloat($('scale').value) || 100); }));
  $('posX').addEventListener('change', () => editSel(m => { m.x = parseFloat($('posX').value) || m.x; }));
  $('posY').addEventListener('change', () => editSel(m => { m.y = parseFloat($('posY').value) || m.y; }));
  $('btnDuplicate').addEventListener('click', () => {
    const m = sel(); if (!m) return;
    const c = newModel(m.name + ' copy', m.base);
    Object.assign(c, { rot: m.rot.slice(), mirror: m.mirror, scale: m.scale });
    st.models.push(c); st.sel = st.models.length - 1;
    arrange(true);
  });
  $('btnRemove').addEventListener('click', () => {
    if (!sel()) return;
    st.models.splice(st.sel, 1);
    st.sel = Math.max(0, Math.min(st.sel, st.models.length - 1));
    rebuildPlate();
  });
  $('btnArrange').addEventListener('click', () => arrange(true));
  $('btnClear').addEventListener('click', () => {
    if (!st.models.length || !confirm('Remove all models from the plate?')) return;
    st.models = []; st.sel = 0; rebuildPlate();
  });
  // nudge buttons move the selected model 5 mm
  document.querySelectorAll('[data-nudge]').forEach(btn => btn.addEventListener('click', () => editSel(m => {
    const [dx, dy] = btn.dataset.nudge.split(',').map(Number);
    m.x += dx; m.y += dy;
  })));

  function placeModel() { // called when bed size / settings change
    for (const m of st.models) transformModel(m);
    rebuildPlate();
  }

  function markStale() {
    st.stale = true;
    if (st.result) { $('btnSlice').textContent = 'Re-slice'; }
  }

  // ------------------------------------------------------------ slicing
  let worker = null;
  function getWorker() {
    if (worker) return worker;
    try { worker = new Worker('engine.js'); } catch (e) { worker = null; }
    return worker;
  }
  $('btnSlice').addEventListener('click', () => {
    if (!st.placed) return;
    if (overlaps().length && !confirm('Some models overlap, so they would print fused together. Slice anyway? (Tap Arrange to space them out.)')) return;
    const settings = PSSettings.effective(Object.assign({}, st.settings));
    busy(true, 'Starting…', 0);
    const positions = new Float32Array(st.placed);
    const w = getWorker();
    if (w) {
      w.onmessage = (ev) => {
        const m = ev.data;
        if (m.type === 'progress') busy(true, m.msg + '…', m.f);
        else if (m.type === 'done') { busy(false); onSliced(m.result); }
        else if (m.type === 'error') { busy(false); toast('Slicing failed: ' + m.message, 6000); console.error(m.stack); }
      };
      w.onerror = (e) => { busy(false); toast('Slicer error: ' + (e.message || 'unknown'), 6000); worker = null; };
      w.postMessage({ positions, settings }, [positions.buffer]);
    } else {
      setTimeout(() => {
        try { onSliced(PSEngine.slice(positions, settings, () => {})); } catch (e) { toast('Slicing failed: ' + e.message, 6000); }
        busy(false);
      }, 30);
    }
  });
  function fmtTime(sec) {
    const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
    return h ? h + 'h ' + m + 'm' : m + 'm';
  }
  function onSliced(res) {
    st.result = res; st.stale = false;
    $('btnSave').disabled = false;
    $('btnSlice').textContent = 'Slice';
    const s = res.stats;
    $('stats').innerHTML = '<span>Time <b>' + fmtTime(s.timeSec) + '</b></span>' +
      '<span>Filament <b>' + s.filamentM.toFixed(2) + ' m</b></span>' +
      '<span>Weight <b>' + s.grams.toFixed(1) + ' g</b></span>' +
      (s.cost ? '<span>Cost <b>$' + s.cost.toFixed(2) + '</b></span>' : '') +
      '<span>Layers <b>' + s.layers + '</b></span>' +
      (s.supportNodes ? '<span>Support <b>on</b></span>' : '');
    $('stats').classList.remove('hidden');
    $('warnings').textContent = (res.warnings || []).join(' ');
    $('warnings').classList.toggle('hidden', !(res.warnings || []).length);
    const sl = $('layerSlider');
    sl.max = res.preview.length - 1;
    st.layer = res.preview.length - 1; sl.value = st.layer;
    setView('stack');
    toast('Sliced in ' + (s.sliceMs / 1000).toFixed(1) + ' s');
  }

  // ------------------------------------------------------------ saving
  function saveText(name, text, mime) {
    if (window.AndroidBridge && window.AndroidBridge.saveFile) {
      window.AndroidBridge.saveFile(name, mime || 'text/plain', text);
      return;
    }
    const blob = new Blob([text], { type: mime || 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  window.PSOnSaved = (ok, msg) => toast(ok ? 'Saved ' + (msg || '') : 'Save failed: ' + (msg || ''), 3500);
  $('btnSave').addEventListener('click', () => {
    if (!st.result) return;
    if (st.stale) toast('Settings changed since slicing — saving the last slice.', 3500);
    saveText((st.models.length === 1 ? st.models[0].name : 'plate-' + st.models.length + '-models') + '.gcode', st.result.gcode, 'text/x.gcode');
  });

  // ------------------------------------------------------------ viewer
  const canvas = $('view');
  const ctx = canvas.getContext('2d');
  const COLORS = ['#7d86a8', '#ff5a4f', '#3ccf6a', '#f2c230', '#ff9533', '#3fbfff', '#9aa0a8', '#d070e0'];
  const NAMES = ['Travel', 'Outer wall', 'Inner wall', 'Top/bottom', 'Infill', 'Support', 'Skirt/brim', 'Ironing'];
  let W = 0, H = 0, dpr = 1;
  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = canvas.getBoundingClientRect();
    W = r.width; H = r.height;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    draw();
  }
  window.addEventListener('resize', resize);

  document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => setView(t.dataset.view)));
  function setView(v) {
    if ((v === 'layer' || v === 'stack') && !st.result) { toast('Slice first to see the preview.'); v = 'model'; }
    st.view = v;
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === v));
    $('layerBar').classList.toggle('hidden', v === 'model');
    const lg = $('legend');
    if (v === 'model') {
      const items = [];
      if (st.models.length > 1) items.push('<div><span style="background:#f0aa3c"></span>Selected</div>');
      if (st.settings.supportEnable && st.placed) items.push('<div><span style="background:#e0605a"></span>Needs support</div>');
      lg.classList.toggle('hidden', !items.length);
      lg.innerHTML = items.join('');
    } else {
      lg.classList.remove('hidden');
      lg.innerHTML = NAMES.map((n, i) => i === 0 && !$('showTravel').checked ? '' : '<div><span style="background:' + COLORS[i] + '"></span>' + n + '</div>').join('');
    }
    updateLayerLabel();
    draw();
  }
  $('showTravel').addEventListener('change', () => setView(st.view));
  $('layerSlider').addEventListener('input', () => { st.layer = +$('layerSlider').value; updateLayerLabel(); draw(); });
  $('layerDown').addEventListener('click', () => stepLayer(-1));
  $('layerUp').addEventListener('click', () => stepLayer(1));
  function stepLayer(d) {
    if (!st.result) return;
    st.layer = Math.max(0, Math.min(st.result.preview.length - 1, st.layer + d));
    $('layerSlider').value = st.layer; updateLayerLabel(); draw();
  }
  function updateLayerLabel() {
    if (!st.result) { $('layerLabel').textContent = ''; return; }
    const l = st.result.preview[st.layer];
    $('layerLabel').textContent = 'L' + (st.layer + 1) + ' · ' + l.z.toFixed(2) + ' mm';
  }

  // camera for 3D views
  function camera() {
    const s = st.settings;
    const B = st.bounds || { minX: 0, maxX: s.bedX, minY: 0, maxY: s.bedY, minZ: 0, maxZ: 20 };
    const tx = s.bedX / 2, ty = s.bedY / 2, tz = (B.maxZ - B.minZ) / 3;
    const cy = Math.cos(st.cam.yaw), sy = Math.sin(st.cam.yaw), cp = Math.cos(st.cam.pitch), sp = Math.sin(st.cam.pitch);
    const S = Math.max(s.bedX, s.bedY);
    const D = S * 1.6 * st.cam.dist;          // camera distance from target
    const F = Math.min(W, H) * 1.3;           // focal length in px
    return {
      proj(x, y, z) {
        x -= tx; y -= ty; z -= tz;
        const x1 = x * cy + y * sy, y1 = -x * sy + y * cy; // yaw around Z
        const y2 = y1 * cp - z * sp, z2 = y1 * sp + z * cp; // pitch; y2 = depth away from camera
        const k = F / Math.max(1, D + y2);
        return [W / 2 + x1 * k + st.cam.panX, H / 2 - z2 * k + st.cam.panY, y2];
      },
      eye(nx, ny, nz) { // normal in view space z (toward viewer positive)
        const x1 = nx * cy + ny * sy, y1 = -nx * sy + ny * cy;
        const y2 = y1 * cp - nz * sp;
        return -y2;
      }
    };
  }
  function drawBed(cam) {
    const s = st.settings;
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#262b33';
    ctx.beginPath();
    for (let x = 0; x <= s.bedX + 0.01; x += 10) { const a = cam.proj(x, 0, 0), b = cam.proj(x, s.bedY, 0); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
    for (let y = 0; y <= s.bedY + 0.01; y += 10) { const a = cam.proj(0, y, 0), b = cam.proj(s.bedX, y, 0); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
    ctx.stroke();
    ctx.strokeStyle = '#4a5566';
    ctx.beginPath();
    const c = [[0, 0], [s.bedX, 0], [s.bedX, s.bedY], [0, s.bedY]];
    c.forEach((p, i) => { const q = cam.proj(p[0], p[1], 0); if (i) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); });
    ctx.closePath(); ctx.stroke();
    const o = cam.proj(0, 0, 0);
    ctx.fillStyle = '#4a5566'; ctx.font = '11px system-ui'; ctx.fillText('front', (cam.proj(s.bedX / 2, 0, 0))[0] - 12, (cam.proj(s.bedX / 2, 0, 0))[1] + 14);
    ctx.fillText('0,0', o[0] - 8, o[1] + 14);
  }

  let interacting = false, idleTimer = 0;
  function drawModel(cam) {
    const P = st.placed;
    if (!P) return;
    const nt = P.length / 9;
    const limit = interacting ? 25000 : 400000;
    const stride = Math.max(1, Math.ceil(nt / limit));
    const cnt = Math.ceil(nt / stride);
    const sx = new Float32Array(cnt * 6), depth = new Float32Array(cnt), idx = new Uint32Array(cnt), tri = new Uint32Array(cnt);
    let k = 0;
    for (let t = 0; t < nt; t += stride) {
      const o = t * 9;
      const a = cam.proj(P[o], P[o + 1], P[o + 2]), b = cam.proj(P[o + 3], P[o + 4], P[o + 5]), c = cam.proj(P[o + 6], P[o + 7], P[o + 8]);
      sx[k * 6] = a[0]; sx[k * 6 + 1] = a[1]; sx[k * 6 + 2] = b[0]; sx[k * 6 + 3] = b[1]; sx[k * 6 + 4] = c[0]; sx[k * 6 + 5] = c[1];
      depth[k] = (a[2] + b[2] + c[2]); idx[k] = k; tri[k] = t; k++;
    }
    const order = Array.from(idx.subarray(0, k)).sort((i, j) => depth[j] - depth[i]);
    const s = st.settings;
    const thr = Math.sin(s.overhangAngle * Math.PI / 180);
    const N = st.normals;
    for (const i of order) {
      const t = tri[i];
      const nx = N[t * 3], ny = N[t * 3 + 1], nz = N[t * 3 + 2];
      const facing = cam.eye(nx, ny, nz);
      let l = 0.35 + 0.6 * Math.abs(facing);
      const over = s.supportEnable && -nz > thr;
      const isSel = st.models.length > 1 && st.triModel && st.triModel[t] === st.sel;
      const r = over ? 224 * l : isSel ? 240 * l : 70 * l + 30, g = over ? 96 * l : isSel ? 170 * l + 20 : 150 * l + 20, bl = over ? 90 * l : isSel ? 60 * l : 230 * l + 20;
      ctx.fillStyle = 'rgb(' + (r | 0) + ',' + (g | 0) + ',' + (bl | 0) + ')';
      ctx.beginPath();
      ctx.moveTo(sx[i * 6], sx[i * 6 + 1]); ctx.lineTo(sx[i * 6 + 2], sx[i * 6 + 3]); ctx.lineTo(sx[i * 6 + 4], sx[i * 6 + 5]);
      ctx.closePath(); ctx.fill();
      if (!interacting) { ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 0.7; ctx.stroke(); } // hide anti-alias seams
    }
  }

  function drawStack(cam) {
    const pv = st.result.preview;
    const travel = $('showTravel').checked;
    // lower layers: outer walls + support only (fast), current layer: everything
    const maxL = st.layer;
    const step = Math.max(1, Math.ceil(maxL / (interacting ? 80 : 400)));
    ctx.lineWidth = 1;
    for (let L = 0; L < maxL; L += step) {
      const l = pv[L];
      const shade = 0.45 + 0.4 * (L / Math.max(1, maxL));
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(' + Math.round(255 * shade) + ',' + Math.round(110 * shade) + ',' + Math.round(90 * shade) + ',0.9)';
      for (let k = 0; k < l.types.length; k++) {
        if (l.types[k] !== 1) continue;
        const a = cam.proj(l.segs[4 * k], l.segs[4 * k + 1], l.z), b = cam.proj(l.segs[4 * k + 2], l.segs[4 * k + 3], l.z);
        ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
      }
      ctx.stroke();
      ctx.beginPath(); ctx.strokeStyle = 'rgba(63,191,255,0.55)';
      for (let k = 0; k < l.types.length; k++) {
        if (l.types[k] !== 5) continue;
        const a = cam.proj(l.segs[4 * k], l.segs[4 * k + 1], l.z), b = cam.proj(l.segs[4 * k + 2], l.segs[4 * k + 3], l.z);
        ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
      }
      ctx.stroke();
    }
    const l = pv[maxL];
    ctx.lineWidth = 1.5;
    for (let ty = 0; ty < COLORS.length; ty++) {
      if (ty === 0 && !travel) continue;
      ctx.beginPath(); ctx.strokeStyle = COLORS[ty];
      for (let k = 0; k < l.types.length; k++) {
        if (l.types[k] !== ty) continue;
        const a = cam.proj(l.segs[4 * k], l.segs[4 * k + 1], l.z), b = cam.proj(l.segs[4 * k + 2], l.segs[4 * k + 3], l.z);
        ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
      }
      ctx.stroke();
    }
  }

  function drawLayer2D() {
    const pv = st.result.preview;
    const B = st.bounds;
    const span = Math.max(B.maxX - B.minX, B.maxY - B.minY) + 20;
    const sc = Math.min(W, H) / span * st.cam.zoom2d;
    const cx = (B.minX + B.maxX) / 2, cy = (B.minY + B.maxY) / 2;
    const X = (x) => W / 2 + (x - cx) * sc + st.cam.panX, Y = (y) => H / 2 - (y - cy) * sc + st.cam.panY;
    const travel = $('showTravel').checked;
    const lw = Math.max(1, st.settings.lineWidth * sc * 0.85);
    const drawL = (L, alpha, widthMul) => {
      const l = pv[L];
      ctx.globalAlpha = alpha;
      ctx.lineCap = 'round';
      for (let ty = 0; ty < COLORS.length; ty++) {
        if (ty === 0 && (!travel || alpha < 1)) continue;
        ctx.beginPath(); ctx.strokeStyle = alpha < 1 ? '#555c68' : COLORS[ty];
        ctx.lineWidth = ty === 0 ? 1 : lw * widthMul;
        for (let k = 0; k < l.types.length; k++) {
          if (l.types[k] !== ty) continue;
          ctx.moveTo(X(l.segs[4 * k]), Y(l.segs[4 * k + 1])); ctx.lineTo(X(l.segs[4 * k + 2]), Y(l.segs[4 * k + 3]));
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    };
    if (st.layer > 0) drawL(st.layer - 1, 0.35, 1);
    drawL(st.layer, 1, 1);
  }

  let raf = 0;
  function draw() {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#0e1014'; ctx.fillRect(0, 0, W, H);
      if (st.view === 'layer' && st.result) { drawLayer2D(); return; }
      const cam = camera();
      drawBed(cam);
      if (st.view === 'stack' && st.result) drawStack(cam);
      else drawModel(cam);
    });
  }

  // pointer gestures: 1 finger rotate (3D) / pan (2D), 2 fingers pinch-zoom + pan
  const ptrs = new Map();
  let last = null;
  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, [e.clientX, e.clientY]); last = gesture(); interacting = true; });
  canvas.addEventListener('pointermove', (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    const g = gesture();
    if (!last || g.n !== last.n) { last = g; return; }
    const dx = g.x - last.x, dy = g.y - last.y;
    if (g.n === 1 && st.view !== 'layer') {
      st.cam.yaw -= dx * 0.008;
      st.cam.pitch = Math.max(0.05, Math.min(1.55, st.cam.pitch - dy * 0.006));
    } else {
      st.cam.panX += dx; st.cam.panY += dy;
    }
    if (g.n === 2 && last.d > 0) {
      const f = g.d / last.d;
      if (st.view === 'layer') st.cam.zoom2d = Math.max(0.2, Math.min(40, st.cam.zoom2d * f));
      else st.cam.dist = Math.max(0.08, Math.min(4, st.cam.dist / f));
    }
    last = g; draw();
  });
  const up = (e) => {
    ptrs.delete(e.pointerId); last = gesture();
    if (!ptrs.size) { clearTimeout(idleTimer); idleTimer = setTimeout(() => { interacting = false; draw(); }, 150); }
  };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const f = Math.exp(-e.deltaY * 0.0015);
    if (st.view === 'layer') st.cam.zoom2d = Math.max(0.2, Math.min(40, st.cam.zoom2d * f));
    else st.cam.dist = Math.max(0.08, Math.min(4, st.cam.dist / f));
    draw();
  }, { passive: false });
  canvas.addEventListener('dblclick', () => { st.cam.panX = st.cam.panY = 0; st.cam.zoom2d = 1; st.cam.dist = 1; draw(); });
  function gesture() {
    const p = [...ptrs.values()];
    if (!p.length) return null;
    const x = p.reduce((a, q) => a + q[0], 0) / p.length, y = p.reduce((a, q) => a + q[1], 0) / p.length;
    const d = p.length >= 2 ? Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) : 0;
    return { n: p.length, x, y, d };
  }

  // ------------------------------------------------------------ boot
  refreshProfiles();
  buildSettingsForm();
  resize();
  setView('model');
})();
