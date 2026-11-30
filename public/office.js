// The office: the whole hub drawn as one building. Floors are stacked, rooms sit side by side and share walls,
// so the base reads as one place. The overview always fills the window (columns stretch to its width); wheel to
// zoom in, and only while zoomed can you drag to look around. Click a room to open its channel.
// Free space on a floor is a corridor. The room layout (floor / column / width) is stored in the hub
// (/api/base-layout) and edited in place. Uses the page's globals (state, esc, chan, proj, api, loadChannel, ...).
window.office = (() => {
  const COLS = 12, FH = 300, FLOOR = 56, GROUND = 34;
  let ROOF = 46; // taller for a 2.5D ("box") art set, whose roof slopes back
  let LEFT = 10, RIGHT = 10; // margins beside the building: wider when an art set draws outer walls there
  let CW = 112; // column width: recomputed so the whole building matches the window's shape
  let minK = 1; // zoom of the overview; you can zoom in from there, never out
  const TYPES = { lobby: ['大廳', '#f0a63c'], work: ['工作室', '#4f8df0'], dorm: ['宿舍', '#9b7be0'], hr: ['人事室', '#3fbf9b'], arc: ['檔案室', '#e46f8b'], sched: ['排程室', '#2fb3c7'] };
  const SPAN = { lobby: 4, work: 4, dorm: 4, hr: 2, arc: 2, sched: 3 };
  const SCHED_CH = '排程'; // the schedules' own channel: its runs and results; the 排程室 opens it
  let SCHED = []; // the hub's schedules (GET /api/schedules, then the 'schedules' event)
  const DEFAULT = () => ({ floors: 3, rooms: { lobby: { f: 2, col: 0, span: 4 }, hr: { f: 2, col: 4, span: 2 }, arc: { f: 2, col: 6, span: 2 }, dorm: { f: 0, col: 0, span: 4 } }, elevators: [{ col: 8 }] });
  let L = null, loaded = false, editing = false, saveTimer = null;
  const view = { x: 0, y: 0, k: 1 };
  const bubbles = new Map(); // member -> { text, until }
  const $root = () => document.getElementById('office');
  let world = null;

  // ---------- art: optional images that replace the CSS placeholders (public/office-art/, see its README.md) ----------
  // Every slot falls back to the CSS drawing when its image is missing, so art can be swapped in one piece at a time.
  // The set comes from ?art=<folder> or localStorage 'hub.officeArt' (office-art/<folder>/art.json), else office-art/art.json.
  let ART = null;
  const ANIMS = ['idle', 'walk', 'work', 'sleep', 'ride', 'coffee', 'read', 'snack', 'chat', 'chatcoffee', 'chatsnack']; // coffee/read/snack: using a lounge piece; chat*: two people meeting
  // template size (world px) of each piece, used when an image gives no size and the code gives none either
  const FU = { desk: [160, 66], monitor: [44, 32], keyboard: [34, 7], plant: [40, 62], table: [66, 40], coffee: [36, 40], lamp: [14, 70], shelf: [92, 176], cabinet: [64, 150], sofa: [170, 54], bed: [170, 34], blanket: [122, 26], bench: [96, 30], window: [124, 84], board: [230, 74], screen: [300, 84], poster: [44, 64], light: [56, 5] };
  // where a sleeper lies on a bed: frame left from the bed's left, frame bottom above the floor (a bed image may set its own)
  const SLEEPER = [4, 30];
  function artDir() {
    let set = new URLSearchParams(location.search).get('art');
    if (set == null) try { set = localStorage.getItem('hub.officeArt'); } catch {}
    return set && /^[\w.-]+$/.test(set) ? `/office-art/${set}/` : '/office-art/';
  }
  const loadImg = (url) => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = url; });
  async function loadArt() {
    const dir = artDir();
    let m;
    try { const r = await fetch(dir + 'art.json', { cache: 'no-cache' }); if (!r.ok) return null; m = await r.json(); }
    catch (e) { console.warn('office art: art.json', e.message); return null; }
    const scale = +m.scale > 0 ? +m.scale : 2; // images are drawn at this many times the size they show at
    const art = { name: m.name || dir, scale, pixelated: !!m.pixelated, chars: {}, rooms: {}, furniture: {}, elevator: {}, building: {},
      trim: typeof m.trim === 'string' && /^#[0-9a-f]{3,8}$/i.test(m.trim) ? m.trim : '', // room frame + door posts colour
      partition: null, shellW: 0,
      ui: typeof m.ui === 'string' && /^[a-z][a-z0-9-]{0,19}$/.test(m.ui) ? m.ui : '' }; // a UI skin (office.css #office[data-skin=…]): signs, tags, board, screen
    // "partition": rooms join seamlessly and share walls with a doorway (lintel + casing) instead of framed boxes
    const hex = (v) => (typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v) ? v : null);
    if (m.partition && typeof m.partition === 'object') {
      const pt = m.partition;
      art.partition = { wall: hex(pt.wall) || '#e4cba5', shade: hex(pt.shade) || hex(pt.wall) || '#d4b68c', trim: hex(pt.trim) || '#a96f45',
        doorway: Math.max(60, Math.min(220, +pt.doorway || 132)) };
    }
    const jobs = [];
    const want = (p, use) => {
      if (typeof p !== 'string' || !p) return;
      const url = new URL(p, location.origin + dir).href;
      jobs.push(loadImg(url).then((img) => (img ? use(url, img) : console.warn('office art: cannot load', dir + p))));
    };
    for (const [k, c] of Object.entries(m.chars || {})) {
      const fw = +c?.frame?.[0], fh = +c?.frame?.[1];
      if (!(fw > 0 && fh > 0)) { console.warn('office art: chars.' + k + ' needs "frame": [w, h]'); continue; }
      const anims = {};
      for (const [n, a] of Object.entries(c.anims || {})) {
        if (!ANIMS.includes(n)) continue;
        const frames = Math.max(1, Math.floor(+a?.frames) || 1);
        anims[n] = { r: Math.max(0, Math.floor(+a?.row) || 0), n: frames, t: frames / Math.max(0.1, +a?.fps || 4) };
      }
      anims.idle ||= Object.values(anims)[0] || { r: 0, n: 1, t: 1 };
      anims.chatcoffee ||= anims.coffee; anims.chatsnack ||= anims.snack; // chatting over a mug or a cookie: else the plain coffee / snack row
      for (const n of ANIMS) anims[n] ||= anims.idle; // a missing action shows the idle one
      const e = { key: k, label: typeof c.label === 'string' ? c.label.slice(0, 30) : '', dw: +c.size?.[0] || fw / scale, dh: +c.size?.[1] || fh / scale, anims };
      want(c.src, (u, img) => { Object.assign(e, { src: u, cols: img.naturalWidth / fw, rows: img.naturalHeight / fh }); art.chars[k] = e; });
      want(c.tint, (u) => { e.tint = u; });
      want(c.hair, (u) => { e.hair = u; });
    }
    for (const [k, r] of Object.entries(m.rooms || {})) {
      const e = (art.rooms[k] = {});
      for (const part of ['wall', 'floor', 'ceil', 'wainscot']) want(r?.[part], (u) => { e[part] = u; });
    }
    const pair = (v) => (Array.isArray(v) && v.length === 2 && v.every((n) => Number.isFinite(+n)) ? [+v[0], +v[1]] : null);
    const nums = (v, n) => (Array.isArray(v) && v.length === n && v.every((x) => Number.isFinite(+x)) ? v.map(Number) : null);
    if (m.box && typeof m.box === 'object' && m.box.items && typeof m.box.items === 'object') { // a 2.5D set: see BOX below
      const b = m.box, num = (v, d, lo, hi) => (Number.isFinite(+v) && v !== null && v !== '' ? Math.max(lo, Math.min(hi, +v)) : d);
      const bx = art.box = { eye: num(b.eye, 205, 60, 280), height: num(b.height, 278, 150, 290), slab: num(b.slab, 22, 0, 60), back: num(b.back, 0.72, 0.4, 0.95),
        door: [num(b.door?.[0], 0.3, 0, 0.9), num(b.door?.[1], 170, 60, 260)], inset: num(b.inset, 30, 0, 80), lane: num(b.lane, 0.16, 0, 0.5),
        colors: {}, paper: {}, items: {} };
      bx.KV = 1 / bx.back - 1;
      for (const [k, v] of Object.entries(b.colors || {})) if (hex(v)) bx.colors[k] = v;
      for (const [k, v] of Object.entries(b.paper || {})) if (hex(v)) bx.paper[k] = v;
      // optional shell surfaces: pictures repeated across the back wall / its wainscot (each stretched to that band's height), ceiling slats every n px
      bx.tex = {}; bx.slats = num(b.slats, 0, 0, 80);
      for (const part of ['wall', 'wains']) want(b.tex?.[part], (u, img) => { bx.tex[part] = { u, w: img.naturalWidth, h: img.naturalHeight }; });
      for (const [k, it] of Object.entries(b.items)) {
        if (!/^[\w-]{1,30}$/.test(k) || !Array.isArray(it?.layers)) continue;
        const e = { kind: k, row: ['mid', 'back', 'wall', 'floor', 'ceil'].includes(it.row) ? it.row : 'back', u: num(it.u, 0.8, 0, 1), d: num(it.d, 0, 0, 1),
          w: num(it.w, 60, 4, 600), seat: nums(it.seat, 3) || pair(it.seat), sleeper: nums(it.sleeper, 3), text: nums(it.text, 4), layers: [],
          use: Array.isArray(it.use) && nums(it.use.slice(0, 2), 2) && /^[a-z]{1,20}$/.test(it.use[2]) ? [...nums(it.use.slice(0, 2), 2), it.use[2]] : null }; // where to stand to use it, and the action
        for (const l of it.layers) {
          const at = pair(l?.at), size = pair(l?.size);
          if (!at || !size) continue;
          const ly = { at, size, u: num(l.u, e.u, 0, 2) };
          e.layers.push(ly);
          want(l.src, (u) => { ly.src = u; }); want(l.on, (u) => { ly.on = u; });
        }
        bx.items[k] = e;
      }
    }
    for (const [k, f] of Object.entries(m.furniture || {})) {
      const src = typeof f === 'string' ? f : f?.src;
      want(src, (u) => {
        art.furniture[k] = { src: u, w: +f?.size?.[0] || null, h: +f?.size?.[1] || null, slice: +f?.slice || 0,
          offset: pair(f?.offset), sleeper: pair(f?.sleeper), color: typeof f?.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(f.color) ? f.color : '' };
      });
    }
    for (const part of ['shaft', 'door', 'floor', 'frame', 'leaf-l', 'leaf-r']) want(m.elevator?.[part], (u) => { art.elevator[part] = u; });
    art.elevator.span = pair(m.elevator?.span) || [112, 200]; // box sets: the frame's size on the back wall (world px) ...
    art.elevator.lamp = Number.isFinite(+m.elevator?.lamp) ? +m.elevator.lamp : 186; // ... and the height of its floor-number lamp
    art.roofH = art.box ? Math.max(40, Math.min(140, +m.building?.roofHeight || 74)) : 46;
    // the doorway inside the frame image, as fractions of the door (where the two leaves slide): [left, top, right, bottom]
    const box = m.elevator?.leaves;
    art.elevator.leaves = Array.isArray(box) && box.length === 4 && box.every((n) => +n >= 0 && +n <= 1) ? box.map(Number) : [0.07, 0.04, 0.93, 1];
    art.elevator.pivot = Array.isArray(m.elevator?.pivot) && m.elevator.pivot.length === 2 ? m.elevator.pivot.map(Number) : null; // floor dial needle
    for (const part of ['sky', 'roof', 'ground', 'shell-l', 'shell-r']) want(m.building?.[part], (u) => { art.building[part] = u; });
    await Promise.all(jobs);
    if (art.building['shell-l'] && art.building['shell-r']) art.shellW = Math.max(6, Math.min(60, +m.building?.shellWidth || 22)); // the outer walls
    console.info(`office art: "${art.name}" — ${Object.keys(art.chars).length} 個小人、${Object.keys(art.furniture).length + Object.keys(art.box?.items || {}).length} 件家具${art.box ? '（2.5D）' : ''}`);
    return art;
  }
  const cu = (u) => `url('${u.replace(/'/g, '%27')}')`;
  const furnArt = (cls) => { // "monitor front on" tries monitor-front-on, then monitor-front, then monitor
    if (!ART) return null;
    const k = cls.trim().split(/\s+/);
    for (let n = k.length; n > 0; n--) { const a = ART.furniture[k.slice(0, n).join('-')]; if (a) return a; }
    return null;
  };
  function roomArt(key, type) { // a room's own images win over its type's, part by part
    if (!ART) return null;
    const a = { ...(ART.rooms[type] || {}), ...(ART.rooms[key] || {}) };
    return Object.keys(a).length ? a : null;
  }
  const roomArtAttr = (a) => (!a ? ['', ''] : [
    `${a.wall ? ' aw' : ''}${a.floor ? ' af' : ''}${a.ceil ? ' ac' : ''}${a.wall && a.wainscot ? ' awn' : ''}`,
    `${a.wall ? `--wall:${cu(a.wall)};` : ''}${a.floor ? `--floor:${cu(a.floor)};` : ''}${a.ceil ? `--ceil:${cu(a.ceil)};` : ''}${a.wainscot ? `--wains:${cu(a.wainscot)};` : ''}`]);
  // The building's outer walls: a room or corridor touching column 0 or the last column gets a full-height wall there.
  const edgeCls = (c0, c1) => `${c0 === 0 ? ' edge-l' : ''}${c1 === COLS ? ' edge-r' : ''}`;
  function charArt(a) { // the look picked for this member, else their own sheet, else their type's (claude, codex, human), else the default
    if (!ART) return null;
    const c = ART.chars, pick = a.npc ? a.npc.look : L?.looks?.[a.name];
    return (pick && c[pick]) || c[a.name] || c[a.base] || (a.kind === 'human' && c.human) || c.default || null;
  }
  function applyArtRoot() {
    const r = $root(), sky = ART?.building.sky;
    r.classList.toggle('bsky', !!sky); r.classList.toggle('bpix', !!ART?.pixelated);
    if (sky) r.style.setProperty('--sky', cu(sky)); else r.style.removeProperty('--sky');
    if (ART?.trim) r.style.setProperty('--trim', ART.trim); else r.style.removeProperty('--trim');
    const pt = ART?.partition;
    r.classList.toggle('bsoft', !!pt);
    if (pt) { r.style.setProperty('--pw', pt.wall); r.style.setProperty('--ps', pt.shade); r.style.setProperty('--pt', pt.trim); r.style.setProperty('--dh', pt.doorway + 'px'); }
    else for (const v of ['--pw', '--ps', '--pt', '--dh']) r.style.removeProperty(v);
    r.classList.toggle('bshell', !!ART?.shellW);
    LEFT = RIGHT = ART?.shellW ? ART.shellW + 6 : 10;
    BOX = ART?.box || null;
    ROOF = ART?.roofH || 46;
    r.classList.toggle('bbox', !!BOX);
    if (ART?.ui) r.dataset.skin = ART.ui; else delete r.dataset.skin;
    if (BOX) r.style.setProperty('--bbody', BOX.colors.body || BOXC.body); else r.style.removeProperty('--bbody');
  }

  // ---------- 2.5D "box" art sets (art.json "box") ----------
  // Every space (room, corridor, elevator bay) is an open-front box drawn by the code, because spaces change width:
  // x along the space (px), u = depth (0 = the open front, 1 = the back wall), z = height above the floor (px).
  // Heights follow one-point perspective from the eye; sideways the back wall sits `inset` px in from each side.
  // Furniture comes as pictures that each look straight on (front + top, their own vanishing point), so a piece
  // looks the same wherever it stands; only its place follows the room. People and furniture are layered by depth.
  let BOX = null, TEXN = 0; // TEXN: unique ids for the shell's texture patterns
  const BOXC = { body: '#c9a57a', ceil: '#ead7b6', wall: '#f6ead3', lift: '#ece0c8', wains: '#e4cba5', rail: '#dbab7b', skirt: '#a96f45',
    floor: '#d59c69', plank: '#c48a5a', sideL: '#efdfc2', sideR: '#e5d1b0', wainL: '#dcc19a', wainR: '#d2b48b', opening: '#d9c29e',
    jamb: '#e2cba6', slab: '#7a5646', slabEdge: '#a8703f', post: '#c99566', cap: '#a96f45', liftFloor: '#b9a58c' };
  const kvB = (u) => 1 / (1 + BOX.KV * u); // depth scale: 1 at the front, `back` at the back wall
  const zOf = (u) => Math.round(1000 - u * 500); // nearer = higher; the front posts sit at 900, signs at 2000
  const footAt = (f, u) => ry({ f }) + FH - BOX.eye * (1 - kvB(u)); // where feet at depth u stand on floor f
  function spaceProj(w, edgeL, edgeR) { // one space's box in its own px (0..w across, front floor edge at y = FH)
    const l = edgeL ? 0 : 6, r = w - (edgeR ? 0 : 6), sx = Math.min(BOX.inset, Math.max(0, r - l) * 0.14);
    const m = r - l > 1 ? 2 * sx / ((r - l) * (1 - BOX.back)) : 0, vx = w / 2, E = BOX.eye;
    const kh = (u) => 1 - (1 - kvB(u)) * m;
    const X = (x, u) => vx + (x - vx) * kh(u), Y = (u, z) => FH - E + (E - z) * kvB(u);
    return { l, r, w, X, Y, kh, pt: (x, u, z) => [X(x, u), Y(u, z)] };
  }
  const f1 = (n) => Math.round(n * 10) / 10;
  function shellSvg(kind, P, doorL, doorR) { // ceiling, back wall, floor, side walls with their doorways
    const c = { ...BOXC, ...BOX.colors }, RH = BOX.height, [DU, DH] = BOX.door, { l, r } = P;
    const poly = (pts, fill) => `<polygon points="${pts.map(([x, u, z]) => P.pt(x, u, z).map(f1).join(',')).join(' ')}" fill="${fill}"/>`;
    const q = (x0, x1, z0, z1, fill) => poly([[x0, 1, z0], [x1, 1, z0], [x1, 1, z1], [x0, 1, z1]], fill);
    let defs = '';
    const tex = (part, z0, z1, base) => { // a back-wall band filled with the set's picture for it (repeated across), else its colour
      const t = BOX.tex[part];
      if (!t) return base;
      const id = `bxt${++TEXN}`, y0 = P.Y(1, z1), h = P.Y(1, z0) - y0, w = t.w * h / t.h;
      defs += `<pattern id="${id}" patternUnits="userSpaceOnUse" x="${f1(P.X(l, 1))}" y="${f1(y0)}" width="${f1(w)}" height="${f1(h)}"><image href="${esc(t.u)}" width="${f1(w)}" height="${f1(h)}" preserveAspectRatio="none"/></pattern>`;
      return `url(#${id})`;
    };
    let s = poly([[l, 0, RH], [r, 0, RH], [r, 1, RH], [l, 1, RH]], c.ceil);
    if (BOX.slats) for (let x = l + BOX.slats / 2; x < r; x += BOX.slats) { const [a, b] = [P.pt(x, 0, RH), P.pt(x, 1, RH)]; s += `<line x1="${f1(a[0])}" y1="${f1(a[1])}" x2="${f1(b[0])}" y2="${f1(b[1])}" stroke="${c.slat || c.rail}" stroke-width="3"/>`; }
    s += q(l, r, 0, RH, tex('wall', 0, RH, kind === 'elevator' ? c.lift : c.wall));
    const paper = BOX.tex.wall ? null : BOX.paper[kind];
    if (paper) for (let x = l + 10; x < r - 4; x += 24) s += q(x, Math.min(x + 9, r), 60, RH, paper);
    s += q(l, r, 0, 54, tex('wains', 0, 54, c.wains)) + q(l, r, 50, 56, c.rail) + q(l, r, 0, 8, c.skirt);
    s += poly([[l, 0, 0], [r, 0, 0], [r, 1, 0], [l, 1, 0]], c.floor);
    for (let x = l + 18; x < r; x += 30) { const [a, b] = [P.pt(x, 0, 0), P.pt(x, 1, 0)]; s += `<line x1="${f1(a[0])}" y1="${f1(a[1])}" x2="${f1(b[0])}" y2="${f1(b[1])}" stroke="${c.plank}" stroke-width="1.6"/>`; }
    if (kind === 'elevator') { const hw = Math.min(42, (r - l) / 2 - 4); s += poly([[P.w / 2 - hw, 0.86, 0.5], [P.w / 2 + hw, 0.86, 0.5], [P.w / 2 + hw, 1, 0.5], [P.w / 2 - hw, 1, 0.5]], c.liftFloor); }
    for (const [x, door, col, wc, x0] of [[l, doorL, c.sideL, c.wainL, 0], [r, doorR, c.sideR, c.wainR, P.w]]) {
      const u0 = door ? DU : 0;
      s += poly([[x, u0, 0], [x, 1, 0], [x, 1, RH], [x, u0, RH]], col) + poly([[x, u0, 0], [x, 1, 0], [x, 1, 54], [x, u0, 54]], wc)
        + poly([[x, u0, 0], [x, 1, 0], [x, 1, 8], [x, u0, 8]], c.skirt);
      if (!door) continue;
      s += poly([[x, 0, DH], [x, DU, DH], [x, DU, RH], [x, 0, RH]], col) + poly([[x, 0, 0], [x, DU, 0], [x, DU, DH], [x, 0, DH]], c.opening);
      // this side's half of the doorway: its floor, and the wall's thickness at the back of the opening
      s += poly([[x0, 0, 0], [x, 0, 0], [x, DU, 0], [x0, DU, 0]], c.floor) + poly([[x0, DU, 0], [x, DU, 0], [x, DU, DH], [x0, DU, DH]], c.jamb);
    }
    return `<svg class="bxs" width="${f1(P.w)}" height="${FH}" viewBox="0 0 ${f1(P.w)} ${FH}">${defs ? `<defs>${defs}</defs>` : ''}${s}</svg>`;
  }
  function frontSvg(P, doorL, doorR) { // the cut floor slab on top and the posts over the doorways: in front of everything
    const c = { ...BOXC, ...BOX.colors }, S = BOX.slab, DH = BOX.door[1], w = P.w, ph = FH - DH - S;
    let s = `<rect x="0" y="0" width="${f1(w)}" height="${S}" fill="${c.slab}"/><rect x="0" y="0" width="${f1(w)}" height="5" fill="${c.slabEdge}"/>`;
    if (doorL) s += `<rect x="0" y="${S}" width="6" height="${ph}" fill="${c.post}"/><rect x="0" y="${FH - DH - 6}" width="9" height="6" fill="${c.cap}"/>`;
    if (doorR) s += `<rect x="${f1(w - 6)}" y="${S}" width="6" height="${ph}" fill="${c.post}"/><rect x="${f1(w - 9)}" y="${FH - DH - 6}" width="9" height="6" fill="${c.cap}"/>`;
    return `<svg class="bxs bxf" width="${f1(w)}" height="${FH}" viewBox="0 0 ${f1(w)} ${FH}">${s}</svg>`;
  }
  // a piece's front depth in a row: its own depth in its own row; moved forward (mid) or back against the wall
  const rowU = (d, row) => (row === d.row || !['mid', 'back'].includes(row) || !['mid', 'back'].includes(d.row) ? d.u : row === 'mid' ? 0.45 : Math.max(0.3, 0.98 - d.d));
  function placed(it, P) { // where a piece {k, x, row} ends up: anchor X, its depth, and the scale against its picture
    const d = BOX.items[it.k], u = rowU(d, it.row), s = kvB(u) / kvB(d.u);
    return { d, u, s, X: P.X(it.x, u) };
  }
  function pieceHtml(it, P, i, opt = {}) {
    const pl = placed(it, P), { d, u, s, X } = pl, E = BOX.eye, top = (dy) => FH - E + (dy + E) * s;
    let h = '';
    d.layers.forEach((l, j) => {
      const src = opt.on && l.on ? l.on : l.src;
      if (!src) return;
      const last = j === d.layers.length - 1;
      h += `<div class="bxi${opt.edit ? ' ed' : ''}" data-item="${i}" style="left:${f1(X + l.at[0] * s)}px;top:${f1(top(l.at[1]))}px;width:${f1(l.size[0] * s)}px;height:${f1(l.size[1] * s)}px;z-index:${zOf(l.u + u - d.u)};--img:${cu(src)}">${opt.edit && last ? '<button data-delitem title="移除這件家具">×</button>' : ''}</div>`;
    });
    if (d.text && opt.text != null) { // live text (task board, lobby screen) drawn at the piece's size, then scaled with it
      const [tx, ty, tw, th] = d.text, k = kvB(d.u) * s;
      h += `<div class="bxt ${esc(it.k)}" style="left:${f1(X + tx * s)}px;top:${f1(top(ty))}px;width:${f1(tw * s / k)}px;height:${f1(th * s / k)}px;transform:scale(${k.toFixed(4)});z-index:${zOf(d.layers.at(-1)?.u ?? d.u) + 1}">${opt.text}</div>`;
    }
    return h;
  }
  const PIECE_NAMES = { desk: '電腦桌', hrdesk: '辦公桌', sofa: '沙發', coffee: '咖啡機', magrack: '報架', bookcase: '矮書櫃', snack: '零食櫃', plant: '盆栽', bed: '床', lamp: '立燈', cabinet: '文件櫃', shelf: '書櫃',
    bench: '長椅', rug: '地毯', board: '任務白板', screen: '大螢幕', window: '窗戶', 'window-night': '夜景窗', 'poster-dorm': '海報', 'poster-hr': '掛畫',
    schedboard: '排程看板', clock: '時鐘', calendar: '月曆', tallclock: '落地鐘', alarm: '鬧鐘', hourglass: '沙漏' };
  const pieceOk = (k, type) => BOX.items[k] && BOX.items[k].row !== 'ceil' && (k !== 'board' || type === 'work') && (k !== 'screen' || type === 'lobby') && (k !== 'schedboard' || type === 'sched');
  function defaultPieces(type, w) { // what a space gets until you arrange it yourself (x = centre, px from its left)
    const a = [], put = (k, x) => { if (BOX.items[k]) a.push({ k, x, row: BOX.items[k].row }); };
    if (type === 'work') {
      const shelf = w >= 560;
      if (w >= 460) put('board', 145);
      put('window', w - (shelf ? 228 : 88));
      if (shelf) put('shelf', w - 72);
      deskSlots({ type: 'work' }, w).forEach((x) => put('desk', x + 80));
      if (w >= 330) put('plant', w - (shelf ? 140 : 40));
    } else if (type === 'lobby') {
      put('rug', 130); put('screen', Math.max(320, w / 2)); put('sofa', 125);
      if (w >= 480) put('desk', 302);
      put('coffee', w - 53);
      if (w >= 560) { put('snack', w - 128); if (w >= 720) put('magrack', w - 205); } // the lounge, as far as it fits
      else put('plant', w - 120);
    } else if (type === 'dorm') {
      put('window-night', w / 2); put('poster-dorm', w - 52);
      bedSlots(w).forEach((x) => put('bed', x + 85));
      put('lamp', w - 40);
    } else if (type === 'hr') {
      put('poster-hr', 60); put('hrdesk', 82); put('cabinet', w - 52);
    } else if (type === 'arc') {
      const n = Math.max(1, Math.floor((w - 30) / 104));
      for (let i = 0; i < n; i++) put('shelf', 68 + i * 104);
    } else if (type === 'sched') { // the "next runs" board over the desks, a clock and a calendar beside it, the big clocks at the right end
      put('schedboard', Math.min(140, w / 2)); put('clock', Math.min(w - 110, 290));
      if (w >= 520) put('calendar', 350);
      deskSlots({ type: 'sched' }, w).forEach((x) => put('desk', x + 80));
      put('tallclock', w - 40);
      if (w >= 420) put('alarm', w - 98);
    } else if (type === 'corridor') {
      for (let x = 70; x < w - 60; x += 260) if (Math.round(x / 260) % 2) put('bench', x + 48); else put('plant', x + 20);
    }
    return a;
  }
  // A room's pieces: the ones you placed (x stored as a fraction of the width, so they follow resizing), else the default.
  function piecesOf(r, p, w) {
    if (!Array.isArray(p.items)) return defaultPieces(r.type, w);
    return p.items.map((it) => {
      const d = BOX.items[it.k];
      if (!d) return null;
      const hw = d.w / 2 + 2;
      if (w < hw * 2) return null; // too wide for this room right now: put away until it fits again
      return { k: it.k, x: Math.max(hw, Math.min(w - hw, it.x * w)), row: it.row || d.row };
    }).map((x, i) => x && { ...x, i }).filter(Boolean);
  }
  function ownPieces(r) { // turn the default arrangement into your own list the first time you change something
    const p = L.rooms[r.id];
    if (!Array.isArray(p.items)) { const w = p.span * CW; p.items = defaultPieces(r.type, w).map((it) => ({ k: it.k, x: +(it.x / w).toFixed(4), row: it.row })); }
    return p.items;
  }
  function boxSpace(kind, w, edgeL, edgeR, pieces, opt = {}) { // shell + pieces + ceiling lights + front, in a space's own px
    const P = spaceProj(w, edgeL, edgeR);
    let h = shellSvg(kind, P, !edgeL, !edgeR);
    let desk = 0;
    pieces.forEach((it, n) => {
      if (!BOX.items[it.k]) return;
      const on = it.k === 'desk' && desk++ < (opt.busy || 0);
      h += pieceHtml(it, P, it.i ?? n, { on, edit: opt.edit, text: opt.text?.[it.k] });
    });
    if (kind !== 'elevator' && BOX.items.pendant) {
      const n = Math.max(1, Math.floor(w / (kind === 'corridor' ? 240 : 220)));
      for (let i = 0; i < n; i++) h += pieceHtml({ k: 'pendant', x: (i + 0.5) * w / n, row: 'ceil' }, P, -1);
    }
    return { html: h + frontSvg(P, !edgeL, !edgeR), P };
  }
  function boxSeats(r, p, w) { // desks give working people a place, beds give sleepers one (positions in world px)
    const P = spaceProj(w, p.col === 0, p.col + p.span === COLS), x0 = rx(p), E = BOX.eye, y0 = ry(p);
    const desks = [], beds = [];
    for (const it of piecesOf(r, p, w)) {
      const { d, s, X } = placed(it, P);
      if (d.seat) { const k = kvB(d.seat[1]) * s; desks.push({ x: x0 + X + d.seat[0] * k, foot: y0 + FH - E + (E - (d.seat[2] || 0)) * k, k, z: zOf(d.seat[1] + rowU(d, it.row) - d.u) }); }
      if (d.sleeper) { const [dx, su, sz] = d.sleeper, k = kvB(su) * s; beds.push({ left: x0 + X + dx * k, foot: y0 + FH - E + (E - sz) * k, k, z: zOf(su + rowU(d, it.row) - d.u) }); }
    }
    return { desks, beds };
  }
  const hm = (t) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  function whenText(t) { // a next run: "09:00" today, "明天 09:00", else "11/27 09:00"
    const d = new Date(t), day = (x) => new Date(x).setHours(0, 0, 0, 0), dd = Math.round((day(t) - day(Date.now())) / 864e5);
    return dd <= 0 ? hm(t) : dd === 1 ? `明天 ${hm(t)}` : `${d.getMonth() + 1}/${d.getDate()} ${hm(t)}`;
  }
  const nextRuns = () => SCHED.filter((s) => s.enabled && s.next_run).sort((a, b) => a.next_run - b.next_run);
  function clockHands() { // a wall clock's hands at the real time (the clock pictures have none)
    const d = new Date(), m = d.getMinutes(), h = (d.getHours() % 12) + m / 60;
    return `<i class="ch-h" style="--a:${(h * 30).toFixed(1)}deg"></i><i class="ch-m" style="--a:${m * 6}deg"></i><i class="ch-c"></i>`;
  }
  function liveText(r, inRoom) { // the words on a work room's task board, the lobby screen, the schedule board, and every clock's hands
    return { clock: clockHands(), ...roomText(r, inRoom) };
  }
  function roomText(r, inRoom) {
    if (r.type === 'sched') {
      const list = nextRuns();
      const who = (s) => (s.worker ? `@${esc(s.worker)}` : s.notify ? `提醒 @${esc(s.notify)}` : '');
      return { schedboard: `<div class="sb-h"><span>下次執行</span><em>${list.length ? `${list.length} 個排程` : ''}</em></div>`
        + (list.length ? `<ol class="sb-l">${list.slice(0, 4).map((s) => `<li><time>${whenText(s.next_run)}</time><b>${esc(s.name)}</b><i>${who(s)}</i></li>`).join('')}</ol>`
          : '<div class="none">還沒有排程</div>') };
    }
    if (r.type === 'work') {
      const tasks = state.tasks.filter((t) => t.project === r.project && t.status !== 'done');
      const n = (s) => tasks.filter((t) => t.status === s).length;
      const cell = (s, label, cls = '') => `<div${cls ? ` class="${cls}"` : ''}><b>${n(s)}</b><span>${label}</span></div>`; // number over its label
      return { board: tasks.length ? `<div class="bd-g">${cell('open', '待處理')}${cell('in_progress', '進行中')}${cell('review', '待審')}${cell('blocked', '卡住', 'blk')}</div>`
        : '<div class="none"><b>✓</b>沒有未完成的任務</div>' };
    }
    if (r.type === 'lobby') {
      const all = people(), line = all.find((a) => a.working);
      const stat = (v, label) => `<div><b>${v}</b><span>${label}</span></div>`;
      return { screen: `<div class="sc-s">${stat(all.filter((a) => a.online).length, '在線')}${stat(all.filter((a) => a.working).length, '工作中')}${stat(all.filter((a) => !a.working && a.continues?.length).length, '等額度')}</div>`
        + `<div class="sc-l">${line ? `▸ ${esc(line.name)} 正在處理 #${esc(line.working.channel)}` : '▸ 大家都在休息'}</div>` };
    }
    return {};
  }

  // ---------- rooms come from the hub: fixed facilities + a work room for each project that asked for one ----------
  const hasRoom = (p) => !!p && !!p.office && !p.archived;
  function rooms() {
    const list = [
      { id: 'lobby', type: 'lobby', name: '大廳', ch: 'general' },
      { id: 'hr', type: 'hr', name: '人事室' },
      { id: 'arc', type: 'arc', name: '檔案室' },
      { id: 'dorm', type: 'dorm', name: '宿舍' },
      { id: 'sched', type: 'sched', name: '排程室', ch: SCHED_CH },
    ];
    for (const p of state.projects.filter(hasRoom)) list.push({ id: 'p:' + p.name, type: 'work', name: p.title || p.name, ch: p.name, project: p.name });
    return list;
  }
  const elevators = () => (L?.elevators || []);
  function fits(id, f, col, span, ids) {
    if (col < 0 || col + span > COLS || f < 0 || f >= L.floors) return false;
    if (elevators().some((e) => e.col >= col && e.col < col + span)) return false; // an elevator shaft runs through every floor
    return ids.every((o) => { const p = L.rooms[o]; return o === id || !p || p.f !== f || col + span <= p.col || p.col + p.span <= col; });
  }
  // An elevator takes one column on every floor: no room may cover it, and no other elevator.
  const elevFits = (i, col, ids) => col >= 0 && col < COLS && !elevators().some((e, j) => j !== i && e.col === col)
    && ids.every((o) => { const p = L.rooms[o]; return !p || col < p.col || col >= p.col + p.span; });
  function ensure() { // give every room a spot; new projects take the first free space (a new floor if needed)
    if (!L?.floors) L = DEFAULT();
    if (!L.npcs && !npcSeeded) { npcSeeded = true; L.npcs = NPC_DEFAULT(); save(); } // the two wanderers, once (rename them by clicking them)
    const list = rooms();
    let changed = false;
    // a room keeps its spot while it's still free (a project whose room was put away may find it taken when it comes back)
    const placed = [];
    for (const r of list) { const p = L.rooms[r.id]; if (p && fits(r.id, p.f, p.col, p.span, placed)) placed.push(r.id); }
    for (const r of list) {
      if (placed.includes(r.id)) continue;
      const span = L.rooms[r.id]?.span || SPAN[r.type];
      let spot = null;
      for (let f = L.floors - 1; f >= 0 && !spot; f--) for (let col = 0; col + span <= COLS && !spot; col++) if (fits(r.id, f, col, span, placed)) spot = { f, col, span };
      if (!spot) { L.floors++; for (let col = 0; col + span <= COLS && !spot; col++) if (fits(r.id, L.floors - 1, col, span, placed)) spot = { f: L.floors - 1, col, span }; }
      if (!spot) spot = { f: L.floors - 1, col: 0, span };
      L.rooms[r.id] = { ...L.rooms[r.id], ...spot }; placed.push(r.id); changed = true; // furniture you placed stays
    }
    if (changed) save();
    return list;
  }
  function save() { clearTimeout(saveTimer); saveTimer = setTimeout(() => api('POST', '/api/base-layout', L).catch(() => {}), 250); }

  // ---------- geometry ----------
  const W = () => LEFT + COLS * CW + RIGHT;
  const H = () => ROOF + L.floors * FH + GROUND;
  const rx = (p) => LEFT + p.col * CW;
  const pxBox = (x, w) => { const l = Math.round(x); return [l, Math.round(x + w) - l + (ART?.partition || ART?.box ? 1 : 0)]; }; // [left, width] in whole px
  const ry = (p) => ROOF + (L.floors - 1 - p.f) * FH;
  function deskSlots(r, w) { // left edge of each desk (160 wide)
    if (r.type === 'lobby') return w >= 480 ? [w - 300] : [];
    if (r.type === 'sched') return Array.from({ length: Math.max(1, Math.min(3, Math.floor((w - 130) / 200))) }, (_, i) => 30 + i * 200); // the clocks keep the right end
    if (r.type !== 'work') return [];
    const avail = w - (w >= 560 ? 130 : 20);
    const n = Math.max(1, Math.min(4, Math.floor((avail - 30) / 200)));
    return Array.from({ length: n }, (_, i) => 30 + i * 200);
  }
  const bedSlots = (w) => Array.from({ length: Math.max(1, Math.floor((w - 40) / 220)) }, (_, i) => 30 + i * 220);
  const sleeperAt = () => furnArt('bed')?.sleeper || SLEEPER;

  // ---------- who is where ----------
  const people = () => state.agents.filter((a) => a.name !== 'system' && !isSlot(a));
  // Wanderers (L.npcs): office extras with no hub member behind them, named by you. They roam, nap on a free bed and
  // pretend to work at a free desk; real members always come first, so a wanderer only takes a seat nobody needs.
  // Each window plays them on its own; only their names and looks are shared.
  const NPC_DEFAULT = () => [{ id: 'n1', name: '小閒', look: '' }, { id: 'n2', name: '小逛', look: '' }];
  const npcSim = new Map(); // id -> { mode: 'idle' | 'work' | 'sleep', room, until }
  let npcSeeded = false;
  function npcs() {
    return (L?.npcs || []).map((n) => {
      let s = npcSim.get(n.id);
      if (!s) npcSim.set(n.id, (s = { mode: 'idle', room: 'lobby', until: Date.now() + 15000 + Math.random() * 30000 }));
      return { name: 'npc:' + n.id, npc: n, sim: s, online: true, base: '' }; // member names never hold ':'
    });
  }
  const everyone = () => [...people(), ...npcs()];
  function seatsIn(r) { // how many desks and beds a room has
    const p = L.rooms[r.id];
    if (!p) return { desks: 0, beds: 0 };
    const w = p.span * CW;
    if (BOX) { const s = boxSeats(r, p, w); return { desks: s.desks.length, beds: s.beds.length }; }
    return { desks: deskSlots(r, w).length, beds: r.type === 'dorm' ? bedSlots(w).length : 0 };
  }
  const NPC_LINES = { work: ['來工作了', '看起來很忙', '打打字…', '嗯嗯，有在做'], sleep: ['好睏…', '休息一下', '先瞇一下'], idle: ['散步', '逛逛', '去走走'] };
  function npcTick() { // pick each wanderer's next thing when the current one is over
    if (!loaded || !L?.npcs?.length || editing) return;
    const now = Date.now(), list = rooms();
    const used = (rid, mode) => everyone().filter((a) => kindOf(a) === mode && whereIs(a) === rid).length;
    let changed = false;
    for (const a of npcs()) {
      const s = a.sim;
      if (s.mode !== 'idle' && !L.rooms[whereIs(a)]) { s.mode = 'idle'; s.until = now + 15000; changed = true; } // its room is gone
      if (now < s.until) continue;
      let next = 'idle', room = 'lobby';
      const r = Math.random();
      if (s.mode === 'idle' && r < 0.45) { // a desk nobody uses
        const free = list.filter((x) => L.rooms[x.id] && seatsIn(x).desks > used(x.id, 'work'));
        if (free.length) { next = 'work'; room = free[Math.floor(Math.random() * free.length)].id; }
      } else if (s.mode === 'idle' && r < 0.7) { // a bed nobody uses
        const d = list.find((x) => x.type === 'dorm');
        if (d && seatsIn(d).beds > used('dorm', 'sleep')) next = 'sleep';
      }
      s.mode = next; s.room = room; changed = true;
      s.until = now + 1000 * (next === 'work' ? 40 + Math.random() * 80 : next === 'sleep' ? 30 + Math.random() * 60 : 25 + Math.random() * 50);
      if (next !== 'idle' || Math.random() < 0.3) {
        const lines = NPC_LINES[next];
        bubbles.set(a.name, { text: lines[Math.floor(Math.random() * lines.length)], until: now + 5000 }); setTimeout(renderSoon, 5100);
      }
    }
    if (changed) renderSoon();
  }
  setInterval(npcTick, 4000);
  function kindOf(a) {
    if (a.npc) return a.sim.mode;
    if (a.working) return 'work';
    if (a.continues?.length) return 'sleep';
    if (a.kind === 'human' && calls.has(a.name)) return 'wait'; // @-ed: stands by in the HR room until they answer
    return a.online || a.worker ? 'idle' : 'off'; // a dispatch worker with nothing to do wanders the office too
  }
  // Humans someone @-ed and who have not written since: name -> { channel, at } (kept in this window's storage)
  const calls = new Map((() => { try { return JSON.parse(localStorage.getItem('hub.officeCalls') || '[]'); } catch { return []; } })());
  const saveCalls = () => { try { localStorage.setItem('hub.officeCalls', JSON.stringify([...calls])); } catch {} };
  function noteCall(m) { // a message: its author has answered; a human it names is wanted
    let changed = calls.delete(m.author);
    for (const a of state.agents) {
      if (a.kind !== 'human' || a.name === m.author) continue;
      if ((m.mentions || []).some((t) => t === a.name || t === a.base || (a.roles || []).includes(t))) { calls.set(a.name, { channel: m.channel, at: Date.now() }); changed = true; }
    }
    if (changed) saveCalls();
  }
  const roomOfChannel = (ch) => { if (ch === SCHED_CH) return 'sched'; const c = chan(ch); return c?.project && hasRoom(proj(c.project)) ? 'p:' + c.project : 'lobby'; };
  function whereIs(a) {
    const k = kindOf(a);
    return k === 'work' ? (a.npc ? a.sim.room : roomOfChannel(a.working.channel)) : k === 'wait' ? 'hr' : k === 'sleep' ? 'dorm' : k === 'idle' ? 'lobby' : null;
  }
  const channelsOf = (r) => (r.type === 'work' ? state.channels.filter((c) => c.project === r.project && !c.archived)
    : r.type === 'lobby' ? state.channels.filter((c) => !c.archived && !(c.project && hasRoom(proj(c.project))) && c.name !== SCHED_CH)
    : r.type === 'sched' ? state.channels.filter((c) => c.name === SCHED_CH) : []).map((c) => c.name);

  // ---------- drawing ----------
  // One piece of furniture, its bottom-left corner at (x, b) in the room. With an image: the image's own size wins
  // (else the template size); a 9-slice image ("slice") stretches to the template size instead.
  // An image may also move itself ("offset": [dx, dy], dy up) and colour the text drawn on it ("color").
  function fx(cls, x, b, w, h, inner = '') {
    const a = furnArt(cls), def = FU[cls.split(' ')[0]] || [];
    let extra = '', look = '';
    if (a) {
      if (!a.slice) { w = a.w || w; h = a.h || h; }
      w ??= def[0]; h ??= def[1];
      if (a.offset) { x += a.offset[0]; b += a.offset[1]; }
      const bw = a.slice / ART.scale;
      look = a.slice ? `border-image:${cu(a.src)} ${a.slice} fill / ${bw}px;padding:${bw / 2}px ${bw}px;` : `--img:${cu(a.src)};`;
      if (a.color) look += `color:${a.color};`;
      extra = a.slice ? ' ba9' : ' ba';
    }
    return `<div class="fu ${cls}${extra}" style="left:${Math.round(x)}px;bottom:${b}px;${look}${w != null ? `width:${Math.round(w)}px;` : ''}${h != null ? `height:${h}px;` : ''}">${inner}</div>`;
  }
  // A computer desk seen from the room: the worker stands on the far side at DESK_WORKER, facing right,
  // hands on a keyboard lying behind them, the screen on the right of the desk turned toward them.
  const DESK_WORKER = 58;
  const deskHtml = (x, on) => fx('desk', x, FLOOR - 4, 160) + fx('keyboard', x + 62, FLOOR + 61)
    + fx(`monitor ${on ? 'on' : ''}`, x + 98, FLOOR + 61);
  function lightsHtml(w, step) { // ceiling lights, evenly spread
    const n = Math.max(1, Math.floor(w / step)), a = furnArt('light');
    const [lw, lh] = a ? [a.w || FU.light[0], a.h || FU.light[1]] : FU.light;
    return Array.from({ length: n }, (_, i) => `<i ${a ? `class="ba" ` : ''}style="left:${Math.round((i + 0.5) * w / n - lw / 2)}px;${a ? `--img:${cu(a.src)};width:${lw}px;height:${lh}px` : ''}"></i>`).join('');
  }
  function furniture(r, w, inRoom) {
    let h = '';
    const desks = deskSlots(r, w);
    const busy = new Set(inRoom.filter((a) => kindOf(a) === 'work').map((_, i) => i));
    if (r.type === 'work') {
      const shelf = w >= 560;
      const tasks = state.tasks.filter((t) => t.project === r.project && t.status !== 'done');
      const n = (s) => tasks.filter((t) => t.status === s).length;
      if (w >= 380) h += fx('board', 30, FLOOR + 100, Math.min(230, w - 230), 74, tasks.length ? `<div>待處理<b>${n('open')}</b></div><div>進行中<b>${n('in_progress')}</b></div><div>待審<b>${n('review')}</b></div><div class="blk">卡住<b>${n('blocked')}</b></div>` : '<div class="none">白板：沒有未完成的任務</div>');
      h += fx('window work', w - (shelf ? 290 : 150), FLOOR + 96, 124, 84);
      if (shelf) h += fx('shelf', w - 118, FLOOR, 92, 176);
      desks.forEach((x, i) => { h += deskHtml(x, busy.has(i)); });
      if (w >= 330) h += fx('plant', w - (shelf ? 160 : 60), FLOOR);
    } else if (r.type === 'lobby') {
      const all = people();
      const line = all.find((a) => a.working);
      h += fx('screen', Math.max(170, w / 2 - 150), FLOOR + 100, Math.min(300, w - 200), 84,
        `在線 ${all.filter((a) => a.online).length} · 工作中 ${all.filter((a) => a.working).length} · 等額度 ${all.filter((a) => !a.working && a.continues?.length).length}<br>${line ? `&gt; ${esc(line.name)} 正在處理 #${esc(line.working.channel)}` : '&gt; 大家都在休息'}`);
      h += fx('sofa', 40, FLOOR, 170, 54);
      h += fx('table', w - 86, FLOOR) + fx('coffee', w - 71, FLOOR + 38) + fx('plant', w - 140, FLOOR); // a small coffee maker on a side table
      desks.forEach((x, i) => { h += deskHtml(x, busy.has(i)); });
    } else if (r.type === 'dorm') {
      h += fx('window dorm', w / 2 - 70, FLOOR + 110, 140, 80) + fx('poster dorm', w - 70, FLOOR + 110, 44, 64);
      bedSlots(w).forEach((x) => { h += fx('bed', x, FLOOR, 170) + fx('blanket', x + 52, FLOOR + 22, 122); });
      h += fx('lamp', w - 40, FLOOR);
    } else if (r.type === 'hr') {
      h += fx('cabinet', w - 84, FLOOR, 64, 150) + fx('desk', 22, FLOOR - 4, Math.min(140, w - 120)) + fx('monitor front on', 34, FLOOR + 62); // nobody sits here: screen faces the room
      h += fx('poster hr', 40, FLOOR + 120, 40, 56);
    } else if (r.type === 'arc') {
      const n = Math.max(1, Math.floor((w - 30) / 104));
      for (let i = 0; i < n; i++) h += fx('shelf', 22 + i * 104, FLOOR, 92, 176);
    } else if (r.type === 'sched') { // a plain board with the next runs, and desks for the workers running them
      const next = nextRuns().slice(0, 2);
      if (w >= 300) h += fx('board sched', 30, FLOOR + 100, Math.min(260, w - 70), 74, next.length ? next.map((s) => `<div>${whenText(s.next_run)}<b>${esc(s.name)}</b></div>`).join('') : '<div class="none">還沒有排程</div>');
      desks.forEach((x, i) => { h += deskHtml(x, busy.has(i)); });
    }
    return h;
  }
  function statusOf(r, inRoom) {
    const k = (s) => inRoom.filter((a) => !a.npc && kindOf(a) === s).length; // wanderers only pretend: not counted
    if (r.type === 'work') return k('work') ? `⌨ ${k('work')} 位工作中` : '空閒';
    if (r.type === 'lobby') return `${inRoom.filter((a) => !a.npc).length} 位在這`;
    if (r.type === 'dorm') return k('sleep') ? `😴 ${k('sleep')} 位休息中` : '沒有人在睡';
    if (r.type === 'sched') {
      const on = SCHED.filter((s) => s.enabled).length, next = nextRuns()[0];
      return `${k('work') ? `⌨ ${k('work')} 位執行中 · ` : ''}${on ? `${on} 個排程${next ? ` · 下次 ${hm(next.next_run)}` : ''}` : '沒有排程'}`;
    }
    if (r.type === 'hr') return `派工員 ${state.agents.filter((a) => a.worker).length} 位${k('wait') ? ` · 📣 ${k('wait')} 位待命` : ''}`;
    return `交接筆記 · ${state.projects.length} 個專案`;
  }
  function roomHtml(r, inRoom) {
    const p = L.rooms[r.id], w = p.span * CW, [tname, colr] = TYPES[r.type];
    const ur = channelsOf(r).reduce((n, c) => n + (state.unread[c] || 0), 0);
    const cur = r.ch && r.ch === state.channel && document.body.classList.contains('chat-open');
    const [acls, astyle] = BOX ? ['', ''] : roomArtAttr(roomArt(r.id, r.type)), [bl, bw] = pxBox(rx(p), w);
    const inside = BOX ? boxSpace(r.type, w, p.col === 0, p.col + p.span === COLS, piecesOf(r, p, w),
      { busy: inRoom.filter((a) => kindOf(a) === 'work').length, edit: editing, text: liveText(r, inRoom) }).html
      : `<div class="wall"></div><div class="ceil">${lightsHtml(w, 220)}</div><div class="flr"></div><div class="door l"></div><div class="door r"></div>
      ${furniture(r, w, inRoom)}`;
    const pal = BOX && editing && palFor === r.id ? `<div class="bpal">${Object.keys(BOX.items).filter((k) => pieceOk(k, r.type)).map((k) => `<button data-addkind="${esc(k)}">${esc(PIECE_NAMES[k] || k)}</button>`).join('')}</div>` : '';
    return `<div class="broom${acls}${edgeCls(p.col, p.col + p.span)} ${cur ? 'sel' : ''}" data-rid="${esc(r.id)}" style="left:${bl}px;top:${ry(p)}px;width:${bw}px;height:${FH}px;--rt:${colr};--bx:${-bl}px;${astyle}">
      ${inside}
      <div class="bsign"><b>${esc(r.name)}</b><small>${tname}${r.ch ? ` · #${esc(r.ch)}` : ''} · ${esc(statusOf(r, inRoom))}</small>${ur ? `<span class="ur">${ur > 99 ? '99+' : ur}</span>` : ''}
        <span class="sz"><button data-sz="-1" title="變窄">－</button>${p.span} 格<button data-sz="1" title="變寬">＋</button>${BOX ? `<button class="wide" data-additem title="在這個房間放一件家具">＋家具</button><button class="wide" data-resetitems title="家具恢復成預設的擺法">預設擺法</button>` : ''}</span>${pal}</div></div>`;
  }
  let palFor = null; // the room whose "add furniture" list is open
  function lotsHtml(f, used) { // every run of free columns is a corridor (a free spot in edit mode)
    let h = '';
    for (let c = 0; c < COLS;) {
      if (used[c]) { c++; continue; }
      let e = c; while (e < COLS && !used[e]) e++;
      const w = (e - c) * CW;
      let deco = '';
      for (let x = 70; x < w - 60; x += 260) deco += (Math.round(x / 260) % 2 ? fx('bench', x, FLOOR, 96, 30) : fx('plant', x, FLOOR));
      const [acls, astyle] = BOX ? ['', ''] : roomArtAttr(roomArt('corridor')), [bl, bw] = pxBox(LEFT + c * CW, w);
      const inside = BOX ? boxSpace('corridor', w, c === 0, e === COLS, defaultPieces('corridor', w)).html
        : `<div class="wall"></div><div class="ceil">${lightsHtml(w, 240)}</div><div class="flr"></div>${c === 0 || ART?.partition ? '<div class="door l"></div>' : ''}${e === COLS || ART?.partition ? '<div class="door r"></div>' : ''}${deco}`;
      h += `<div class="broom blot${acls}${edgeCls(c, e)}" data-lot="1" style="left:${bl}px;top:${ry({ f })}px;width:${bw}px;height:${FH}px;--bx:${-bl}px;${astyle}">
        ${inside}<div class="lot">空位 · 可以把房間拖到這裡</div></div>`;
      c = e;
    }
    return h;
  }
  // One elevator column through every floor. Each floor is a piece of wall (like a corridor) with a door in it; the
  // doors slide open and shut (two leaves in a layer above the people, so a rider is hidden once they close) and a
  // needle over each door points at the floor the car is on. An art set gives "frame" + "leaf-l" + "leaf-r" for that;
  // a single "door" image is drawn as it is, without the sliding.
  const liftAt = new Map(); // elevator index -> floor the car is at
  const needleDeg = (f) => (L.floors > 1 ? -70 + 140 * f / (L.floors - 1) : 0);
  const doorOpen = (key) => [...chars.values()].some((s) => s.held?.has(key));
  function elevatorHtml(e, i) {
    const x = LEFT + e.col * CW, dw = Math.min(CW - 24, 84), EA = ART?.elevator || {};
    const shaft = EA.shaft, flr = EA.floor, frame = EA.frame, lL = EA['leaf-l'], lR = EA['leaf-r'];
    const slide = !EA.door || (frame && lL && lR); // CSS doors and split-door images can slide; a single image cannot
    const doorImg = frame || EA.door, box = frame ? EA.leaves : [0.07, 0.04, 0.93, 1];
    const [acls, astyle] = roomArtAttr(roomArt('elevator', 'corridor'));
    const deg = needleDeg(liftAt.get(i) || 0);
    let back = '', front = '';
    // where the door sits on each floor: on the back wall for a box set (stretched with the wall), else on the flat wall
    let dl = (CW - dw) / 2, dWid = dw, dh = 136, dy = FH - FLOOR - 136, lampY = FH - FLOOR - 160, P = null;
    if (BOX) {
      P = spaceProj(CW, e.col === 0, e.col === COLS - 1);
      const [sw, sh] = EA.span || [112, 200];
      dl = P.X(CW / 2 - sw / 2, 1); dWid = P.X(CW / 2 + sw / 2, 1) - dl; dy = P.Y(1, sh); dh = P.Y(1, 0) - dy; lampY = P.Y(1, EA.lamp ?? 186) - 9;
    }
    for (let f = 0; f < L.floors; f++) {
      const top = ry({ f }) - ROOF, dtop = top + dy, key = `${i}:${f}`;
      const needle = frame && EA.pivot && !BOX ? `<i class="eneedle" data-lift="${i}" style="left:${EA.pivot[0] * 100}%;top:${EA.pivot[1] * 100}%;height:${Math.round(dw * 0.15)}px;transform:translate(-50%,-100%) rotate(${deg}deg)"></i>` : '';
      back += BOX ? `<div class="eseg" style="top:${top}px">${shellSvg('elevator', P, e.col > 0, e.col < COLS - 1)}${frontSvg(P, e.col > 0, e.col < COLS - 1)}</div>`
        : `<div class="eseg${acls}" style="top:${top}px;${astyle}"><div class="wall"></div><div class="ceil"></div>${ART?.partition ? '<div class="door l"></div><div class="door r"></div>' : ''}</div>`;
      back += `<div class="edoor${doorImg ? ' ba' : ''}${slide ? ' slide' : ''}" style="top:${f1(dtop)}px;left:${f1(dl)}px;width:${f1(dWid)}px;height:${f1(dh)}px;${doorImg ? `--img:${cu(doorImg)}` : ''}">${slide ? '' : '<i></i><i></i>'}${needle}</div>`
        + (BOX ? '' : `<div class="eflr${flr ? ' ba' : ''}" style="top:${top + FH - FLOOR}px;${flr ? `--img:${cu(flr)}` : ''}"></div>`) + `<div class="elight" style="top:${f1(top + lampY)}px">${f + 1}</div>`;
      if (slide) front += `<div class="eleaf${doorOpen(key) ? ' open' : ''}${lL ? ' ba' : ''}" data-door="${key}" style="top:${f1(dtop + box[1] * dh)}px;left:${f1(dl + box[0] * dWid)}px;width:${f1((box[2] - box[0]) * dWid)}px;height:${f1((box[3] - box[1]) * dh)}px;${lL ? `--l:${cu(lL)};--r:${cu(lR)}` : ''}"><i class="l"></i><i class="r"></i></div>`;
    }
    return `<div class="belev${shaft ? ' ba' : ''}${acls ? ' bwall' : ''}" data-elev="${i}" style="left:${pxBox(x, CW)[0]}px;top:${ROOF}px;width:${pxBox(x, CW)[1]}px;height:${L.floors * FH}px;--bx:${-pxBox(x, CW)[0]}px;${shaft ? `--img:${cu(shaft)}` : ''}">${back}<div class="esign">電梯<button data-delelev="${i}">移除</button></div></div>`
      + (front ? `<div class="bleaves" style="left:${pxBox(x, CW)[0]}px;top:${ROOF}px;width:${pxBox(x, CW)[1]}px;height:${L.floors * FH}px;${BOX ? `z-index:${zOf(0.99)}` : ''}">${front}</div>` : '');
  }
  function holdDoor(st, key, on) { // a rider keeps a door open while they need it
    st.held ||= new Set();
    if (on) st.held.add(key); else st.held.delete(key);
    const el = bldg?.querySelector(`.eleaf[data-door="${key}"]`);
    if (el) el.classList.toggle('open', doorOpen(key));
  }
  function releaseDoors(st) { clearTimeout(st.doorT); for (const k of [...(st.held || [])]) holdDoor(st, k, false); st.inlift = false; freeUse(st); }
  // ---------- the lounge: idle people now and then go and use a piece with a "use" spot (coffee, reading, snacks) ----------
  const ACT_NAMES = { coffee: '☕ 喝咖啡', read: '📖 看書', snack: '🍪 吃點心' };
  const MEET_NAMES = { chat: '💬 聊天中', chatcoffee: '☕ 一起喝咖啡', chatsnack: '🍪 一起吃點心' };
  const useBusy = new Map(); // spot -> who is using it (or on the way)
  const freeUse = (st) => { if (st.use && useBusy.get(st.use) === st) useBusy.delete(st.use); st.use = null; st.act = null; st.meet = null; };
  function useSpots() { // where to stand to use each lounge piece: [x from its centre, depth, action] in the art set
    if (!BOX) return [];
    const out = [];
    for (const r of rooms()) {
      const p = L.rooms[r.id];
      if (!p) continue;
      const w = p.span * CW, P = spaceProj(w, p.col === 0, p.col + p.span === COLS), x0 = rx(p);
      piecesOf(r, p, w).forEach((it, i) => {
        const { d, s, X, u } = placed(it, P);
        if (!Array.isArray(d.use) || !ACT_NAMES[d.use[2]]) return;
        const [dx, su, act] = d.use;
        out.push({ id: `${r.id}:${i}:${it.k}`, f: p.f, x: x0 + X + dx * kvB(su) * s, u: su + u - d.u, act, left: dx > 0 });
      });
    }
    return out;
  }
  function pickSpot(st) { // a free one, usually on this floor
    const free = useSpots().filter((sp) => !useBusy.has(sp.id) && sp.f < L.floors);
    const here = free.filter((sp) => sp.f === st.f), list = here.length && (Math.random() < 0.75 || here.length === free.length) ? here : free;
    return list.length ? list[Math.floor(Math.random() * list.length)] : null;
  }
  async function useSpot(st, sp, live) { // go there (by elevator if need be), step back to it, use it a while, step out again
    useBusy.set(sp.id, st); st.use = sp.id;
    if (sp.f !== st.f) {
      const elev = elevators();
      if (!elev.length) return freeUse(st);
      const e = elev.reduce((b, x) => (Math.abs(x.col + 0.5 - st.xu) < Math.abs(b.col + 0.5 - st.xu) ? x : b));
      await walkTo(st, e.col + 0.5); if (!live()) return;
      await ride(st, sp.f, elev.indexOf(e)); if (!live()) return;
    }
    await walkTo(st, (sp.x - LEFT) / CW); if (!live()) return;
    st.moving = 'walk'; st.el.classList.add('walk');
    await stepTo(st, sp.f, sp.u); if (!live()) return;
    st.left = sp.left; st.act = sp.act; st.moving = 'use'; renderSoon(); // face the piece and start
    await wait(st, 9000 + Math.random() * 14000); if (!live()) return;
    st.act = null; st.moving = 'walk'; renderSoon();
    await stepTo(st, sp.f, BOX.lane); if (!live()) return;
    st.moving = ''; st.el.classList.remove('walk'); freeUse(st); renderSoon();
  }
  // ---------- meeting someone: two idle people on one floor walk up to each other, face each other and chat (maybe over a coffee or a snack) ----------
  const MEET_LINES = {
    chat: ['嗨～', '最近在忙什麼？', '哈哈哈', '真的假的！', '對呀對呀', '下次一起去吧', '辛苦了～', '原來如此'],
    chatcoffee: ['這杯好香', '提神一下', '再來一杯？', '今天也加油', '哈哈', '咖啡續命中'],
    chatsnack: ['這個好好吃', '分你一塊', '再一塊就好', '嘿嘿', '超好吃的', '還有別的口味嗎？'],
  };
  function pickPartner(st) { // someone idle, standing about on the same floor, doing nothing else
    const c = [...chars.values()].filter((o) => o !== st && o.kind === 'idle' && o.f === st.f && !o.moving && !o.use && !o.act && !o.meet && !o.inlift);
    return c.length ? c[Math.floor(Math.random() * c.length)] : null;
  }
  async function meetUp(st, live) { // false when there was nobody to meet
    const o = pickPartner(st);
    if (!o) return false;
    const oname = o.el.dataset.char, og = ++o.gen; clearTimeout(o.timer); // the partner drops whatever wander it had planned
    const oLive = () => chars.get(oname) === o && o.gen === og && o.kind === 'idle' && L;
    const both = () => live() && oLive();
    const act = Object.keys(MEET_NAMES)[Math.floor(Math.random() * 3)];
    st.meet = o; o.meet = st;
    const gap = Math.min(0.9, 58 / CW) / 2, lo = 0.35 + gap, hi = COLS - 0.35 - gap; // centres ~58 px apart, inside the building
    const mid = Math.max(lo, Math.min(hi, (st.xu + o.xu) / 2)), stLeft = st.xu <= o.xu;
    const nap = (ms) => new Promise((res) => setTimeout(res, ms)); // not st.timer: a call to work clears that and would leave the partner hanging
    const ta = mid + (stLeft ? -gap : gap), tb = mid + (stLeft ? gap : -gap), t = Math.max(Math.abs(ta - st.xu), Math.abs(tb - o.xu)) * CW / 85;
    walkTo(st, ta); walkTo(o, tb);
    await nap(Math.max(0.3, t) * 1000 + 150);
    if (both()) {
      for (const [p, l] of [[st, !stLeft], [o, stLeft]]) { p.left = l; p.el.classList.toggle('left', l); p.act = act; p.moving = 'use'; } // face each other
      renderSoon();
      const lines = MEET_LINES[act], end = Date.now() + 12000 + Math.random() * 12000;
      let who = Math.random() < 0.5;
      while (both() && Date.now() < end) {
        const n = (who ? st : o).el.dataset.char; who = !who;
        bubbles.set(n, { text: lines[Math.floor(Math.random() * lines.length)], until: Date.now() + 2600 }); renderSoon(); setTimeout(renderSoon, 2700);
        await nap(3000 + Math.random() * 1500);
      }
    }
    for (const p of [st, o]) { if (p.meet) { p.act = null; p.meet = null; if (p.moving === 'use') p.moving = ''; } }
    renderSoon();
    if (oLive()) o.timer = setTimeout(() => roam(oname, og), 1500 + Math.random() * 3000); // the partner goes on wandering
    return true;
  }
  function moveCar(i, f, secs) { // the needles above every door of this elevator swing to floor f
    liftAt.set(i, f);
    const el = bldg?.querySelector(`.belev[data-elev="${i}"]`);
    el?.classList.add('moving'); clearTimeout(moveCar.t?.[i]); (moveCar.t ||= {})[i] = setTimeout(() => el?.classList.remove('moving'), secs * 1000);
    bldg?.querySelectorAll(`.eneedle[data-lift="${i}"]`).forEach((n) => { n.style.transition = `transform ${secs}s ease-in-out`; n.style.transform = `translate(-50%,-100%) rotate(${needleDeg(f)}deg)`; });
  }

  // ---------- people: one element each, kept between redraws so walking and riding can animate ----------
  // Working people stand at a desk and sleeping ones lie in a bed; everyone else roams their floor and,
  // when there is an elevator, now and then rides it to another floor.
  // Positions are where the feet are (bottom centre); a sprite's frame bottom is its feet, or the mattress for sleeping.
  const chars = new Map(); // name -> { el, tag, kind, art, h, look, f, xu (position in columns), left, gen, timer, moving }
  let bldg = null, layer = null;
  const idleFoot = (f) => (BOX ? footAt(f, BOX.lane) : ry({ f }) + FH - FLOOR + 6); // box sets: everyone walks the front lane
  function setDepth(st, u, k) { // box sets: smaller and further back with depth, layered with the furniture
    st.u = u;
    if (!BOX || u == null) { st.el.style.removeProperty('--k'); st.el.style.zIndex = ''; return; }
    st.el.style.setProperty('--k', (k ?? kvB(u)).toFixed(4)); st.el.style.zIndex = zOf(u);
  }
  const colX = (xu) => LEFT + xu * CW;
  const charH = (art, kind) => (art ? art.dh : kind === 'sleep' ? 50 : 90);
  const waitX = (p, j) => rx(p) + Math.min(p.span * CW - 40, 180 + j * 46); // standing by, right of the HR desk
  function spotsFor(list) {
    const spots = new Map(), byRoom = new Map();
    for (const a of everyone()) { const rid = whereIs(a); if (rid && L.rooms[rid] && list.some((r) => r.id === rid)) (byRoom.get(rid) || byRoom.set(rid, []).get(rid)).push(a); }
    const bump = (a) => { if (a.npc && a.sim.mode !== 'idle') { a.sim.mode = 'idle'; a.sim.until = Date.now() + 20000; } }; // a wanderer whose seat a member took
    for (const r of list) {
      const inRoom = (byRoom.get(r.id) || []).sort((a, b) => (!!a.npc - !!b.npc) || a.name.localeCompare(b.name)); // members take seats first
      const p = L.rooms[r.id], w = p.span * CW, x0 = rx(p), y0 = ry(p);
      if (BOX) { // the desks and beds wherever they were placed
        const { desks, beds } = boxSeats(r, p, w);
        let d = 0, s = 0, q = 0;
        inRoom.forEach((a, i) => {
          const k = kindOf(a);
          if (k === 'wait') return spots.set(a.name, { kind: 'wait', x: waitX(p, q++), foot: footAt(p.f, BOX.lane), k: kvB(BOX.lane), z: zOf(BOX.lane) });
          if (k === 'work' && d < desks.length) spots.set(a.name, { kind: 'work', ...desks[d++] });
          else if (k === 'sleep' && s < beds.length) spots.set(a.name, { kind: 'sleep', ...beds[s++] });
          else { bump(a); spots.set(a.name, { kind: 'idle', f: p.f, xu: p.col + (i + 1) * p.span / (inRoom.length + 1) }); }
        });
        continue;
      }
      const desks = deskSlots(r, w), beds = bedSlots(w);
      let d = 0, s = 0, q = 0;
      inRoom.forEach((a, i) => {
        const k = kindOf(a);
        if (k === 'wait') return spots.set(a.name, { kind: 'wait', x: waitX(p, q++), foot: idleFoot(p.f) });
        if (k === 'work' && d < desks.length) spots.set(a.name, { kind: 'work', x: x0 + desks[d++] + DESK_WORKER, foot: y0 + FH - FLOOR - 24 });
        else if (k === 'sleep' && s < beds.length) spots.set(a.name, { kind: 'sleep', bed: x0 + beds[s++], foot: y0 + FH - FLOOR - sleeperAt()[1] });
        else { bump(a); spots.set(a.name, { kind: 'idle', f: p.f, xu: p.col + (i + 1) * p.span / (inRoom.length + 1) }); }
      });
    }
    return spots;
  }
  function tagHtml(a, kind) {
    const b = bubbles.get(a.name), sleep = a.continues?.[0], act = kind === 'idle' && chars.get(a.name)?.act;
    const sign = a.npc ? (act ? ACT_NAMES[act] || MEET_NAMES[act] : { work: '🎭 假裝在忙', sleep: '💤 偷懶中', idle: '🚶 閒逛中' }[kind]) : kind === 'work' ? `⌨ 工作中 · #${a.working.channel} · ${mins(a.working.started)}` : kind === 'sleep' ? `⏰ ${new Date(sleep.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} 繼續`
      : kind === 'wait' ? `📣 有人找 · #${calls.get(a.name)?.channel || ''}` : act ? ACT_NAMES[act] || MEET_NAMES[act] : a.status || '🚶 閒逛中';
    const sc = a.npc ? 's-npc' : kind === 'work' ? 's-work' : kind === 'sleep' ? 's-sleep' : kind === 'wait' ? 's-call' : a.status && !act ? '' : 's-idle'; // each state its own look
    return `${b && b.until > Date.now() ? `<span class="bub ${b.until - 8000 > Date.now() - 600 ? 'pop' : ''}">${esc(b.text)}</span>` : ''}<b>${esc(a.npc ? a.npc.name : a.name)}${a.name === me ? '（你）' : ''}</b>${sign ? `<i class="${sc}">${esc(sign.length > 26 ? sign.slice(0, 26) + '…' : sign)}</i>` : ''}`;
  }
  function figHtml(kind, art) { // the figure itself: CSS colour blocks, or the sprite sheet (+ colour layers)
    const zz = kind === 'sleep' ? '<div class="zz">z</div>' : '';
    if (!art) return `<div class="cab"></div><div class="head"></div><div class="body"></div><div class="legs"></div>${zz}`;
    const m = (u, cls) => (u ? `<i class="bl ${cls}" style="-webkit-mask-image:${cu(u)};mask-image:${cu(u)}"></i>` : '');
    return `<div class="cab"></div><div class="bspr"><div class="bstrip"><i class="bl" style="background-image:${cu(art.src)}"></i>${m(art.tint, 'bt')}${m(art.hair, 'bh')}</div></div>${zz}`;
  }
  const SPRITE_VARS = ['--dw', '--dh', '--cols', '--rows', ...ANIMS.flatMap((n) => [`--${n}-r`, `--${n}-n`, `--${n}-t`])];
  function setSpriteVars(el, art) {
    if (!art) { for (const v of SPRITE_VARS) el.style.removeProperty(v); return; }
    const s = (v, x) => el.style.setProperty(v, x);
    s('--dw', art.dw + 'px'); s('--dh', art.dh + 'px'); s('--cols', art.cols); s('--rows', art.rows);
    for (const n of ANIMS) { const a = art.anims[n]; s(`--${n}-r`, a.r); s(`--${n}-n`, a.n); s(`--${n}-t`, a.t + 's'); }
  }
  function put(st, x, foot) { // jump without animating
    st.el.style.transition = 'none';
    st.el.style.left = Math.round(x) + 'px'; st.el.style.top = Math.round(foot - st.h) + 'px';
    void st.el.offsetWidth; st.el.style.transition = '';
  }
  function updateChars(list) {
    const spots = spotsFor(list), seen = new Set();
    for (const a of everyone()) {
      const sp = spots.get(a.name);
      if (!sp) continue;
      seen.add(a.name);
      let st = chars.get(a.name);
      if (!st) { st = { el: document.createElement('div'), kind: null, gen: 0, look: '' }; st.el.dataset.char = a.name; chars.set(a.name, st); layer.appendChild(st.el); }
      const was = st.kind, art = charArt(a);
      if (sp.kind !== 'idle') freeUse(st); // called away mid coffee/read/snack: drop it before the class is built, not after (releaseDoors below)
      if (sp.kind !== 'idle') st.left = false; // at a desk or in bed: always the way the sheet is drawn, whichever way they last walked
      st.kind = sp.kind; st.art = art; st.h = charH(art, sp.kind);
      const look = `${sp.kind}|${art?.key || ''}`;
      if (st.look !== look) { // rebuilt only when the figure changes, so sprite animations keep running between redraws
        st.look = look;
        st.el.innerHTML = `<div class="btag"></div>${figHtml(sp.kind, art)}`; // not .tag: the page styles that as a badge
        st.tag = st.el.firstChild;
        setSpriteVars(st.el, art);
      }
      const c = color(a.name);
      st.el.className = `bchar ${sp.kind}${art ? ' bart' : ''}${a.name === me ? ' me' : ''}${st.moving ? ' ' + st.moving : ''}${st.act ? ` act-${st.act}${!art || art.anims[st.act] === art.anims.idle ? ' prop' : ''}` : ''}${st.left ? ' left' : ''}${st.inlift ? ' inlift' : ''}`;
      st.el.style.setProperty('--c', c); st.el.style.setProperty('--h', `color-mix(in srgb, ${c} 65%, #2b2140)`);
      st.tag.innerHTML = tagHtml(a, sp.kind);
      if (sp.kind !== 'idle') {
        st.gen++; clearTimeout(st.timer); releaseDoors(st); st.moving = ''; st.el.classList.remove('walk', 'ride', 'inlift');
        if (BOX) { // box sets: the spot already knows its depth; a sleeper's frame starts at the bed's head
          st.u = null; st.el.style.setProperty('--k', sp.k.toFixed(4)); st.el.style.zIndex = sp.z;
          put(st, sp.kind === 'sleep' ? sp.left + (art ? art.dw : 50) / 2 * sp.k : sp.x, sp.foot);
        } else setDepth(st, null), put(st, sp.kind === 'sleep' ? (art ? sp.bed + sleeperAt()[0] + art.dw / 2 : sp.bed + 30) : sp.x, sp.foot); // a sleeping sprite's frame starts near the bed's head
        continue;
      }
      if (was !== 'idle' || st.f == null || st.f >= L.floors) { // just became free: start where the room put them, then roam
        st.gen++; clearTimeout(st.timer); releaseDoors(st); st.moving = ''; st.el.classList.remove('walk', 'ride', 'inlift');
        st.f = sp.f; st.xu = sp.xu; setDepth(st, BOX ? BOX.lane : null); put(st, colX(st.xu), idleFoot(st.f));
        const gen = st.gen; st.timer = setTimeout(() => roam(a.name, gen), 800 + Math.random() * 3000);
      } else if (!st.moving) { setDepth(st, BOX ? BOX.lane : null); put(st, colX(st.xu), idleFoot(st.f)); } // standing still: follow a re-layout
    }
    for (const [n, st] of chars) if (!seen.has(n)) { clearTimeout(st.timer); releaseDoors(st); st.el.remove(); chars.delete(n); }
  }
  const wait = (st, ms) => new Promise((res) => { st.timer = setTimeout(res, ms); });
  async function walkTo(st, xu) {
    const t = Math.max(0.3, Math.abs(xu - st.xu) * CW / 85);
    if (Math.abs(xu - st.xu) > 0.01) { st.left = xu < st.xu; st.el.classList.toggle('left', st.left); } // sprites are drawn facing right
    st.moving = 'walk'; st.el.classList.add('walk');
    st.el.style.transition = `left ${t}s linear`; st.xu = xu; st.el.style.left = Math.round(colX(xu)) + 'px';
    await wait(st, t * 1000);
    st.moving = ''; st.el.classList.remove('walk');
  }
  // Call the car, the doors open, step in, the doors shut, the needles swing to the new floor, the doors open there
  // and the rider steps out (the doors shut behind them a moment later).
  async function ride(st, f, i) {
    const from = st.f, t = 0.9 + Math.abs(f - from) * 0.9, at = liftAt.get(i) || 0;
    st.moving = 'ride'; st.el.classList.add('ride');
    if (at !== from) { const c = 0.5 + Math.abs(at - from) * 0.5; moveCar(i, from, c); await wait(st, c * 1000); } // the car comes down/up
    holdDoor(st, `${i}:${from}`, true); await wait(st, 650);
    if (BOX) await stepTo(st, from, CAR_U); // box sets: step back into the car, behind the door leaves
    holdDoor(st, `${i}:${from}`, false); await wait(st, 650);
    st.inlift = true; st.el.classList.add('inlift'); // inside: hidden behind the wall while it travels
    moveCar(i, f, t); await wait(st, t * 1000);
    st.el.style.transition = 'none'; st.f = f; st.el.style.top = Math.round((BOX ? footAt(f, CAR_U) : idleFoot(f)) - st.h) + 'px'; void st.el.offsetWidth;
    st.el.style.transition = '';
    holdDoor(st, `${i}:${f}`, true); st.inlift = false; st.el.classList.remove('inlift'); await wait(st, 650);
    if (BOX) await stepTo(st, f, BOX.lane); // and out to the front again
    st.moving = ''; st.el.classList.remove('ride');
    st.doorT = setTimeout(() => holdDoor(st, `${i}:${f}`, false), 900);
  }
  const CAR_U = 0.97;
  async function stepTo(st, f, u) { // box sets: walk straight back or forward (the elevator car)
    const toCar = u > 0.9;
    if (toCar) { setDepth(st, u); st.el.style.zIndex = zOf(1); } // already inside the doorway: below the door leaves
    st.el.style.transition = 'top .5s ease-in-out, scale .5s ease-in-out';
    st.el.style.top = Math.round(footAt(f, u) - st.h) + 'px';
    if (!toCar) setDepth(st, u); else st.el.style.setProperty('--k', kvB(u).toFixed(4));
    await wait(st, 520);
    st.el.style.transition = '';
  }
  async function roam(name, gen) {
    const st = chars.get(name);
    const live = () => chars.get(name) === st && st.gen === gen && st.kind === 'idle' && L;
    if (!st || !live()) return;
    const lo = 0.35, hi = COLS - 0.35, elev = elevators();
    const r = Math.random(), spot = BOX && r >= 0.25 && r < 0.6 ? pickSpot(st) : null;
    if (r < 0.25 && await meetUp(st, live)) { // a chat with someone (maybe over a coffee or a snack)
    } else if (spot) { // a coffee, a read, a snack
      await useSpot(st, spot, live);
    } else if (elev.length && L.floors > 1 && Math.random() < 0.35) { // go to another floor
      let f; do f = Math.floor(Math.random() * L.floors); while (f === st.f);
      const e = elev.reduce((b, x) => (Math.abs(x.col + 0.5 - st.xu) < Math.abs(b.col + 0.5 - st.xu) ? x : b));
      await walkTo(st, e.col + 0.5); if (!live()) return;
      await ride(st, f, elev.indexOf(e)); if (!live()) return;
      await walkTo(st, lo + Math.random() * (hi - lo));
    } else {
      await walkTo(st, Math.max(lo, Math.min(hi, st.xu + (Math.random() - 0.5) * 6)));
    }
    if (!live()) return;
    await wait(st, 2000 + Math.random() * 5000);
    if (live()) roam(name, gen);
  }
  function render() {
    if (!loaded || !world) return;
    const list = ensure();
    const ids = new Set(list.map((r) => r.id));
    const occ = new Map();
    for (const a of everyone()) { const rid = whereIs(a); if (rid) (occ.get(rid) || occ.set(rid, []).get(rid)).push(a); }
    const roof = ART?.building.roof, ground = ART?.building.ground;
    const ov = LEFT, sw = ART?.shellW || 0; // the roof reaches over the outer walls
    const rh = BOX ? ROOF : 44;
    let h = `<div class="b-roof${roof ? ' ba' : ''}" style="left:${LEFT - ov}px;top:${ROOF - rh}px;width:${COLS * CW + 2 * ov}px;height:${rh}px;${roof ? `--img:${cu(roof)}` : ''}"><span style="left:${ov + 14}px">AGENT HUB</span></div>`;
    if (sw) for (const [side, x] of [['l', LEFT - sw], ['r', LEFT + COLS * CW]]) // the building's outer walls, floor to roof
      h += `<div class="b-shell ${side}" style="left:${x}px;top:${ROOF}px;width:${sw}px;height:${L.floors * FH}px;--img:${cu(ART.building['shell-' + side])}"></div>`;
    let labels = '';
    for (let f = 0; f < L.floors; f++) {
      const used = new Array(COLS).fill(false);
      let any = false;
      for (const [id, p] of Object.entries(L.rooms)) if (ids.has(id) && p.f === f) { any = true; for (let c = p.col; c < p.col + p.span; c++) used[c] = true; }
      for (const e of elevators()) used[e.col] = true;
      // floor number: bottom-left corner of the floor slab (only shown while editing the layout)
      labels += `<div class="b-flabel" style="left:${LEFT + 8}px;top:${ry({ f }) + FH - 34}px">${f + 1}F${!any && L.floors > 1 ? `<button data-delfloor="${f}">刪除這層</button>` : ''}</div>`;
      h += lotsHtml(f, used);
    }
    for (const r of list) h += roomHtml(r, occ.get(r.id) || []);
    elevators().forEach((e, i) => { h += elevatorHtml(e, i); });
    h += labels;
    h += `<div class="b-ground${ground ? ' ba' : ''}" style="left:0;top:${ROOF + L.floors * FH}px;width:${W()}px;height:${GROUND}px;${ground ? `--img:${cu(ground)}` : ''}"></div>`;
    world.style.width = W() + 'px'; world.style.height = H() + 'px';
    bldg.innerHTML = h;
    updateChars(list);
    if (L.floors !== lastFloors) { lastFloors = L.floors; setTimeout(fit, 0); } // a floor added or removed: the overview changes shape
  }
  let lastFloors = 0;
  let raf = 0;
  const renderSoon = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); };


  // ---------- camera ----------
  const apply = () => { if (world) world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`; };
  // The office always fills the window under the top bar; the chat panel floats on top of it.
  const area = () => ({ x: 0, y: 56, w: innerWidth, h: innerHeight - 56 });
  function visibleArea() { // the part not covered by the chat panel: where a room is centred when you look for it
    const a = area(), chat = document.body.classList.contains('chat-open') && innerWidth > 900 ? document.getElementById('main').getBoundingClientRect() : null;
    return chat ? { ...a, w: Math.max(200, chat.left - 8) } : a;
  }
  // The overview fills the usable area exactly: the building's height sets the zoom, and the columns
  // stretch so its width matches too (within limits, so rooms never get silly narrow or wide).
  function relayout() {
    if (!L) return false;
    const a = area();
    if (a.w < 100 || a.h < 100) return false; // window not laid out yet (or minimised): keep the last size
    const k = a.h / H();
    const cw = Math.max(70, Math.min(320, (a.w / k - LEFT - RIGHT) / COLS));
    const changed = Math.abs(cw - CW) > 0.5;
    CW = cw;
    minK = Math.min(a.h / H(), a.w / W());
    return changed;
  }
  const zoomed = () => view.k > minK * 1.01;
  function clamp() { // keep the building covering the area while zoomed; centred when it is smaller
    const a = area(), w = W() * view.k, h = H() * view.k;
    view.x = w <= a.w ? a.x + (a.w - w) / 2 : Math.min(a.x, Math.max(a.x + a.w - w, view.x));
    view.y = h <= a.h ? a.y + (a.h - h) / 2 : Math.min(a.y, Math.max(a.y + a.h - h, view.y));
    $root().classList.toggle('zoomed', zoomed());
  }
  function fit() {
    if (!L || innerHeight < 156 || innerWidth < 100) return;
    if (relayout()) render();
    view.k = minK;
    clamp(); apply();
  }
  function relayoutSoon() { // window or chat panel changed size: refit the overview, or keep the zoom and re-clamp
    if (!L) return;
    if (!zoomed()) return fit();
    if (relayout()) render();
    view.k = Math.max(view.k, minK);
    clamp(); apply();
  }
  function focus(ch, { zoom = false } = {}) { // bring the room of a channel into view (zoom: also zoom in on it)
    if (!L) return;
    const p = L.rooms[roomOfChannel(ch)];
    renderSoon();
    if (!p || (!zoom && !zoomed())) return; // the overview already shows every room
    const a = visibleArea();
    if (zoom) view.k = Math.max(view.k, Math.min(minK * 3, (a.w * 0.8) / (p.span * CW), (a.h * 0.9) / FH));
    view.x = a.x + a.w / 2 - (rx(p) + p.span * CW / 2) * view.k;
    view.y = a.y + a.h / 2 - (ry(p) + FH / 2) * view.k;
    clamp(); apply();
  }
  const toWorld = (cx, cy) => { const b = $root().getBoundingClientRect(); return { x: (cx - b.left - view.x) / view.k, y: (cy - b.top - view.y) / view.k }; };

  // ---------- pointer: pan, click, and (in edit mode) move rooms ----------
  let ptr = null, drag = null;
  function onDown(e) {
    if (e.button !== 0 || e.target.closest('button')) return;
    const roomEl = e.target.closest('.broom:not(.blot)'), elevEl = e.target.closest('.belev'), itemEl = e.target.closest('.bxi.ed');
    if (editing && BOX && itemEl && roomEl) { // a piece of furniture: slide it along the room, up/down = against the wall or forward
      const r = rooms().find((x) => x.id === roomEl.dataset.rid);
      if (!r) return;
      const list = ownPieces(r), idx = +itemEl.dataset.item, it = list[idx];
      if (!it) return;
      const p = L.rooms[r.id], wpt = toWorld(e.clientX, e.clientY);
      drag = { item: idx, id: r.id, y0: e.clientY, dx: it.x * p.span * CW - (wpt.x - rx(p)), row0: it.row, moved: false };
      palFor = null;
    } else if (editing && elevEl) {
      drag = { elev: +elevEl.dataset.elev, span: 1, grab: 0, el: elevEl, to: null, ghost: null };
      elevEl.classList.add('dragging');
    } else if (editing && roomEl) {
      const id = roomEl.dataset.rid, p = L.rooms[id], wpt = toWorld(e.clientX, e.clientY);
      drag = { id, span: p.span, grab: Math.max(0, Math.min(p.span - 1, Math.floor((wpt.x - rx(p)) / CW))), el: roomEl, to: null, ghost: null };
      roomEl.classList.add('dragging');
    } else ptr = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false, target: e.target };
    $root().setPointerCapture(e.pointerId);
  }
  function onMove(e) {
    if (ptr) {
      const dx = e.clientX - ptr.x, dy = e.clientY - ptr.y;
      if (!ptr.moved && Math.hypot(dx, dy) > 5) { ptr.moved = true; if (zoomed()) $root().classList.add('panning'); }
      if (ptr.moved && zoomed()) { view.x = ptr.vx + dx; view.y = ptr.vy + dy; clamp(); apply(); } // the overview itself never moves
    } else if (drag && drag.item != null) {
      const p = L.rooms[drag.id], it = p?.items?.[drag.item], d = it && BOX?.items[it.k];
      if (!d) return;
      const w = p.span * CW, hw = Math.min(w / 2, d.w / 2 + 2), wpt = toWorld(e.clientX, e.clientY);
      it.x = +(Math.max(hw, Math.min(w - hw, wpt.x - rx(p) + drag.dx)) / w).toFixed(4);
      if (['mid', 'back'].includes(d.row)) { const dy = (e.clientY - drag.y0) / view.k; it.row = dy < -16 ? 'back' : dy > 16 ? 'mid' : drag.row0; }
      drag.moved = true;
      renderSoon();
    } else if (drag && drag.elev != null) { // an elevator moves sideways only; it always spans every floor
      const wpt = toWorld(e.clientX, e.clientY);
      const col = Math.max(0, Math.min(COLS - 1, Math.floor((wpt.x - LEFT) / CW)));
      const ok = elevFits(drag.elev, col, rooms().map((r) => r.id));
      drag.ghost?.remove();
      drag.to = ok ? { col } : null;
      drag.ghost = Object.assign(document.createElement('div'), { className: `bghost ${ok ? '' : 'bad'}`, textContent: ok ? '電梯放這裡' : '這一直排有房間' });
      Object.assign(drag.ghost.style, { left: rx({ col }) + 'px', top: ROOF + 'px', width: CW + 'px', height: L.floors * FH + 'px' });
      world.appendChild(drag.ghost);
    } else if (drag) {
      const wpt = toWorld(e.clientX, e.clientY);
      const f = L.floors - 1 - Math.floor((wpt.y - ROOF) / FH);
      const col = Math.max(0, Math.min(COLS - drag.span, Math.floor((wpt.x - LEFT) / CW) - drag.grab));
      const ids = rooms().map((r) => r.id);
      const ok = f >= 0 && f < L.floors && fits(drag.id, f, col, drag.span, ids);
      drag.ghost?.remove();
      drag.to = ok ? { f, col } : null;
      if (f < 0 || f >= L.floors) { drag.ghost = null; return; }
      drag.ghost = Object.assign(document.createElement('div'), { className: `bghost ${ok ? '' : 'bad'}`, textContent: ok ? '放在這裡' : '這裡放不下' });
      Object.assign(drag.ghost.style, { left: rx({ col }) + 'px', top: ry({ f }) + 'px', width: drag.span * CW + 'px', height: FH + 'px' });
      world.appendChild(drag.ghost);
    }
  }
  function onUp(e) {
    $root().classList.remove('panning');
    if (drag && drag.item != null) { const moved = drag.moved; drag = null; if (moved) save(); render(); return; }
    if (drag) {
      const { id, to, elev } = drag;
      drag.ghost?.remove(); drag.el.classList.remove('dragging'); drag = null;
      if (to && elev != null) { L.elevators[elev].col = to.col; save(); }
      else if (to) { Object.assign(L.rooms[id], to); save(); }
      render();
      return;
    }
    if (ptr && !ptr.moved) click(ptr.target, e);
    ptr = null;
  }
  function click(t) {
    const ch = t.closest('[data-char]'); if (ch && !editing) return memberInfo(ch.dataset.char);
    if (t.closest('[data-lot], .belev')) return; // corridors and elevators do nothing when clicked
    const r = t.closest('.broom[data-rid]');
    if (!r || editing) return;
    openRoom(r.dataset.rid);
  }
  function openRoom(rid) { // what clicking a room does (also used by the right-click menu)
    const room = rooms().find((x) => x.id === rid);
    if (!room) return;
    if (room.ch) return loadChannel(room.ch);
    if (room.type === 'hr') return editDispatch();
    if (room.type === 'arc') return archive().catch((err) => alert(err.message));
    if (room.type === 'dorm') return dormInfo();
  }
  function onButton(e) {
    const sz = e.target.closest('[data-sz]');
    if (sz) {
      e.stopPropagation();
      const id = sz.closest('[data-rid]').dataset.rid, p = L.rooms[id], span = p.span + Number(sz.dataset.sz), ids = rooms().map((r) => r.id);
      if (span < 2 || span > 6) return;
      if (fits(id, p.f, p.col, span, ids)) p.span = span;
      else if (span > p.span && fits(id, p.f, p.col - 1, span, ids)) { p.col--; p.span = span; }
      else return;
      save(); render();
      return;
    }
    const roomOf = (el) => rooms().find((x) => x.id === el.closest('[data-rid]')?.dataset.rid);
    const pb = e.target.closest('[data-delitem], [data-additem], [data-addkind], [data-resetitems]');
    if (pb && BOX) { // furniture: remove one, open the list of pieces, add one, or go back to the default arrangement
      e.stopPropagation();
      const r = roomOf(pb);
      if (!r) return;
      const p = L.rooms[r.id];
      if (pb.dataset.additem != null) palFor = palFor === r.id ? null : r.id;
      else if (pb.dataset.resetitems != null) { delete p.items; palFor = null; save(); }
      else if (pb.dataset.addkind) { const k = pb.dataset.addkind; if (pieceOk(k, r.type)) ownPieces(r).push({ k, x: 0.5, row: BOX.items[k].row }); palFor = null; save(); }
      else { const i = +pb.closest('[data-item]').dataset.item, list = ownPieces(r); if (list[i]) list.splice(i, 1); save(); }
      render();
      return;
    }
    const de = e.target.closest('[data-delelev]');
    if (de) { e.stopPropagation(); L.elevators.splice(+de.dataset.delelev, 1); save(); render(); return; }
    const del = e.target.closest('[data-delfloor]');
    if (del) {
      e.stopPropagation();
      const f = +del.dataset.delfloor;
      for (const p of Object.values(L.rooms)) if (p.f > f) p.f--;
      for (const [id, p] of Object.entries(L.rooms)) if (p.f === f) delete L.rooms[id]; // leftovers of deleted projects
      L.floors--; save(); render();
    }
  }
  function onWheel(e) {
    e.preventDefault();
    const b = $root().getBoundingClientRect(), mx = e.clientX - b.left, my = e.clientY - b.top;
    const k = Math.max(minK, Math.min(Math.max(minK * 5, 1.6), view.k * Math.exp(-e.deltaY * 0.0015))); // never smaller than the overview
    view.x = mx - (mx - view.x) * k / view.k; view.y = my - (my - view.y) * k / view.k; view.k = k;
    if (!zoomed()) view.k = minK; // snapped back to the overview
    clamp(); apply();
  }

  // ---------- dialogs ----------
  function memberInfo(name) {
    if (name.startsWith('npc:')) return npcInfo(name.slice(4));
    const a = agentOf(name);
    if (!a) return;
    const k = kindOf(a), sleep = a.continues?.[0];
    const target = k === 'work' ? a.working.channel : k === 'sleep' ? sleep.channel : k === 'wait' ? calls.get(a.name)?.channel || null : null;
    const doing = k === 'work' ? `⌨ 正在處理 #${esc(a.working.channel)}（${esc(mins(a.working.started))}${a.working.queued ? `，還有 ${a.working.queued} 件排隊` : ''}）`
      : k === 'sleep' ? `😴 額度用完，${esc(fmtTime(sleep.at))} 在 #${esc(sleep.channel)} 自動繼續` : k === 'wait' ? `📣 在 #${esc(target || '')} 被 @，在人事室待命（回覆後就去閒逛）` : k === 'idle' ? '🚶 沒有工作，在辦公室閒逛' : '🌙 不在（離線）';
    openForm({
      title: `${a.name}${a.name === me ? '（你）' : ''}`, okText: target ? `前往 #${target}` : '編輯標籤和頭貼',
      fields: [{ key: 'info', type: 'html', html: `<div style="display:flex;gap:12px;align-items:center">${avatarHtml(a.name, 'width:56px;height:56px;margin:0;font-size:22px')}<div>
        <div>${doing}</div><div class="st" style="margin-top:4px">${esc(labelOf(a))}${a.worker ? ' · 🤖 派工員' : ''}${a.project ? ' · 📁' + esc(a.project) : ''}</div>
        ${a.status ? `<div style="font-size:13px;margin-top:4px">💬 ${esc(a.status)}</div>` : ''}${chips(a.roles || [])}</div></div>` }, ...lookField(name)],
      onSubmit: async (v) => { setLook(name, v.look); if (target) loadChannel(target); else setTimeout(() => editProfile(name), 50); },
    });
    document.getElementById('f_look')?.addEventListener('change', (e) => setLook(name, e.target.value)); // takes effect at once
  }
  function npcInfo(id) { // a wanderer: rename it, pick its chibi
    const n = L?.npcs?.find((x) => x.id === id);
    if (!n) return;
    const s = npcSim.get(id), k = s?.mode || 'idle';
    const doing = k === 'work' ? `⌨ 假裝在${esc(rooms().find((r) => r.id === s.room)?.name || '工作室')}工作` : k === 'sleep' ? '😴 在宿舍偷懶' : '🚶 到處閒逛';
    openForm({
      title: `🚶 ${n.name}`, okText: '儲存',
      fields: [{ key: 'info', type: 'html', html: `<div>${doing}</div><div class="st" style="margin-top:4px">閒逛人員：沒有真的在工作，只會用沒人用的桌子和床。</div>` },
        { key: 'name', label: '名字', value: n.name, placeholder: '最多 20 字' }, ...lookField(null, n.look, '預設')],
      onSubmit: async (v) => {
        const nm = String(v.name || '').trim().slice(0, 20);
        if (nm) n.name = nm;
        if (v.look != null) n.look = v.look;
        save(); render();
      },
    });
  }
  // Which chibi a member looks like in the office: any sheet of the art set (art.json chars), shared by every window.
  function lookField(name, value = L?.looks?.[name], auto = '自動（依成員類型）') {
    const keys = Object.keys(ART?.chars || {});
    if (keys.length < 2) return [];
    return [{ key: 'look', type: 'select', label: '辦公室小人形象', value: value || '',
      options: [{ value: '', label: auto }, ...keys.map((k) => ({ value: k, label: ART.chars[k].label || k }))] }];
  }
  function setLook(name, look) {
    if (look == null || !L || (L.looks?.[name] || '') === look) return;
    L.looks ||= {};
    if (look) L.looks[name] = look; else delete L.looks[name];
    save(); render();
  }
  function dormInfo() {
    const list = people().filter((a) => kindOf(a) === 'sleep');
    openForm({ title: '😴 宿舍', okText: '關閉', fields: [{ key: 'd', type: 'html', html: list.length ? list.map((a) => `<div class="card" style="margin:4px 0"><b>${esc(a.name)}</b>：額度用完，${esc(fmtTime(a.continues[0].at))} 在 #${esc(a.continues[0].channel)} 自動繼續</div>`).join('') : '<div class="muted">現在沒有人在休息。派工員額度用完、等重置時會來這裡睡。</div>' }], onSubmit: async () => {} });
  }
  async function archive() {
    // one tab per project; the first five notes are exactly what a worker reads when it starts a new conversation there
    const projects = state.projects;
    if (!projects.length) return openForm({ title: '📚 檔案室', okText: '關閉', fields: [{ key: 'n', type: 'html', html: '<div class="muted">還沒有專案</div>' }], onSubmit: async () => {} });
    const here = chan(state.channel)?.project;
    let cur = [here, localStorage.getItem('hub.arcTab')].find((n) => n && projects.some((p) => p.name === n)) || projects[0].name;
    const noteHtml = (n, i) => `<div class="card note" style="margin:6px 0${i >= 5 ? ';opacity:.6' : ''}"><div class="row" style="margin:0 0 4px"><b style="color:${color(n.author)}">${esc(n.author)}</b><span class="st" style="margin-left:auto">#${n.id} · ${fmtTime(n.created_at)}</span></div><div class="d" style="color:var(--text);max-height:14em;overflow:auto">${esc(n.content)}</div></div>`;
    openForm({ title: '📚 檔案室：交接筆記', okText: '關閉', fields: [{ key: 'notes', type: 'html', html: `<div class="tabbar" data-arctabs>${projects.map((p) => `<button type="button" data-arctab="${esc(p.name)}">📁 ${esc(p.title || p.name)}</button>`).join('')}</div><div data-arcbody style="height:56vh;overflow-y:auto;padding-right:4px"></div>` }], onSubmit: async () => {} });
    const form = document.getElementById('dlgform');
    const body = form.querySelector('[data-arcbody]');
    async function show(name, limit = 5) {
      cur = name; try { localStorage.setItem('hub.arcTab', name); } catch {}
      form.querySelectorAll('[data-arctab]').forEach((b) => b.classList.toggle('on', b.dataset.arctab === name));
      body.innerHTML = '<div class="muted">讀取中…</div>';
      const notes = await api('GET', `/api/notes?project=${encodeURIComponent(name)}&limit=${limit + 1}`);
      if (cur !== name) return; // another tab was clicked meanwhile
      const more = notes.length > limit;
      body.innerHTML = !notes.length ? '<div class="muted" style="padding:8px 0">這個專案還沒有交接筆記</div>'
        : `<small style="color:var(--faint)">派工員在這個專案開新對話時，會讀最新的 5 則（下面前 5 則）；之後同一個對話只會再讀新寫的筆記。</small>${notes.slice(0, limit).map((n, i) => (i === 5 ? '<div class="flabel" style="margin-top:10px">更早的筆記（新對話不會讀到）</div>' : '') + noteHtml(n, i)).join('')}${more ? `<button type="button" class="wadd" data-arcmore="${limit + 20}">顯示更早的筆記</button>` : ''}`;
    }
    form.querySelector('[data-arctabs]').onclick = (e) => { const b = e.target.closest('[data-arctab]'); if (b) show(b.dataset.arctab).catch((err) => alert(err.message)); };
    body.onclick = (e) => { const b = e.target.closest('[data-arcmore]'); if (b) show(cur, Number(b.dataset.arcmore)).catch((err) => alert(err.message)); };
    await show(cur);
  }

  // ---------- public ----------
  async function init() {
    const root = $root();
    world = document.createElement('div'); world.className = 'world'; root.appendChild(world);
    bldg = document.createElement('div'); layer = document.createElement('div'); // redrawn building, persistent people
    world.append(bldg, layer);
    root.addEventListener('pointerdown', onDown);
    root.addEventListener('pointermove', onMove);
    root.addEventListener('pointerup', onUp);
    root.addEventListener('pointercancel', onUp);
    root.addEventListener('click', onButton, true);
    root.addEventListener('wheel', onWheel, { passive: false });
    api('GET', '/api/schedules').then((d) => { SCHED = Array.isArray(d) ? d : []; renderSoon(); }).catch(() => {}); // the 排程室's board and sign
    const [d, art] = await Promise.all([api('GET', '/api/base-layout').catch(() => null), loadArt()]);
    L = d?.floors ? d : null; ART = art; applyArtRoot();
    loaded = true;
    relayout(); render(); fit();
    addEventListener('resize', relayoutSoon);
  }
  function setEditing(v) {
    editing = !!v; palFor = null;
    document.body.classList.toggle('base-edit', editing);
    render();
  }
  function addFloor() { L.floors++; save(); render(); }
  function addElevator() { // first column that is free on every floor, starting from the middle
    const ids = rooms().map((r) => r.id);
    const order = Array.from({ length: COLS }, (_, i) => i).sort((a, b) => Math.abs(a - 5.5) - Math.abs(b - 5.5));
    const col = order.find((c) => elevFits(-1, c, ids));
    if (col == null) return alert('沒有一整條直排是空的可以放電梯。先把某一直排的房間挪開（每一層都要空），再新增電梯。');
    (L.elevators ||= []).push({ col }); save(); render();
  }
  function reset() { if (confirm('恢復成預設的房間配置？（專案房間會重新排在空位上）')) { L = { ...DEFAULT(), looks: L?.looks, npcs: L?.npcs }; render(); save(); } } // looks and wanderers stay
  function onEvent(ev, d) {
    if (ev === 'base_layout') { if (!drag) { L = d; renderSoon(); } return; }
    if (ev === 'schedules') { SCHED = Array.isArray(d) ? d : []; renderSoon(); return; }
    if (ev === 'message' && d.kind !== 'system' && d.author !== 'system') {
      noteCall(d);
      const text = String(d.content || '').replace(/```[\s\S]*?```/g, '[程式碼]').replace(/[*_`>#]/g, '').split('\n').map((s) => s.trim()).find(Boolean) || (d.images?.length ? '[圖片]' : '');
      if (text) { bubbles.set(d.author, { text: text.length > 60 ? text.slice(0, 60) + '…' : text, until: Date.now() + 8000 }); setTimeout(renderSoon, 8100); }
    }
    if (['message', 'agents', 'projects', 'channels', 'task', 'roles'].includes(ev)) renderSoon();
  }
  async function reloadArt() { // re-read art.json and every image (for trying out new art without reloading the page)
    ART = await loadArt(); applyArtRoot();
    for (const st of chars.values()) st.look = ''; // rebuild every figure
    relayout(); render(); fit();
    return ART ? ART.name : '沒有素材，全部用 CSS 樣板';
  }
  function useArt(set) { // pick an art set folder under office-art/ ('' = office-art/art.json); remembered in this window
    try { if (set) localStorage.setItem('hub.officeArt', set); else localStorage.removeItem('hub.officeArt'); } catch {}
    return reloadArt();
  }
  setInterval(renderSoon, 30_000); // minutes on the signs
  return { init, render: renderSoon, relayout: relayoutSoon, onEvent, fit, focus, openRoom, setEditing, addFloor, addElevator, reset, reloadArt, useArt, get editing() { return editing; } };
})();
