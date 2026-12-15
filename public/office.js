// The office: one open-plan floor seen from above at a 2:1 isometric angle. Everyone has a desk of their own:
// working members sit at it, members waiting for a continuation sleep in the rest pods, the human sits in the corner
// office, and idle members wander the lounge and the lobby (a coffee, a snack, a chat with someone).
// The floor plan is fixed (PLAN below); which desk is whose, each member's look and the wanderers are stored in the hub
// (/api/base-layout). Wheel to zoom in; only while zoomed can you drag to look around. In edit mode ("調整座位") drag a
// nameplate onto another desk to swap seats. Uses app.js's globals (state, esc, api, loadChannel, openMember, openSheet, ...).
window.office = (() => {
  // ---------- geometry: tiles (x runs to the back-right wall, y to the back-left wall), world px for drawing ----------
  const GW = 28, GD = 18, WALL = 3.2; // the floor in tiles, the back walls' height in tiles
  const GZ = -0.3; // the ground outside: a step below the office floor
  const T = 48; // one tile along x moves T px right and T/2 down; one tile up is T px
  const PAD = 48;
  const OX = PAD + GD * T, OY = PAD + 40 + WALL * T;
  const W = 2 * PAD + (GW + GD) * T, H = OY + (GW + GD) * T / 2 + PAD;
  const P = (x, y, z = 0) => [OX + (x - y) * T, OY + (x + y) * T / 2 - z * T];
  const depth = (x, y) => Math.round((x + y) * 40) + 10; // fallback scalar depth (used as tie-breaker in topological depth sort)
  const pieceDepth = (p) => depth(p.x + p.w / 2, p.y + (p.front ? p.d : p.d / 2));
  const DESK_COUNT = 10;
  const SCHED_CH = '排程'; // the schedules' own channel: the schedule board in the lobby opens it
  let SCHED = []; // the hub's schedules (GET /api/schedules, then the 'schedules' event)
  let L = null, loaded = false, editing = false, saveTimer = null;
  const view = { x: 0, y: 0, k: 1 };
  let minK = 1;
  const bubbles = new Map(); // member -> { text, until }
  const $root = () => document.getElementById('office');
  let world = null;

  // ---------- the floor plan ----------
  const ZONES = [ // floor tints (k: the texture it takes from the painted scenery, if there is one)
    { k: 'lounge', x: 0, y: 0, w: 8, d: 9, c: '#f1e0c3' },
    { k: 'lobby', x: 0, y: 9.5, w: 8.5, d: 8.5, c: '#dedad2' },
    { k: 'pods', x: 22, y: 0, w: 6, d: 7, c: '#e3ddf0' }, // the rest pods
    { k: 'boss', x: 22, y: 7, w: 6, d: 11, c: '#f0d8cd' }, // the human's office
    { k: 'mat', x: 3, y: 17.3, w: 2, d: 0.7, c: '#b8b2a6' }, // the doormat at the entrance
  ];
  const ENTRANCE = [4, 17.6];
  // Furniture: boxes in tiles (x, y, w, d, h; z = how high it floats, e.g. a monitor on a desk). Each one is its own
  // element layered by depth, so people walk in front of and behind it. "walk" pieces don't block the way (the desk chairs).
  // The pieces of one thing (a desk with its partitions, chair and monitor) share a group. With painted furniture
  // (art.json "furniture") a group is one painting cut into a layer per piece, so people still go in between. A group can
  // come in variants (v): the same pieces painted differently, "<group>~<v>" in the scene's furniture (else the plain one).
  const PIECES = [];
  let inGroup = null; // { g: the group's name, a: where this one stands (tiles), v: which variant, n: its pieces so far }
  const group = (g, ax, ay, v) => { inGroup = g ? { g, a: [ax, ay], v, n: 0 } : null; };
  const add = (x, y, w, d, h, c, o = {}) => {
    const p = { x, y, w, d, h, c, z: 0, ...o };
    if (inGroup) Object.assign(p, { g: inGroup.g, a: inGroup.a, v: inGroup.v, gi: inGroup.n++ });
    PIECES.push(p); return p;
  };
  // What the code draws of the building itself (glass, walls, windows) goes with the paintings of everything else: scene.json's
  // "style" picks the set, "clay" or none. The nameplates and the boards do the same in office.css (#office.clay).
  // win: the window frame's width, the bars', the sill's: how far it sticks out, its top, its underside (tiles)
  const TONES = {
    plain: { glass: '#b9d6ea', glassOp: 0.42, plinth: ['#cdc5b5', '#b8b0a0'], floor: '#e6e3dc', walls: ['#f5f3ef', '#e2dfd8'], shadow: ['#3a2f20', 0.08], skirting: [0.18, '#cfc8bb', '#c4bdaf'],
      tops: ['#bdb5a6', '#a9a192', '#b3ab9c'], sky: ['#a9d2ee', '#e2f1fb'], glint: 0.3, frame: '#ddd6c9', sill: ['#f1ece2', '#c9c1b3'], win: [0.1, 0.05, 0.18, 0.17, 0.07] },
    clay: { glass: '#c3dff0', glassOp: 0.36, plinth: ['#dfd4c2', '#cabca7'], floor: '#eee8dc', walls: ['#faf5ec', '#ece4d7'], shadow: ['#5c4b37', 0.07], skirting: [0.2, '#e2d7c6', '#d6cab8'],
      tops: ['#d6cab8', '#c0b29e', '#cabca8'], sky: ['#b8dff5', '#ebf6fd'], glint: 0.34, frame: '#e7decb', sill: ['#f6f0e4', '#d6cbb8'], win: [0.11, 0.055, 0.19, 0.18, 0.06] },
  };
  const tone = () => TONES[SCENE?.style] || TONES.plain;
  function glass(x0, y0, x1, y1) { // a straight glass wall, cut into tile-long panes so people layer right against it
    group(null);
    const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) - 1e-6);
    for (let k = 0; k < n; k++) {
      const xa = x0 + (x1 - x0) * k / n, ya = y0 + (y1 - y0) * k / n, xb = x0 + (x1 - x0) * (k + 1) / n, yb = y0 + (y1 - y0) * (k + 1) / n;
      add(x0 === x1 ? xa - 0.06 : xa, y0 === y1 ? ya - 0.06 : ya, x0 === x1 ? 0.12 : xb - xa, y0 === y1 ? 0.12 : yb - ya, WALL - 0.5, TONES.plain.glass, { op: TONES.plain.glassOp, glass: true });
    }
  }
  // lounge: a counter with the coffee machine, a fridge, a round table with two stools, a sofa, a plant
  group('counter', 0.4, 0.3); add(0.4, 0.3, 5, 1, 1.1, '#c49a6c'); add(1, 0.45, 0.7, 0.6, 0.7, '#55524c', { z: 1.1 });
  group('fridge', 6, 0.3); add(6, 0.3, 1.2, 1, 2.4, '#d8d8d8');
  group('table', 2.3, 3.6); add(3.2, 3.6, 1.6, 1.6, 0.8, '#d8b88f'); add(2.3, 4.1, 0.6, 0.6, 0.5, '#8a8a8a'); add(5.1, 4.1, 0.6, 0.6, 0.5, '#8a8a8a');
  group('sofa', 1, 6.4); add(1, 6.4, 4.5, 0.35, 1.2, '#7f9cc0'); add(1, 6.75, 4.5, 1, 0.6, '#8fabce', { seat: true });
  group('plant', 7.1, 7.6); add(7.1, 7.6, 0.6, 0.6, 1.3, '#6a9a5a');
  // lobby: the reception counter and a plant (the status screen and the schedule board hang on the wall: see boards)
  group('reception', 2, 13); add(2, 13, 4, 1, 1.1, '#c49a6c');
  group('plant', 7.3, 16.8); add(7.3, 16.8, 0.6, 0.6, 1.3, '#6a9a5a');
  // A seat (a desk chair, a bed, a place on the sofa): { at: where the person's feet go, z: how high, on: what it is, via: the
  // points they pass between the free floor and there (from the last one they hop on; none: they just walk up to it), lie: the
  // axis a sleeper lies along, m3: what differs for a live 3D figure }. The 2D figures have no sitting picture: they stand in
  // the seat and whatever is in front hides their legs (the desk by being drawn over them; on a sofa what is below the cushion
  // is cut off: see place), which is how a chibi sits.
  // desks: two columns of five, each with a partition behind and on its left, the chair behind the desk (people face you)
  const DESKS = Array.from({ length: DESK_COUNT }, (_, i) => {
    const x = i % 2 ? 16 : 10.6, y = 1.9 + Math.floor(i / 2) * 3.2;
    return { i, x, y, seat: { at: [x + 1.5, y + 0.95], z: 0, on: 'desk', m3: { at: [x + 1.52, y + 1.07], z: 0.22, via: [[x + 1.5, y + 0.65]] } } };
  });
  for (const d of DESKS) {
    group('desk', d.x, d.y, d.i); // every desk has its own things on it
    add(d.x - 0.1, d.y - 0.2, 3.3, 0.15, 1.5, '#a9bccd');
    add(d.x - 0.3, d.y - 0.2, 0.15, 3.0, 1.5, '#a9bccd');
    add(d.x + 1.15, d.y + 0.2, 0.7, 0.7, 0.55, '#56585c', { walk: true });
    add(d.x, d.y + 1.2, 3, 1.6, 1.0, '#c9a27a', { rid: 'desk:' + d.i });
    add(d.x + 1.05, d.y + 2.45, 0.9, 0.15, 0.7, '#2f3338', { z: 1.0, rid: 'desk:' + d.i, mon: d.i });
  }
  // rest pods: three beds behind glass (door on the side facing the desks)
  glass(22, 0, 22, 4.8); glass(22, 6.4, 22, 7);
  const BEDS = [0, 1, 2].map((j) => { // up the gap on the bed's left, then onto it, the head on the pillow by the wall
    const bx = 23.4 + j * 1.8;
    return { j, bx, at: [bx, 1.95], z: 0.5, on: 'bed', lie: 'y', via: [[bx - 0.9, 4.25], [bx - 0.9, 2.1]], m3: { at: [bx + 0.28, 1.76], z: 0.36, via: [[bx, 4.25]] } };
  });
  for (const b of BEDS) { group('bed', b.bx - 0.7, 0.4); add(b.bx - 0.7, 0.4, 1.4, 3.4, 0.5, '#efe9f7', { rid: 'dorm', seat: true }); add(b.bx - 0.7, 0.4, 1.4, 0.7, 0.68, '#ffffff', { rid: 'dorm' }); }
  // the human's office: glass on two sides (door toward the desks), a bookshelf with the handoff notes, a big desk, a sofa
  glass(22, 7, 28, 7); glass(22, 7, 22, 9); glass(22, 10.8, 22, 18);
  group('shelf', 22.5, 7.35); add(22.5, 7.35, 2.6, 0.6, 2.4, '#a6744f', { rid: 'arc', front: true });
  group('boss', 23.6, 9.4); add(25.2, 9.4, 0.9, 0.9, 0.75, '#3a3a3a', { walk: true });
  add(23.6, 10.7, 3.6, 1.8, 1.05, '#8a5a3c', { rid: 'boss' }); add(25, 12.1, 1.1, 0.15, 0.75, '#2f3338', { z: 1.05, rid: 'boss', mon: 'boss' });
  group('bsofa', 23.2, 13.7); add(23.2, 13.7, 4, 0.3, 1.1, '#c87d5e'); add(23.2, 14, 4, 1, 0.6, '#d68e70', { seat: true }); // facing you, the low table in front
  group('ctable', 24.2, 15.6); add(24.2, 15.6, 2, 1, 0.45, '#d8b88f');
  group('plant', 27.2, 7.5); add(27.2, 7.5, 0.6, 0.6, 1.3, '#6a9a5a');
  group(null);
  const BOSS_SEAT = { at: [25.65, 10.42], z: 0, on: 'desk', m3: { at: [25.56, 10.55], z: 0.26, via: [[25.58, 9.9]] } };
  // where idle people go to do something: the spot, what they do there, and what they look at
  const SPOTS = [
    { id: 'coffee', at: [1.35, 1.8], look: [1.35, 0.5], act: 'coffee' },
    { id: 'fridge', at: [6.6, 1.9], look: [6.6, 0.5], act: 'snack' },
    { id: 'stool1', at: [2.62, 4.42], z: 0.22, on: 'stool', via: [[2.4, 5.1]], look: [4, 4.4], act: 'coffee', m3: { at: [2.6, 4.4], z: 0, via: null } },
    { id: 'stool2', at: [5.42, 4.42], z: 0.22, on: 'stool', via: [[5.7, 5]], look: [4, 4.4], act: 'snack', m3: { at: [5.4, 4.4], z: 0, via: null } },
    ...[2.2, 4.3].map((x, k) => ({ id: 'sofa' + (k + 1), at: [x, 7.25], z: 0.2, on: 'sofa', via: [[x, 8.25]], look: [x, 9], act: 'read', m3: { at: [x, 7.3], z: 0.32 } })),
    { id: 'screen', at: [1.8, 12.6], look: [0, 12.6], act: '' }, // watching the lobby screen
  ];
  const SOFA_NAP = [2.2, 4.3].map((x, k) => ({ id: 'sofa' + (k + 1), at: [x, 7.25], z: 0.6, on: 'sofa', lie: 'x', via: [[x, 8.25]], m3: { at: [x, 7.3], z: 0.34 } })); // more sleepers than beds: they nap on the lounge sofa (a spot's id: the same place)
  // the lobby's wall: the status screen and the schedule board (live text on the x = 0 wall)
  const BOARDS = [
    { rid: 'lobby', cls: 'oscreen', y0: 14.8, y1: 10.8, z: 2.75, h: 1.7 },
    { rid: 'sched', cls: 'oboard', y0: 17.4, y1: 15.3, z: 2.45, h: 1.4 },
  ];

  // ---------- walking: a grid of half tiles; furniture and glass block it ----------
  const CELL = 0.5, GX = GW / CELL, GY = GD / CELL, R = 0.2;
  const ptBlocked = (cx, cy, pad = R) => cx < 0.22 || cx > GW - 0.22 || cy < 0.22 || cy > GD - 0.22
    || PIECES.some((p) => !p.walk && p.z < 1 && cx > p.x - pad && cx < p.x + p.w + pad && cy > p.y - pad && cy < p.y + p.d + pad);
  const blocked = new Uint8Array(GX * GY);
  for (let j = 0; j < GY; j++) for (let i = 0; i < GX; i++) {
    const cx = (i + 0.5) * CELL, cy = (j + 0.5) * CELL;
    blocked[j * GX + i] = ptBlocked(cx, cy, R) ? 1 : 0;
  }
  const SEATS = PIECES.filter((p) => p.seat);
  const surface = (x, y) => SEATS.find((p) => x > p.x && x < p.x + p.w && y > p.y && y < p.y + p.d)?.h || 0; // how high what's underfoot is: a sofa or a bed, else the floor
  const cellOf = (p) => [Math.max(0, Math.min(GX - 1, Math.floor(p[0] / CELL))), Math.max(0, Math.min(GY - 1, Math.floor(p[1] / CELL)))];
  const free = (i, j) => i >= 0 && j >= 0 && i < GX && j < GY && !blocked[j * GX + i];
  const centre = (i, j) => [(i + 0.5) * CELL, (j + 0.5) * CELL];
  function nearestFree([i, j]) { // a blocked cell (a sofa seat, a bed): the closest free one
    if (free(i, j)) return [i, j];
    for (let r = 1; r < 12; r++) {
      let best = null, bd = 1e9;
      for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
        if (Math.max(Math.abs(di), Math.abs(dj)) !== r || !free(i + di, j + dj)) continue;
        const d = di * di + dj * dj; if (d < bd) { bd = d; best = [i + di, j + dj]; }
      }
      if (best) return best;
    }
    return [i, j];
  }
  function clearLine(a, b) { // nothing blocks a straight walk from a to b (tile coords, anti corner-grazing)
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.12);
    for (let k = 1; k < n; k++) {
      const px = a[0] + (b[0] - a[0]) * k / n, py = a[1] + (b[1] - a[1]) * k / n;
      const [i, j] = cellOf([px, py]);
      if (!free(i, j) || ptBlocked(px, py, R * 0.92)) return false;
    }
    return true;
  }
  function findPath(from, to) { // A* over the grid (8 ways, no cutting corners), then straightened
    const [si, sj] = nearestFree(cellOf(from)), [ti, tj] = nearestFree(cellOf(to));
    const N = GX * GY, g = new Float32Array(N).fill(Infinity), par = new Int32Array(N).fill(-1), done = new Uint8Array(N);
    const s = sj * GX + si, t = tj * GX + ti, hh = (c) => Math.hypot(c % GX - ti, Math.floor(c / GX) - tj);
    const open = [[hh(s), s]]; g[s] = 0;
    while (open.length) {
      let bi = 0; for (let k = 1; k < open.length; k++) if (open[k][0] < open[bi][0]) bi = k;
      const [, c] = open.splice(bi, 1)[0];
      if (done[c]) continue; done[c] = 1;
      if (c === t) break;
      const ci = c % GX, cj = Math.floor(c / GX);
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const ni = ci + di, nj = cj + dj;
        if (!free(ni, nj) || (di && dj && (!free(ci + di, cj) || !free(ci, cj + dj)))) continue;
        const n = nj * GX + ni, ng = g[c] + (di && dj ? Math.SQRT2 : 1);
        if (ng < g[n]) { g[n] = ng; par[n] = c; open.push([ng + hh(n), n]); }
      }
    }
    const cells = [];
    if (par[t] === -1 && t !== s) cells.push(t); // no way there: just head for it
    else for (let c = t; c !== -1; c = par[c]) cells.push(c);
    cells.reverse();
    const pts = [from, ...cells.map((c) => centre(c % GX, Math.floor(c / GX))), to];
    const out = [pts[0]]; // string-pulling: skip every point a straight line can do without
    for (let k = 1; k < pts.length; k++) if (k === pts.length - 1 || !clearLine(out[out.length - 1], pts[k + 1])) out.push(pts[k]);
    return out.slice(1);
  }
  const ROAM = [[0.3, 0.3, 7.8, 9.6], [0.3, 9.5, 8.4, 17.6], [8, 0.3, 21.6, 17.6]]; // lounge, lobby, the aisles around the desks
  const crowded = (p) => [...SPOTS.map((s) => s.at), ...[...chars.values()].map((o) => o.path?.at(-1) || [o.x, o.y])] // too near to where someone stands or is going, or to where people come to do something
    .some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1);
  function randomPoint(near) { // a free spot to stroll to (near: within a few tiles of there)
    for (let n = 0; n < 60; n++) {
      const [x0, y0, x1, y1] = ROAM[Math.floor(Math.random() * ROAM.length)];
      const p = near ? [near[0] + (Math.random() - 0.5) * 8, near[1] + (Math.random() - 0.5) * 8] : [x0 + Math.random() * (x1 - x0), y0 + Math.random() * (y1 - y0)];
      if (!ROAM.some(([a, b, c, d]) => p[0] > a && p[0] < c && p[1] > b && p[1] < d)) continue;
      if (DESKS.some((d) => p[0] > d.x - 0.4 && p[0] < d.x + 3.2 && p[1] > d.y - 0.3 && p[1] < d.y + 2.9)) continue; // not into someone's chair
      const [i, j] = cellOf(p), at = centre(i, j);
      if (free(i, j) && !crowded(at)) return at;
    }
    return near ? randomPoint() : [4, 11];
  }

  // ---------- art: optional character sprite sheets (public/office-art/art.json "chars", see its README.md) ----------
  // The set comes from ?art=<folder> or localStorage 'hub.officeArt' (office-art/<folder>/art.json), else office-art/art.json.
  // The scenery has its own optional paintings: see loadScene.
  let ART = null;
  const ANIMS = ['idle', 'walk', 'work', 'sleep', 'coffee', 'read', 'snack', 'chat', 'chatcoffee', 'chatsnack'];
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
    const art = { name: m.name || dir, pixelated: !!m.pixelated, chars: {} };
    const jobs = [];
    const want = (p, use) => {
      if (typeof p !== 'string' || !p) return;
      const url = new URL(p, location.origin + dir).href;
      jobs.push(loadImg(url).then((img) => (img ? use(url, img) : console.warn('office art: cannot load', dir + p))));
    };
    for (const [k, c] of Object.entries(m.chars || {})) {
      if (typeof c?.model === 'string' && c.model) { // a live 3D figure (office3d.js): every action its own, no sheet
        const anims = Object.fromEntries(ANIMS.map((n) => [n, { r: 0, n: 1, t: 1 }]));
        art.chars[k] = { key: k, label: typeof c.label === 'string' ? c.label.slice(0, 30) : '', model: new URL(c.model, location.origin + dir).href, dw: 128, dh: 100, anims };
        continue;
      }
      const fw = +c?.frame?.[0], fh = +c?.frame?.[1];
      if (!(fw > 0 && fh > 0)) { console.warn('office art: chars.' + k + ' needs "frame": [w, h]'); continue; }
      const anims = {};
      for (const [n, a] of Object.entries(c.anims || {})) {
        if (!ANIMS.includes(n)) continue;
        const frames = Math.max(1, Math.floor(+a?.frames) || 1);
        anims[n] = { r: Math.max(0, Math.floor(+a?.row) || 0), n: frames, t: frames / Math.max(0.1, +a?.fps || 4), front: a?.view === 'front' };
      }
      anims.idle ||= Object.values(anims)[0] || { r: 0, n: 1, t: 1 };
      anims.chatcoffee ||= anims.coffee; anims.chatsnack ||= anims.snack; // chatting over a mug or a cookie: else the plain coffee / snack row
      for (const n of ANIMS) anims[n] ||= anims.idle; // a missing action shows the idle one
      const e = { key: k, label: typeof c.label === 'string' ? c.label.slice(0, 30) : '', dw: +c.size?.[0] || fw / scale, dh: +c.size?.[1] || fh / scale, anims };
      want(c.src, (u, img) => { Object.assign(e, { src: u, cols: img.naturalWidth / fw, rows: img.naturalHeight / fh }); art.chars[k] = e; });
      want(c.tint, (u) => { e.tint = u; });
      want(c.hair, (u) => { e.hair = u; });
      if (!c.tint && !c.hair) want(c.turn?.src, (u, img) => { e.turn = { src: u, n: Math.max(1, Math.min(Math.floor(+c.turn.frames) || 1, Math.round(img.naturalWidth / fw))) }; }); // the views they turn round through (a picture without colour layers)
    }
    await Promise.all(jobs);
    console.info(`office art: "${art.name}" — ${Object.keys(art.chars).length} 個小人`);
    return art;
  }
  const cu = (u) => `url('${u.replace(/'/g, '%27')}')`;
  // ---------- painted scenery: optional (public/office-art/scene/scene.json, made by art-src/scene/cut.py) ----------
  // { style: "clay" if the paintings are in the clay look (see TONES), box: [x, y, w, h] (world px the surroundings paintings cover), day, night: those paintings, edge: { day, night }: the
  //   colour round their edges, ground: { day, night: { lawn, pave, road } }: the paintings' ground colours (the plain ground drawn round
  //   it for windows wider than it), front: { day, night }: what of the paintings stands in front of the building and reaches
  //   over it on screen (the street lamps' tops), transparent elsewhere, same size and place, put over the building, floors: { <zone>|work|wall: { src, span: tiles one copy covers } }: textures that repeat,
  //   furniture: { <group>: [{ gi, src, at: [x, y], size: [w, h] }] }: a group's painting cut into a layer per piece, at: world
  //   px from where the group stands (P of its anchor) }. Paths are relative to office-art/. Whatever has no painting is
  //   drawn by the code as before. Off with localStorage 'hub.officePaint' = '0' (the office's right-click menu).
  let SCENE = null, hasPaint = false; // hasPaint: scene.json is there (switched on or not)
  const paintOff = () => { try { return localStorage.getItem('hub.officePaint') === '0'; } catch { return false; } };
  async function loadScene() {
    let m;
    try { const r = await fetch('/office-art/scene/scene.json', { cache: 'no-cache' }); hasPaint = r.ok; if (!r.ok || paintOff()) return null; m = await r.json(); }
    catch (e) { console.warn('office scene: scene.json', e.message); return null; }
    const url = (p) => (typeof p === 'string' && p ? new URL(p, location.origin + '/office-art/').href : null);
    const nums = (a, n) => Array.isArray(a) && a.length === n && a.every((v) => Number.isFinite(+v)) ? a.map(Number) : null;
    const hex = (c) => (/^#[0-9a-f]{6}$/i.test(c) ? c : null);
    const s = { style: m.style === 'clay' ? 'clay' : '', box: nums(m.box, 4) || ENV_BOX, day: url(m.day), night: url(m.night), edge: { day: hex(m.edge?.day), night: hex(m.edge?.night) }, floors: {}, furniture: {} };
    s.front = { day: s.day && url(m.front?.day), night: s.night && url(m.front?.night) };
    const ground = (g = {}, lawn) => ({ lawn: hex(g.lawn) || lawn, pave: hex(g.pave), road: hex(g.road) }); // the flat ground round a painting, in its colours
    s.ground = { day: ground(m.ground?.day, s.edge.day), night: ground(m.ground?.night, s.edge.night) };
    for (const [k, f] of Object.entries(m.floors || {})) if (url(f?.src) && +f.span > 0) s.floors[k] = { src: url(f.src), span: +f.span };
    for (const [g, list] of Object.entries(m.furniture || {})) {
      const ok = (Array.isArray(list) ? list : []).filter((l) => Number.isInteger(l?.gi) && url(l.src) && nums(l.at, 2) && nums(l.size, 2));
      if (ok.length) s.furniture[g] = ok.map((l) => ({ gi: l.gi, src: url(l.src), at: nums(l.at, 2), size: nums(l.size, 2) }));
    }
    console.info(`office scene: ${s.day ? '外面有畫' : '外面用程式畫'}，地板材質 ${Object.keys(s.floors).length} 種，家具 ${Object.keys(s.furniture).length} 組有畫`);
    return s;
  }
  function dimColor(hex) { // roughly what the painting's night filter (app.css: brightness .5, saturate .7) does to a colour
    const n = parseInt(hex.slice(1), 16), c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => v * 0.5);
    const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    return '#' + c.map((v) => Math.max(0, Math.min(255, Math.round(l + (v - l) * 0.7))).toString(16).padStart(2, '0')).join('');
  }
  function charArt(a) { // the look picked for this member, else their own sheet, else their type's (claude, codex, human), else the default
    if (!ART) return null;
    const c = ART.chars, pick = a.npc ? a.npc.look : L?.looks?.[a.name];
    return (pick && c[pick]) || c[a.name] || c[a.base] || (a.kind === 'human' && c.human) || c.default || null;
  }

  // ---------- who is who ----------
  const people = () => state.agents.filter((a) => a.name !== 'system' && !isSlot(a));
  const isTemp = (a) => a.kind !== 'human' && !!a.base && a.name !== a.base && a.name.startsWith(a.base + '-') && /-\d+$/.test(a.name); // claude-2, codex-3: a passing session
  // Wanderers (L.npcs): office extras with no hub member behind them, named by you. They roam, nap in a free bed and
  // pretend to work at a free desk; real members always come first. Each window plays them on its own.
  const NPC_DEFAULT = () => [{ id: 'n1', name: '小閒', look: '' }, { id: 'n2', name: '小逛', look: '' }];
  const npcSim = new Map(); // id -> { mode: 'idle' | 'work' | 'sleep', until }
  let npcSeeded = false;
  function npcs() {
    return (L?.npcs || []).map((n) => {
      let s = npcSim.get(n.id);
      if (!s) npcSim.set(n.id, (s = { mode: 'idle', until: Date.now() + 15000 + Math.random() * 30000 }));
      return { name: 'npc:' + n.id, npc: n, sim: s, online: true, base: '' }; // member names never hold ':'
    });
  }
  const everyone = () => [...people(), ...npcs()];
  function kindOf(a) {
    if (a.npc) return a.sim.mode;
    if (a.working) return 'work';
    if (a.continues?.length) return 'sleep';
    if (a.kind === 'human' && calls.has(a.name)) return 'wait'; // @-ed: a 📣 over them until they answer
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
  // The corner office is the human's: the first human the hub lists (the same in every window, so seats never flip-flop);
  // any other human gets a desk like everyone else
  const bossName = () => people().find((a) => a.kind === 'human')?.name || null;

  // ---------- seats: every member but passing sessions owns a desk (L.desks: name -> desk number), kept in the hub ----------
  const tempDesk = new Map(); // passing session -> the free desk it took while it's here (this window only)
  const bedOf = new Map(); // sleeper -> bed (or sofa) it took
  function ensureDesks() {
    if (!L) return;
    L.desks ||= {};
    const boss = bossName(), names = new Set(people().map((a) => a.name)), used = new Set();
    let changed = false;
    for (const [n, i] of Object.entries(L.desks)) { // a member who left the hub, the boss, a bad number, a taken desk: free it
      if ((state.agents.length && !names.has(n)) || n === boss || !(i >= 0 && i < DESK_COUNT) || used.has(i) || isTemp({ ...agentOf(n), name: n })) { delete L.desks[n]; changed = true; } else used.add(i);
    }
    for (const a of people()) { // new members take the first free desk, in the order the hub lists them
      if (a.name === boss || isTemp(a) || L.desks[a.name] != null) continue;
      const i = DESKS.findIndex((d) => !used.has(d.i));
      if (i < 0) break;
      L.desks[a.name] = i; used.add(i); changed = true;
    }
    if (changed) save();
  }
  function seatMap() { // desk number -> who sits there now: { name, fixed }
    const out = new Map();
    for (const [n, i] of Object.entries(L?.desks || {})) out.set(i, { name: n, fixed: true });
    const here = new Set();
    for (const a of people()) if (isTemp(a) && kindOf(a) !== 'off') here.add(a.name);
    for (const n of [...tempDesk.keys()]) if (!here.has(n) || out.has(tempDesk.get(n))) tempDesk.delete(n); // gone, or the desk got an owner
    for (const n of here) {
      if (!tempDesk.has(n)) { const d = DESKS.find((x) => !out.has(x.i) && ![...tempDesk.values()].includes(x.i)); if (d) tempDesk.set(n, d.i); }
      if (tempDesk.has(n)) out.set(tempDesk.get(n), { name: n, fixed: false });
    }
    return out;
  }
  const deskOf = (name, seats = seatMap()) => { for (const [i, s] of seats) if (s.name === name) return i; return null; };

  // ---------- where everyone wants to be ----------
  // A goal is a seat (a desk, a bed, ...) with a pose, or { roam: true } for wandering about.
  const seatFor = (art, s) => (art?.model && s.m3 ? { ...s, ...s.m3 } : s); // a live 3D figure sits a little differently
  function goals() {
    const seats = seatMap(), boss = bossName(), out = new Map();
    const list = everyone().filter((a) => kindOf(a) !== 'off').sort((a, b) => (!!a.npc - !!b.npc) || a.name.localeCompare(b.name)); // members take seats first
    const npcDesk = new Map();
    for (const a of list) if (a.npc && kindOf(a) === 'work') { // a wanderer pretending to work: a desk nobody is at
      const d = DESKS.find((x) => !seats.has(x.i) && ![...npcDesk.values()].includes(x.i));
      if (d) npcDesk.set(a.name, d.i); else a.sim.mode = 'idle';
    }
    const sleepers = list.filter((a) => kindOf(a) === 'sleep').map((a) => a.name);
    for (const n of [...bedOf.keys()]) if (!sleepers.includes(n)) bedOf.delete(n);
    const BEDLIKE = [...BEDS.map((b) => ({ id: 'bed' + b.j, seat: b })), ...SOFA_NAP.map((s) => ({ id: s.id, seat: s }))];
    for (const n of sleepers) if (!bedOf.has(n)) {
      const left = BEDLIKE.filter((x) => ![...bedOf.values()].includes(x.id)), b = left.find((x) => !useBusy.has(x.id)) || left[0];
      if (b) { bedOf.set(n, b.id); wander(useBusy.get(b.id)); } // whoever is reading there gets up
    }
    for (const a of list) {
      const k = kindOf(a), human = a.kind === 'human', di = a.npc ? npcDesk.get(a.name) : deskOf(a.name, seats);
      const seat = a.name === boss ? BOSS_SEAT : di != null ? DESKS[di].seat : null;
      if (k === 'sleep') {
        const b = BEDLIKE.find((x) => x.id === bedOf.get(a.name));
        out.set(a.name, b ? { key: b.id, seat: seatFor(charArt(a), b.seat), pose: 'sleep' } : { roam: true });
      } else if ((k === 'work' || human) && seat) out.set(a.name, { key: 'seat', seat: seatFor(charArt(a), seat), pose: 'work' }); // humans online are at their computer
      else out.set(a.name, { roam: true, desk: di }); // nothing to do (or no desk free): wander
    }
    return out;
  }

  // ---------- drawing the floor ----------
  const pts = (a) => a.map((p) => P(...p).map((v) => v.toFixed(1)).join(',')).join(' ');
  function shade(hex, f) { const n = parseInt(hex.slice(1), 16), m = (c) => Math.max(0, Math.min(255, Math.round(c * f))); return `rgb(${m(n >> 16)},${m((n >> 8) & 255)},${m(n & 255)})`; }
  const poly = (a, fill, extra = '') => `<polygon points="${pts(a)}" fill="${fill}"${extra}/>`;
  function boxSvg(p) { // the three faces you see of a box: front (+y), side (+x), top
    const { x, y, w, d, h, z, c } = p;
    return poly([[x, y + d, z], [x + w, y + d, z], [x + w, y + d, z + h], [x, y + d, z + h]], shade(c, 0.84))
      + poly([[x + w, y, z], [x + w, y + d, z], [x + w, y + d, z + h], [x + w, y, z + h]], shade(c, 0.7))
      + poly([[x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h]], c);
  }
  // A texture of the painted scenery laid on a plane: tile coords (u, v) -> world px is [OX, OY] + u * (a, b) + v * (c, d).
  // The floor: u = x, v = y. The back walls: u runs along the wall to the right, v = -z (down the wall).
  const PLANES = { floor: [T, T / 2, -T, T / 2], wallR: [T, T / 2, 0, T], wallL: [T, -T / 2, 0, T] };
  function texDefs() {
    let s = '';
    for (const [k, f] of Object.entries(SCENE?.floors || {})) for (const [pl, [a, b, c, d]] of Object.entries(PLANES)) {
      if ((k === 'wall') !== pl.startsWith('wall')) continue;
      const q = f.span / 512; // the image is drawn 512 units wide: one unit is q tiles
      s += `<pattern id="otx-${k}${k === 'wall' ? '-' + pl : ''}" patternUnits="userSpaceOnUse" width="512" height="512" patternTransform="matrix(${[a * q, b * q, c * q, d * q, OX, OY].map((v) => +v.toFixed(4)).join(' ')})">`
        + `<image href="${esc(f.src)}" width="512" height="512" preserveAspectRatio="none"/></pattern>`;
    }
    return s ? `<defs>${s}</defs>` : '';
  }
  const texFill = (k, c, id = k) => (SCENE?.floors?.[k] ? `url(#otx-${id})` : c);
  function floorInner() {
    const c = tone(), sk = c.skirting[0];
    // the plinth: the office floor stands a step above the ground outside; you see its two front edges
    let s = texDefs() + poly([[0, GD, GZ], [GW, GD, GZ], [GW, GD, 0], [0, GD, 0]], c.plinth[0]) + poly([[GW, 0, GZ], [GW, GD, GZ], [GW, GD, 0], [GW, 0, 0]], c.plinth[1]);
    s += poly([[0, 0, 0], [GW, 0, 0], [GW, GD, 0], [0, GD, 0]], texFill('work', c.floor));
    if (!SCENE?.floors?.work) { // plain floor: faint lines every two tiles
      for (let x = 2; x < GW; x += 2) s += `<line x1="${P(x, 0)[0]}" y1="${P(x, 0)[1]}" x2="${P(x, GD)[0]}" y2="${P(x, GD)[1]}" stroke="#000" stroke-opacity=".035"/>`;
      for (let y = 2; y < GD; y += 2) s += `<line x1="${P(0, y)[0]}" y1="${P(0, y)[1]}" x2="${P(GW, y)[0]}" y2="${P(GW, y)[1]}" stroke="#000" stroke-opacity=".035"/>`;
    }
    for (const z of ZONES) s += poly([[z.x, z.y, 0], [z.x + z.w, z.y, 0], [z.x + z.w, z.y + z.d, 0], [z.x, z.y + z.d, 0]], texFill(z.k, z.c));
    // the two back walls (the front ones are left out so you can see in), their tops, and the windows
    const wallR = [[0, 0, 0], [GW, 0, 0], [GW, 0, WALL], [0, 0, WALL]], wallL = [[0, 0, 0], [0, GD, 0], [0, GD, WALL], [0, 0, WALL]];
    s += poly(wallR, texFill('wall', c.walls[0], 'wall-wallR')) + poly(wallL, texFill('wall', c.walls[1], 'wall-wallL'));
    if (SCENE?.floors?.wall) s += poly(wallL, c.shadow[0], ` fill-opacity="${c.shadow[1]}"`); // the left wall is a little in shadow
    s += poly([[0, 0, sk], [GW, 0, sk], [GW, 0, 0], [0, 0, 0]], c.skirting[1]) + poly([[0, 0, sk], [0, GD, sk], [0, GD, 0], [0, 0, 0]], c.skirting[2]); // skirting
    s += poly([[-0.25, -0.25, WALL], [GW, -0.25, WALL], [GW, 0, WALL], [0, 0, WALL], [0, GD, WALL], [-0.25, GD, WALL]], c.tops[0]);
    s += poly([[GW, -0.25, WALL], [GW, 0, WALL], [GW, 0, GZ], [GW, -0.25, GZ]], c.tops[1]) + poly([[-0.25, GD, WALL], [0, GD, WALL], [0, GD, GZ], [-0.25, GD, GZ]], c.tops[2]);
    s += `<defs><linearGradient id="owin" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.sky[0]}"/><stop offset="1" stop-color="${c.sky[1]}"/></linearGradient></defs>`;
    for (const [a, b] of [[9.5, 15], [15.5, 21]]) s += windowSvg(true, a, b, 1.1, 2.7);
    s += windowSvg(false, 1.5, 5, 1.2, 2.7);
    return s;
  }
  function windowSvg(onX, a, b, z0, z1) { // a window in a back wall (the y = 0 one, else the x = 0 one): frame, sky, a glint, mullions, the sill
    const at = (u, z) => (onX ? [u, 0, z] : [0, u, z]), q = (u0, u1, za, zb) => [at(u0, za), at(u1, za), at(u1, zb), at(u0, zb)];
    const c = tone(), [fr, bar, out, top, under] = c.win;
    let s = poly(q(a - fr, b + fr, z0 - fr, z1 + fr), c.frame) + poly(q(a, b, z0, z1), 'url(#owin)', ' class="owin-glass"');
    const n = Math.max(1, Math.round((b - a) / 1.8));
    for (let k = 1; k < n; k++) { const u = a + (b - a) * k / n; s += poly(q(u - bar, u + bar, z0, z1), c.frame); }
    const g = a + (b - a) / n * 0.3;
    s += poly([at(g, z1), at(g + 0.45, z1), at(g + 0.05, z0), at(g - 0.4, z0)], '#fff', ` fill-opacity="${c.glint}"`);
    return s + poly(q(a - out, b + out, z0 - top, z0 - 0.1), c.sill[0]) + poly(q(a - out, b + out, z0 - 0.1, z0 - under), c.sill[1]);
  }

  // ---------- around the building: a park ----------
  // Flat ground (the lawn, the paths, the pond) and whatever stands behind the back walls go under the building; what
  // stands in front of it (trees, lamps, benches, the vending machines, the pavilion) goes over it. Nothing in front reaches
  // up over the building on screen: a thing h tiles tall stands at y >= GD + h in front, or x >= GW + h to the right.
  // The pavilion and the vending machines are named here so something can happen there later.
  const ENV = [-1700, -1000, 5700, 3600]; // the part of the world (px) the surroundings are drawn for: x, y, w, h
  const ENV_BOX = [-640, -291, 3584, 2016]; // what the surroundings paintings cover (scene.json's box says, else this)
  const TREES = [[-3.2, 2.5, 1.15], [-3.6, 8.6, 1], [-3, 14.2, 1.25], [-6, -2, 1.2], [4.5, -3.2, 1.1], [11.2, -3.6, 1.3], [18.6, -3.1, 1], [25.2, -3.4, 1.2],
    [33.4, -2.4, 1.1], [34, 3, 1.2], [35.6, 9.4, 1], [34.2, 15.8, 1.3], [36.5, 20.5, 1.1], [-6.4, 25.6, 1.1], [0.6, 27.2, 1.25], [-2.6, 31, 1.1],
    [3.4, 32.2, 1], [9.4, 35, 1.2], [19.4, 33, 1.3], [24.6, 30, 1.1], [28.8, 26.6, 1.2], [33.2, 25, 1]]; // x, y, size
  const LAMPS = [[-1.2, 21.9], [9.9, 21.7], [16.6, 22.4], [24.6, 23.6], [31.6, 4], [31.6, 13], [13.4, 31.8]];
  const PLANTERS = [[10.6, 18.5, 3.2, 0.6], [15.6, 18.5, 3.2, 0.6], [20.6, 18.5, 3.2, 0.6], [28.5, 2, 0.6, 3.6], [28.5, 12.5, 0.6, 3.6]]; // x, y, w, d
  const POND = { x: 10.6, y: 26.6, rx: 4.6, ry: 3 }; // an oval, a little uneven
  const PAVILION = { x: 14.8, y: 25.1, w: 3, d: 3, h: 3.7 }; // a wooden pavilion standing half over the pond's east end
  const VENDING = [{ x: 6.3, y: 20, c: '#d65a4f' }, { x: 7.35, y: 20, c: '#4d82c4' }]; // 0.95 x 0.7 tiles, 1.9 tall, facing +y
  const BENCHES = [[10.4, 21, 'y'], [-6.2, 21.4, 'y'], [31.2, 7.6, 'x']]; // x, y, which way you face sitting on it
  const FLOWERS = [[33.2, 21.2, 1.4]]; // a round flower bed: x, y, radius
  const PLAZA = [2.2, 18.45, 9.4, 22.2]; // paved, in front of the door: x0, y0, x1, y1
  const PATHS = [ // in tiles: an svg path and its width
    ['M4 18.4 C4 21 4.6 22.4 6.4 23.3', 1.5], // from the door down to the pond
    [`M${10.6 - 6.4} 26.6 A6.4 4.4 0 1 0 ${10.6 + 6.4} 26.6 A6.4 4.4 0 1 0 ${10.6 - 6.4} 26.6`, 1.3], // round the pond
    ['M17.8 26.6 C21.4 26.6 25.6 25 30.2 21.2', 1.4], // from the pavilion to the side of the building
    ['M30.2 -4 L30.2 21.2', 1.5], // along the building's right side
    ['M3 20.8 C1 21 -1.2 21.6 -3.4 22.2 S-9 23.4 -15 23.6', 1.2], // past a bench and a lamp, off to the left
  ];
  const area = (x0, y0, x1, y1, c, z = GZ, extra = '') => poly([[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], c, extra);
  const flat = (inner, z = GZ) => `<g transform="matrix(${T} ${T / 2} ${-T} ${T / 2} ${OX} ${OY - z * T})">${inner}</g>`; // draw on the ground in tiles
  const FAR = 70; // how far the lawn goes, in tiles
  function treeSvg([x, y, s], shadow = true) {
    const [gx, gy] = P(x, y, GZ), [cx, cy] = P(x, y, GZ + 1.25 * s + 0.8 * s), r = 50 * s;
    return (shadow ? `<ellipse cx="${gx}" cy="${gy}" rx="${56 * s}" ry="${28 * s}" fill="#2c3a22" fill-opacity=".16"/>` : '')
      + boxSvg({ x: x - 0.14, y: y - 0.14, w: 0.28, d: 0.28, h: 1.3 * s, z: GZ, c: '#8b6b4d' })
      + `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#6f9f5c"/><circle cx="${cx - r * 0.22}" cy="${cy - r * 0.26}" r="${r * 0.66}" fill="#8cbc74"/>`;
  }
  function lampSvg([x, y]) { // a park lamp: a dark post and a lantern
    const [hx, hy] = P(x, y, GZ + 2.45);
    return boxSvg({ x: x - 0.06, y: y - 0.06, w: 0.12, d: 0.12, h: 2.2, z: GZ, c: '#4f5359' }) + boxSvg({ x: x - 0.16, y: y - 0.16, w: 0.32, d: 0.32, h: 0.34, z: GZ + 2.2, c: '#f3e6b8' })
      + boxSvg({ x: x - 0.2, y: y - 0.2, w: 0.4, d: 0.4, h: 0.06, z: GZ + 2.54, c: '#43474d' })
      + `<circle class="oglow" cx="${hx}" cy="${hy + 16}" r="70" fill="url(#oglow)"/><circle cx="${hx}" cy="${hy + 9}" r="5" fill="#fff4cc"/>`;
  }
  function planterSvg([x, y, w, d]) {
    let s = boxSvg({ x, y, w, d, h: 0.42, z: GZ, c: '#b49c80' }) + area(x + 0.06, y + 0.06, x + w - 0.06, y + d - 0.06, '#7fae66', GZ + 0.43);
    for (let i = 0.35; i < Math.max(w, d) - 0.2; i += 0.55) { const [fx, fy] = P(w > d ? x + i : x + w / 2, w > d ? y + d / 2 : y + i, GZ + 0.5); s += `<circle cx="${fx}" cy="${fy}" r="5" fill="${['#f2b6c6', '#fff1a8', '#f7c9a0'][Math.round(i * 2) % 3]}"/>`; }
    return s;
  }
  function benchSvg([x, y, face]) { // a wooden park bench: the seat, and the backrest on the side you don't face
    const c = '#b07a4f';
    if (face === 'x') return boxSvg({ x, y, w: 0.1, d: 1.4, h: 0.85, z: GZ, c }) + boxSvg({ x: x + 0.1, y, w: 0.45, d: 1.4, h: 0.42, z: GZ, c });
    return boxSvg({ x, y, w: 1.4, d: 0.1, h: 0.85, z: GZ, c }) + boxSvg({ x, y: y + 0.1, w: 1.4, d: 0.45, h: 0.42, z: GZ, c });
  }
  function vendingSvg({ x, y, c }) { // a drinks machine: its front (toward +y) a lit window of bottles, the slot below
    const w = 0.95, d = 0.7, h = 1.9, fy = y + d, q = (x0, x1, z0, z1, f) => poly([[x0, fy, z0], [x1, fy, z0], [x1, fy, z1], [x0, fy, z1]], f);
    let s = boxSvg({ x, y, w, d, h, z: GZ, c }) + q(x + 0.08, x + w - 0.08, GZ + 0.85, GZ + 1.7, '#eef6fb');
    for (let r = 0; r < 3; r++) for (let k = 0; k < 5; k++) {
      const bx = x + 0.13 + k * 0.15, bz = GZ + 0.92 + r * 0.27;
      s += q(bx, bx + 0.09, bz, bz + 0.17, ['#e0574c', '#f2b13c', '#5aa469', '#4b86c9', '#f4f1e8'][(k + r * 2) % 5]);
    }
    return s + q(x + 0.08, x + w - 0.08, GZ + 1.74, GZ + 1.84, '#fff4cc') + q(x + 0.62, x + 0.8, GZ + 0.55, GZ + 0.75, '#3a3f47') + q(x + 0.12, x + w - 0.12, GZ + 0.12, GZ + 0.32, '#2b2f36');
  }
  function pavilionSvg({ x, y, w, d, h }) { // a wooden deck, four posts, benches along two sides, a shingled pyramid roof
    const z = GZ, post = '#8a5a3a', o = 0.35, top = z + 2.55, A = [x + w / 2, y + d / 2, z + h];
    const B = [[x - o, y - o, top], [x + w + o, y - o, top], [x + w + o, y + d + o, top], [x - o, y + d + o, top]];
    const posts = [[x + 0.15, y + 0.15], [x + w - 0.33, y + 0.15], [x + 0.15, y + d - 0.33], [x + w - 0.33, y + d - 0.33]].map(([px, py]) => ({ x: px, y: py, w: 0.18, d: 0.18, h: 2.3, z: z + 0.25, c: post }));
    let s = boxSvg({ x, y, w, d, h: 0.25, z, c: '#c39a6b' });
    s += boxSvg(posts[0]) + boxSvg(posts[1]) + boxSvg(posts[2]);
    s += boxSvg({ x: x + 0.3, y: y + 0.3, w: w - 0.6, d: 0.35, h: 0.42, z: z + 0.25, c: '#a8774c' }) + boxSvg({ x: x + 0.3, y: y + 0.65, w: 0.35, d: d - 0.95, h: 0.42, z: z + 0.25, c: '#a8774c' });
    s += boxSvg(posts[3]);
    s += poly([B[0], B[1], A], shade('#7a5444', 1.12)) + poly([B[0], B[3], A], shade('#7a5444', 1.05)); // the far slopes
    s += poly([B[3], B[2], A], shade('#7a5444', 0.9)) + poly([B[1], B[2], A], shade('#7a5444', 0.76)); // the near ones
    const [ax, ay] = P(...A);
    return s + `<circle cx="${ax}" cy="${ay - 4}" r="5" fill="#c9a24a"/>`;
  }
  function pondInner() { // in tiles (inside flat()): the water, a darker deep middle, a stone rim, lily pads
    const pt = (k, f = 1) => { const t = (k / 64) * 2 * Math.PI, r = f * (1 + 0.06 * Math.sin(3 * t + 1) + 0.04 * Math.sin(5 * t + 2));
      return `${(POND.x + POND.rx * r * Math.cos(t)).toFixed(3)},${(POND.y + POND.ry * r * Math.sin(t)).toFixed(3)}`; };
    const ring = (f) => Array.from({ length: 64 }, (_, k) => pt(k, f)).join(' ');
    let s = `<polygon points="${ring(1.06)}" fill="#cfc6b2"/><polygon points="${ring(1)}" fill="#8ccbdc"/><polygon points="${ring(0.6)}" fill="#74b6cc"/>`;
    for (const [dx, dy, r] of [[-2.6, 0.9, 0.36], [-2.1, 1.4, 0.26], [1.8, -1.5, 0.32], [2.4, 1.2, 0.3], [-0.6, -1.9, 0.24]])
      s += `<circle cx="${POND.x + dx}" cy="${POND.y + dy}" r="${r}" fill="#79ad5e"/>`;
    return s;
  }
  function pathsInner(edge, fill, paving = '#ddd3c2') { // in tiles: the paths (a darker kerb under each) and the paved plaza by the door
    const [x0, y0, x1, y1] = PLAZA;
    let s = `<rect x="${x0 - 0.08}" y="${y0}" width="${x1 - x0 + 0.16}" height="${y1 - y0 + 0.08}" rx="1.2" fill="${edge}"/>`;
    for (const [d, w] of PATHS) s += `<path d="${d}" fill="none" stroke="${edge}" stroke-width="${w + 0.16}" stroke-linecap="round"/>`;
    for (const [d, w] of PATHS) s += `<path d="${d}" fill="none" stroke="${fill}" stroke-width="${w}" stroke-linecap="round"/>`;
    return s + `<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" rx="1.1" fill="${paving}"/>`;
  }
  const isBack = (t) => t[1] < GD && (t[0] < 0 || t[1] < 0); // a tree behind the back walls: under the building
  // The flat part: the lawn, the paths and the plaza, the pond, the flower bed's soil, the step to the door. paint (for the art
  // tools): fills to use instead of the plain colours (lawn, path, kerb, plaza: e.g. url(#…) of patterns in tiles, given in
  // defs), and pond: false to leave the pond out (painted on its own).
  function parkGround(paint = {}) {
    const { lawn = '#cfe0b3', path = '#e6d8bd', kerb = '#cdbd9c', plaza = '#ddd3c2', defs = '', pond = true } = paint;
    return defs + flat(`<rect x="${-FAR}" y="${-FAR}" width="${2 * FAR + GW}" height="${2 * FAR + GD}" fill="${lawn}"/>`
      + pathsInner(kerb, path, plaza) + (pond ? pondInner() : '') + FLOWERS.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r + 0.12}" fill="#b49c80"/><circle cx="${x}" cy="${y}" r="${r}" fill="#7fae66"/>`).join(''))
      + boxSvg({ x: 3, y: 18, w: 2, d: 0.45, h: 0.15, z: GZ, c: '#d9d2c4' });
  }
  function flowersSvg([x, y, r]) { // a round bed: its soil rim, leafy clumps back to front, a blossom or two on each
    const [cx, cy] = P(x, y, GZ), k = Math.SQRT2 * T, C = ['#f2b6c6', '#fff1a8', '#f7c9a0', '#e98fa6', '#fbe3a1', '#ffffff'];
    const clumps = [[-0.5, -0.3], [0.4, -0.5], [0.6, 0.4], [-0.3, 0.6], [0, 0], [-0.7, 0.25], [0.15, 0.75], [0.75, -0.05], [-0.15, -0.7], [-0.6, -0.65], [0.55, 0.8]]
      .filter(([dx, dy]) => dx * dx + dy * dy < 1).sort((a, b) => a[0] + a[1] - b[0] - b[1]);
    return `<ellipse cx="${cx}" cy="${cy}" rx="${(r + 0.12) * k}" ry="${(r + 0.12) * k / 2}" fill="#b49c80"/><ellipse cx="${cx}" cy="${cy}" rx="${r * k}" ry="${r * k / 2}" fill="#7fae66"/>`
      + clumps.map(([dx, dy], i) => {
        const [fx, fy] = P(x + dx * r * 0.8, y + dy * r * 0.8, GZ + 0.2);
        return `<ellipse cx="${fx}" cy="${fy - 4}" rx="31" ry="20" fill="${i % 2 ? '#5f9a52' : '#6fae5c'}"/><circle cx="${fx - 8}" cy="${fy - 10}" r="${8 + (i % 3)}" fill="${C[i % C.length]}"/>`
          + (i % 3 ? `<circle cx="${fx + 11}" cy="${fy - 4}" r="7" fill="${C[(i + 2) % C.length]}"/>` : '');
      }).join('');
  }
  // Everything standing in the park, back to front: what it is (kind; things of one kind look alike), where it stands, its
  // size (trees), whether it is behind the building (back), and its svg (shadow: the trees' round shadows on the ground).
  function parkThings(shadow = true) {
    const V = VENDING[0], last = VENDING[VENDING.length - 1];
    return [
      ...TREES.map((t, i) => ({ kind: 'tree', i, at: [t[0], t[1]], s: t[2], back: isBack(t), d: t[0] + t[1], svg: treeSvg(t, shadow) })),
      ...LAMPS.map((l) => ({ kind: 'lamp', at: l, d: l[0] + l[1], svg: lampSvg(l) })),
      ...PLANTERS.map((p) => ({ kind: p[2] > p[3] ? 'planter-x' : 'planter-y', at: [p[0], p[1]], d: p[0] + p[1] + (p[2] + p[3]) / 2, svg: planterSvg(p) })),
      ...BENCHES.map((b) => ({ kind: 'bench-' + b[2], at: [b[0], b[1]], d: b[0] + b[1] + 0.9, svg: benchSvg(b) })),
      { kind: 'vending', at: [V.x, V.y], d: V.x + V.y + 0.8, svg: VENDING.map(vendingSvg).join(''), foot: [V.x, V.y, last.x + 0.95 - V.x, 0.7] },
      { kind: 'pavilion', at: [PAVILION.x, PAVILION.y], d: PAVILION.x + PAVILION.y + 3, svg: pavilionSvg(PAVILION), foot: [PAVILION.x, PAVILION.y, PAVILION.w, PAVILION.d] },
      ...FLOWERS.map((f) => ({ kind: 'flowers', at: [f[0], f[1]], d: f[0] + f[1], svg: flowersSvg(f) })),
    ].sort((p, q) => p.d - q.d);
  }
  function envBackInner() {
    return GLOW_DEF + parkGround() + parkThings().filter((t) => t.back).map((t) => t.svg).join(''); // trees behind the back walls: their crowns show over the top
  }
  function envFrontInner() { // everything standing in front of the building
    return parkThings().filter((t) => !t.back).map((t) => t.svg).join('');
  }
  function groundInner({ lawn } = {}) { // under the painted surroundings (seen only past its edge): plain lawn
    return area(-FAR, -FAR, FAR + GW, FAR + GD, lawn || '#cfe0b3');
  }
  const GLOW_DEF = '<defs><radialGradient id="oglow"><stop offset="0" stop-color="#ffe7a3" stop-opacity=".75"/><stop offset="1" stop-color="#ffe7a3" stop-opacity="0"/></radialGradient></defs>';
  function glowInner(ground) { // over the painted surroundings: only the street lamps' light (seen at night), round the head and,
    // unless the night painting has its own pools of light, on the ground
    return GLOW_DEF + LAMPS.map(([x, y]) => {
      const [hx, hy] = P(x, y, GZ + 2.45), [gx, gy] = P(x, y, GZ);
      return (ground ? `<ellipse class="oglow" cx="${gx}" cy="${gy}" rx="105" ry="52" fill="url(#oglow)"/>` : '') + `<circle class="oglow" cx="${hx}" cy="${hy + 14}" r="58" fill="url(#oglow)"/>`;
    }).join('');
  }
  const layersOf = (p) => p.g && ((p.v != null && SCENE?.furniture?.[`${p.g}~${p.v}`]) || SCENE?.furniture?.[p.g]); // the painting of the group it belongs to
  function pieceInner(p) { // a piece of furniture: its layer of the group's painting, else a box drawn by the code
    const art = layersOf(p);
    if (!art) return boxSvg(p);
    const l = art.find((x) => x.gi === p.gi), [ax, ay] = P(p.a[0], p.a[1]);
    return (l ? `<image href="${esc(l.src)}" x="${(ax + l.at[0]).toFixed(2)}" y="${(ay + l.at[1]).toFixed(2)}" width="${l.size[0]}" height="${l.size[1]}" preserveAspectRatio="none"/>` : '')
      + (p.rid ? `<g class="hit">${boxSvg(p)}</g>` : ''); // the box, unseen: still what you click
  }
  const svgAt = (cls, [x, y, w, h], inner, style = '') => `<svg class="${cls}" width="${w}" height="${h}" viewBox="${x} ${y} ${w} ${h}" style="left:${x}px;top:${y}px${style}">${inner}</svg>`;
  function buildScene() {
    const S = SCENE, root = $root(), [bx, by, bw, bh] = S?.box || [], { glass, glassOp } = tone();
    for (const p of PIECES) if (p.glass) { p.c = glass; p.op = glassOp; }
    root.classList.toggle('clay', S?.style === 'clay');
    const painting = (src, cls) => `<div class="opaint${cls}" style="left:${bx}px;top:${by}px;width:${bw}px;height:${bh}px;background-image:${cu(src)}"></div>`;
    let h = !S?.day ? svgAt('oenv', ENV, envBackInner()) : svgAt('oenv ground', ENV, groundInner(S.ground.day)) + painting(S.day, '')
      + (S.night ? svgAt('oenv ground night', ENV, groundInner(S.ground.night)) + painting(S.night, ' night') : ''); // the night ones fade in over the day ones
    h += svgAt('ofloor', [0, 0, W, H], floorInner());
    PIECES.forEach((p, n) => {
      h += `<svg class="op${p.mon != null ? ' mon' : ''}" data-n="${n}"${p.rid ? ` data-rid="${p.rid}"` : ''}${p.mon != null ? ` data-mon="${p.mon}"` : ''} style="z-index:${pieceDepth(p)}${p.op ? `;opacity:${p.op}` : ''}">${pieceInner(p)}${p.mon != null ? `<circle class="led" cx="${P(p.x + p.w / 2, p.y + p.d, p.z + 0.12)[0]}" cy="${P(p.x + p.w / 2, p.y + p.d, p.z + 0.12)[1]}" r="2.6"/>` : ''}</svg>`;
    });
    // nameplates on the partition behind each chair (the desk fronts are hidden by the next row's partitions)
    for (const d of DESKS) { const [sx, sy] = P(d.x + 0.3, d.y - 0.04, 1.42); h += `<div class="oplate" data-rid="desk:${d.i}" data-plate="${d.i}" style="left:${sx}px;top:${sy}px;width:${2.4 * T}px;height:${0.42 * T}px;z-index:${depth(d.x + 1.5, d.y + 0.5)}"></div>`; } // on the partition, under whoever sits there
    for (const b of BOARDS) { const [sx, sy] = P(0.22, b.y0, b.z); h += `<div class="${b.cls}" data-rid="${b.rid}" style="left:${sx}px;top:${sy}px;width:${(b.y0 - b.y1) * T}px;height:${b.h * T}px;z-index:${depth(0.2, (b.y0 + b.y1) / 2)}"></div>`; }
    if (S?.front.day) h += painting(S.front.day, S.front.night ? ' front dayonly' : ' front'); // the lamps' tops, over the building
    if (S?.front.night) h += painting(S.front.night, ' front night');
    h += S?.day ? svgAt('oenv front glow', ENV, glowInner(!S.night)) : svgAt('oenv front', ENV, envFrontInner());
    scene.innerHTML = h;
    // round the paintings: their edge colour (the night one dimmed like the rest, unless there is a night painting)
    root.classList.toggle('painted', !!S?.day);
    const day = S?.day && (S.edge.day || '#9bba6a');
    if (day) { root.style.setProperty('--paint-edge', day); root.style.setProperty('--paint-edge-night', (S.night && S.edge.night) || dimColor(day)); }
    else { root.style.removeProperty('--paint-edge'); root.style.removeProperty('--paint-edge-night'); }
    orderPieces();
    sortLayers();
  }

  // ---------- who is drawn over what ----------
  // Furniture: boxes. One goes behind another when some axis (x, y or height) has it wholly on the far side. That is worked out
  // once: ORDER is the pieces in drawing order, each with the later ones that have to stay over it (after).
  // People: upright cards standing on a point. In front of a box once past its near side (+x or +y), behind it while short of
  // its far side; round a corner of it (past one, short of the other) whichever stands nearer. sortLayers slots them in, and
  // moves a piece only when someone has to go between two.
  let ORDER = [];
  const meet = (a, b) => a.sx0 < b.sx1 && b.sx0 < a.sx1 && a.sy0 < b.sy1 && b.sy0 < a.sy1; // on screen
  function drain(after, wait, key) { // an order that respects every "after", taking the smallest key where it has the choice
    const out = [], todo = new Set(key.keys());
    while (todo.size) {
      let best = -1, any = -1;
      for (const i of todo) {
        if (any < 0 || key[i] < key[any]) any = i;
        if (wait[i] <= 0 && (best < 0 || key[i] < key[best])) best = i;
      }
      if (best < 0) best = any; // they go round in a ring: break it at the farthest
      todo.delete(best); out.push(best);
      for (const j of after[best]) wait[j]--;
    }
    return out;
  }
  function orderPieces() {
    const list = [], E = 0.015;
    const put = (el, x0, x1, y0, y1, z0, z1, o) => list.push({ el, x0, x1, y0, y1, z0, z1, iso: (x0 + x1 + y0 + y1) / 2 + z0 * 0.01,
      sx0: P(x0, y1)[0], sx1: P(x1, y0)[0], sy0: P(x0, y0, z1)[1], sy1: P(x1, y1, z0)[1], ...o });
    for (const el of scene.querySelectorAll('.op[data-n]')) {
      const p = PIECES[+el.dataset.n], l = layersOf(p)?.find((x) => x.gi === p.gi), o = { p };
      if (l) { const [ax, ay] = P(...p.a); Object.assign(o, { sx0: ax + l.at[0], sx1: ax + l.at[0] + l.size[0], sy0: ay + l.at[1], sy1: ay + l.at[1] + l.size[1] }); } // as far as it is painted
      put(el, p.x, p.x + p.w, p.y, p.y + p.d, p.z, p.z + p.h, o);
    }
    for (const d of DESKS) put(scene.querySelector(`.oplate[data-plate="${d.i}"]`), d.x + 0.3, d.x + 2.7, d.y - 0.045, d.y - 0.02, 1, 1.42);
    for (const b of BOARDS) put(scene.querySelector('.' + b.cls), 0, 0.08, b.y1, b.y0, b.z - b.h, b.z);
    const far = (a, b) => a.x1 <= b.x0 + E || a.y1 <= b.y0 + E || a.z1 <= b.z0 + E;
    const after = list.map(() => []), wait = new Int32Array(list.length), rank = [];
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j], ab = far(a, b);
      if (ab === far(b, a) || !meet(a, b)) continue;
      const [lo, hi] = ab ? [i, j] : [j, i];
      after[lo].push(hi); wait[hi]++;
    }
    const seq = drain(after, wait, list.map((n) => n.iso));
    seq.forEach((i, r) => { rank[i] = r; });
    ORDER = seq.map((i) => ({ ...list[i], after: after[i].map((j) => rank[j]) }));
  }
  function overPiece(st, q, b) { // 1: this person is drawn over the piece, -1: under it, 0: either way (they don't meet on screen)
    if (!meet(q, b)) return 0;
    if (st.art?.model && st.onSeat === 'desk' && b.p?.rid && b.p.mon == null && st.x > b.x0 && st.x < b.x1 && st.y < b.y0 && b.y0 - st.y < 0.85) return 1; // a 3D figure at its desk: office3d.js cuts it off along the desk's edge itself, its hands on the keyboard
    if (st.hop && st.z > b.z1 - 0.1 && st.x > b.x0 - 0.3 && st.x < b.x1 + 0.3 && st.y > b.y0 - 0.3 && st.y < b.y1 + 0.3) return 1; // hopping on or off it: already higher than its top
    const near = st.x >= b.x1 || st.y >= b.y1, far = st.x <= b.x0 || st.y <= b.y0;
    if (!near || !far) return far ? -1 : 1; // neither: standing in it (a stool, the bed they lie on)
    const right = st.x >= b.x1, gap = right ? st.x - st.y - b.x1 + b.y0 : b.x0 - b.y1 - st.x + st.y; // how far past the corner's edge on screen, in tiles
    return gap * T > 30 ? 0 : st.x + st.y >= (right ? b.x1 + b.y0 : b.x0 + b.y1) ? 1 : -1;
  }
  function sortLayers() {
    const M = ORDER.length, who = [...chars.values()];
    if (!M) return;
    const after = ORDER.map((n) => n.after), wait = new Int32Array(M + who.length), key = ORDER.map((n, i) => i);
    for (const n of ORDER) for (const j of n.after) wait[j]++;
    const add = (lo, hi) => { if (lo < M && after[lo] === ORDER[lo].after) after[lo] = after[lo].slice(); after[lo].push(hi); wait[hi]++; };
    const body = who.map((st) => {
      const [sx, sy] = P(st.x, st.y, st.z || 0), w = st.art?.model ? 44 : st.lie ? 48 : 32, h = st.art?.model ? 110 : st.lie ? 64 : 92;
      return { sx0: sx - w, sx1: sx + w, sy0: sy - h, sy1: sy + (st.lie ? 24 : 4) };
    });
    who.forEach((st, k) => {
      let last = -1; // the last piece in the order they stand in front of
      after.push([]);
      for (let j = 0; j < M; j++) { const c = overPiece(st, body[k], ORDER[j]); if (c > 0) { add(j, M + k); last = j; } else if (c < 0) add(M + k, j); }
      key.push(last + 0.5);
      for (let o = 0; o < k; o++) if (meet(body[o], body[k])) { const nearer = st.x + st.y >= who[o].x + who[o].y; add(M + (nearer ? o : k), M + (nearer ? k : o)); }
    });
    let z = 20, n = 0;
    for (const i of drain(after, wait, key)) {
      const o = i < M ? ORDER[i] : who[i - M], v = i < M ? (n = 0, z += 20) : z + Math.min(++n, 19);
      if (o.z_ === v) continue;
      o.z_ = v;
      if (i < M) o.el.style.zIndex = v; else o.el.style.setProperty('--z', v); // a person's picture, shadow and name tag each take their own level from it (office.css)
    }
  }
  // The whole still picture (surroundings, building, furniture; no people, nameplates or labels) as one svg: the
  // drawing a painter works over. box: the part of the world (px) to draw, [x, y, w, h]; size: the image's pixel width.
  // standing: false leaves out everything standing outside (the ground alone, with the lot), for painting the ground by itself
  function sceneSvg({ box = ENV_BOX, size = box[2], building = true, standing = true, paint } = {}) {
    const [x, y, w, h] = box, k = size / w;
    if (!building) { // the surroundings alone: where the building goes is left as a plain beige lot
      const lot = poly([[-0.4, -0.4, GZ], [GW + 0.2, -0.4, GZ], [GW + 0.2, GD + 0.2, GZ], [-0.4, GD + 0.2, GZ]], '#e9dfcf');
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(size)}" height="${Math.round(h * k)}" viewBox="${x} ${y} ${w} ${h}">`
        + `<style>.oglow { display: none; }</style><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#cfe0b3"/>${standing ? envBackInner() : parkGround(paint)}${lot}${standing ? envFrontInner() : ''}</svg>`;
    }
    const parts = PIECES.map((p) => ({ d: pieceDepth(p), s: `<g${p.op ? ` opacity="${p.op}"` : ''}>${boxSvg(p)}</g>` }));
    for (const b of BOARDS) { // the lobby screen and the schedule board: plain panels on the wall (the page writes on them)
      const q = [[0.04, b.y0, b.z], [0.04, b.y1, b.z], [0.04, b.y1, b.z - b.h], [0.04, b.y0, b.z - b.h]];
      parts.push({ d: depth(0.2, (b.y0 + b.y1) / 2), s: poly(q, b.cls === 'oscreen' ? '#2a2f37' : '#f3eee2', ` stroke="${b.cls === 'oscreen' ? '#3a3f47' : '#b08a62'}" stroke-width="6"`) });
    }
    parts.sort((a, b) => a.d - b.d);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(size)}" height="${Math.round(h * k)}" viewBox="${x} ${y} ${w} ${h}">`
      + `<style>.oglow { display: none; }</style><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#cfe0b3"/>${envBackInner()}${floorInner()}${parts.map((p) => p.s).join('')}${envFrontInner()}</svg>`;
  }
  const hm = (t) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  function whenText(t) { // a next run: "09:00" today, "明天 09:00", else "11/27 09:00"
    const d = new Date(t), day = (x) => new Date(x).setHours(0, 0, 0, 0), dd = Math.round((day(t) - day(Date.now())) / 864e5);
    return dd <= 0 ? hm(t) : dd === 1 ? `明天 ${hm(t)}` : `${d.getMonth() + 1}/${d.getDate()} ${hm(t)}`;
  }
  const nextRuns = () => SCHED.filter((s) => s.enabled && s.next_run).sort((a, b) => a.next_run - b.next_run);
  function updateScene() { // the parts that change: nameplates, screens on/off, the lobby screen, the schedule board
    const seats = seatMap(), byName = new Map(everyone().map((a) => [a.name, a]));
    for (const el of scene.querySelectorAll('[data-plate]')) {
      const s = seats.get(+el.dataset.plate), a = s && byName.get(s.name);
      el.textContent = s ? s.name : '空位';
      el.className = `oplate${s ? '' : ' free'}${s && !s.fixed ? ' temp' : ''}${a && kindOf(a) === 'off' ? ' off' : ''}${s?.name === me ? ' me' : ''}${dragFrom === +el.dataset.plate ? ' from' : ''}${flashPlate.i === +el.dataset.plate && flashPlate.until > Date.now() ? ' found' : ''}`;
      if (s) el.style.setProperty('--c', color(s.name)); else el.style.removeProperty('--c');
    }
    const boss = bossName();
    for (const el of scene.querySelectorAll('[data-mon]')) {
      const m = el.dataset.mon, s = m === 'boss' ? (boss && { name: boss }) : seats.get(+m), a = s && byName.get(s.name);
      el.classList.toggle('on', !!a && (kindOf(a) === 'work' || (a.kind === 'human' && kindOf(a) !== 'off')));
    }
    const all = people(), line = all.find((a) => a.working);
    const stat = (v, label) => `<div><b>${v}</b><span>${label}</span></div>`;
    const scr = scene.querySelector('.oscreen');
    if (scr) scr.innerHTML = `<div class="sc-s">${stat(all.filter((a) => a.online).length, '在線')}${stat(all.filter((a) => a.working).length, '工作中')}${stat(all.filter((a) => !a.working && a.continues?.length).length, '等額度')}</div>`
      + `<div class="sc-l">${line ? `▸ ${esc(line.name)} 正在處理 #${esc(line.working.channel)}` : '▸ 大家都在休息'}</div>`;
    const bd = scene.querySelector('.oboard');
    if (bd) {
      const list = nextRuns();
      bd.innerHTML = `<div class="sb-h">⏰ 排程</div>` + (list.length ? `<ol>${list.slice(0, 3).map((s) => `<li><time>${whenText(s.next_run)}</time>${esc(s.name)}</li>`).join('')}</ol>` : '<div class="none">還沒有排程</div>');
    }
  }

  // ---------- people: one element each, kept between redraws so walking and animations keep going ----------
  // Positions are tiles (x, y, z above the floor); the element sits on the feet (a sprite's frame bottom is its feet,
  // or the mattress when sleeping).
  const chars = new Map(); // name -> { name, el, tag, x, y, z, pose, act, left, view, aim, from, turnAt, pace, onSeat, lie, off, hop, up, goal, gen, timer, path, arrive, leaving }
  let scene = null, layer = null;
  const SPEED = 2.2, HOP = 0.42; // tiles per second; seconds a hop onto or off a seat takes
  function place(st, deferSort = false) {
    const z = st.z || 0, [sx, sy] = P(st.x, st.y, z), s = st.el.style, under = surface(st.x, st.y), up = z - under;
    s.left = sx.toFixed(1) + 'px'; s.top = sy.toFixed(1) + 'px';
    if (st.up !== up) { st.up = up; s.setProperty('--up', (up * T).toFixed(1) + 'px'); } // above what is underfoot (in a hop); below 0: this deep in the cushion
    if (st.under !== under) st.under = under;
    st.el.classList.toggle('sunk', up < -0.01); st.el.classList.toggle('raised', under > 0);
    if (!deferSort) sortLayers();
  }
  const wayOff = (via) => [...via].reverse().map((q, k) => (k ? q : [...q, 0])); // from a seat back to the free floor: a hop down (a point with a height), then the way they came
  function sit(st, s, pose) { // they are in this seat now
    [st.x, st.y] = s.at; st.z = s.z || 0; st.onSeat = s.on || null; st.off = s.via ? wayOff(s.via) : null;
    st.pose = pose || 'idle'; st.lie = pose === 'sleep' && !st.art?.model ? s.lie || null : null;
    if (s.on === 'desk') st.left = !st.art?.model; // the screen is down-left of the chair
    if (st.lie) st.left = st.lie === 'y'; // the sheets' sleepers lie with the head on the left: turned round on a bed, where the pillow is on the right
  }
  let hlSet = null; // members the page picks out (a status pill, the team-list row under the mouse); everyone else fades
  // Turning round. A look with a "turn" picture has the views in between. st.view is the one that shows: 0 the front (an idle drawn
  // from the front), 1 to n that picture's frames, n + 1 three-quarter (the sheet's row of what they are doing), below 0 the same
  // ones mirrored, facing left. st.aim is the one they are turning to; tick brings up the ones on the way, one by one. Without
  // such a picture the figure flips over like a paper doll instead (office.css).
  const TURN = 50; // ms each view shows
  const nextView = (st) => { st.view = st.view + Math.sign(st.aim - st.view) || Math.sign(st.aim); }; // from one side to the other the front is left out: the views next to it are one even step apart
  function turning(st, now) { // the next view once it is due; true while they are still turning
    if (st.turnAt == null) return false;
    st.turnAt ||= now + TURN; // begun since the last frame: paint has put up the first one
    const was = st.view;
    for (; st.view !== st.aim && now >= st.turnAt; st.turnAt += TURN) nextView(st);
    if (st.view !== was) paint(st);
    return st.turnAt != null;
  }
  function heading(st, on) { // faces the way the next stretch of their path goes; straight up or down the screen: the way they do already
    const [tx, ty] = st.path[0], dx = tx - st.x, dy = ty - st.y, d = Math.hypot(dx, dy), was = st.face;
    if (st.hop || d < 1e-3) return;
    st.face = [dx / d, dy / d];
    st.pace = on && was ? Math.max(0, was[0] * dx + was[1] * dy) / d / 2 : 0; // how fast they walk on while they turn: the sharper the bend, the slower; setting out, they turn first
    if (Math.abs(dx - dy) > 0.12 * d && st.left !== (dx - dy < 0)) { st.left = dx - dy < 0; paint(st); }
  }
  function paint(st, a) {
    const hop = !!st.hop || st.path?.[0]?.[2] != null; // in a hop, or about to
    const pose = hop ? 'idle' : st.path?.length ? 'walk' : st.pose || 'idle', turn = st.art?.turn;
    let left = st.left, mid = false;
    if (turn) {
      if (st.turnAt === 0) { st.view = st.from; st.turnAt = null; } // begun since the last frame: what they do has changed again before it showed
      const front = pose === 'sleep' || (!hop && st.art.anims[st.act || pose].front);
      st.aim = front ? 0 : (hop ? turn.n : turn.n + 1) * (left ? -1 : 1); // (they hop standing half turned that way)
      if (st.view == null || pose === 'sleep') st.view = st.aim; // nobody turns lying down
      if (st.view !== st.aim && st.turnAt == null) { st.from = st.view; nextView(st); st.turnAt = 0; } // a turn begins
      if (st.view === st.aim) st.turnAt = null;
      if (st.view) left = st.view < 0;
      mid = st.view !== 0 && Math.abs(st.view) <= turn.n;
      if (mid) st.el.style.setProperty('--tf', Math.abs(st.view) - 1);
    } else st.view = st.turnAt = null;
    st.el.className = `bchar ${pose}${st.art ? ' bart' : ''}${st.art?.model ? ' m3d' : ''}${turn ? ' turns' : ''}${mid ? ' mid' : ''}${st.name === me ? ' me' : ''}${st.act ? ` act-${st.act}${!st.art || st.art.anims[st.act] === st.art.anims.idle ? ' prop' : ''}` : ''}${left ? ' left' : ''}${st.lie && pose === 'sleep' ? ' lie-' + st.lie : ''}${st.up < -0.01 ? ' sunk' : ''}${st.under > 0 ? ' raised' : ''}${hlSet ? (hlSet.has(st.name) ? ' hl' : ' dimmed') : ''}${st.found > Date.now() ? ' found' : ''}`;
    if (a) st.tag.innerHTML = tagHtml(a, st);
  }
  const SIGNS = { coffee: '☕ 喝咖啡', read: '📖 看書', snack: '🍪 吃點心', chat: '💬 聊天中', chatcoffee: '☕ 一起喝咖啡', chatsnack: '🍪 一起吃點心' };
  function tagHtml(a, st) {
    const k = kindOf(a), b = bubbles.get(a.name), sleep = a.continues?.[0], act = st.act;
    const sign = a.npc ? (act ? SIGNS[act] : { work: '🎭 假裝在忙', sleep: '💤 偷懶中', idle: '🚶 閒逛中' }[k])
      : k === 'work' ? `⌨ 工作中 · #${a.working.channel} · ${mins(a.working.started)}` : k === 'sleep' ? `⏰ ${new Date(sleep.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} 繼續`
      : k === 'wait' ? `📣 有人找 · #${calls.get(a.name)?.channel || ''}` : act ? SIGNS[act] : a.status || (a.kind === 'human' ? '💻 在線' : '🚶 閒逛中');
    const sc = a.npc ? 's-npc' : k === 'work' ? 's-work' : k === 'sleep' ? 's-sleep' : k === 'wait' ? 's-call' : a.status && !act ? '' : 's-idle';
    return `${b && b.until > Date.now() ? `<span class="bub ${b.until - 8000 > Date.now() - 600 ? 'pop' : ''}">${esc(b.text)}</span>` : ''}<b>${esc(a.npc ? a.npc.name : a.name)}${a.name === me ? '（你）' : ''}</b>${sign ? `<i class="${sc}">${esc(sign.length > 26 ? sign.slice(0, 26) + '…' : sign)}</i>` : ''}`;
  }
  function figHtml(art) { // the figure itself: CSS colour blocks, or the sprite sheet (+ colour layers)
    const zz = '<div class="zz">z</div>';
    if (!art) return `<div class="head"></div><div class="body"></div><div class="legs"></div>${zz}`;
    if (art.model) return `<canvas class="b3d"></canvas>${zz}`;
    const m = (u, cls) => (u ? `<i class="bl ${cls}" style="-webkit-mask-image:${cu(u)};mask-image:${cu(u)}"></i>` : '');
    const pic = (u) => `<i class="bl" style="background-image:${cu(u)}"></i>`;
    const strip = (i, turn) => `<div class="bspr"><div class="bstrip">${i}</div>${art.turn ? `<div class="bturn">${turn(art.turn.src)}</div>` : ''}</div>`;
    // the soft shadow at the feet, the shadow the body throws (the same picture in black, laid down by the CSS), the figure
    return `<div class="bgs"></div><div class="bcs">${strip(m(art.src, 'bk'), (u) => m(u, 'bk'))}</div><div class="bfig">${strip(`${pic(art.src)}${m(art.tint, 'bt')}${m(art.hair, 'bh')}`, pic)}</div>${zz}`;
  }
  const SPRITE_VARS = ['--dw', '--dh', '--cols', '--rows', '--turn-n', ...ANIMS.flatMap((n) => [`--${n}-r`, `--${n}-n`, `--${n}-t`])];
  function setSpriteVars(el, art) {
    if (!art) { for (const v of SPRITE_VARS) el.style.removeProperty(v); return; }
    const s = (v, x) => el.style.setProperty(v, x);
    s('--dw', art.dw + 'px'); s('--dh', art.dh + 'px'); s('--cols', art.cols); s('--rows', art.rows); s('--turn-n', art.turn?.n || 1);
    for (const n of ANIMS) { const a = art.anims[n]; s(`--${n}-r`, a.r); s(`--${n}-n`, a.n); s(`--${n}-t`, a.t + 's'); }
  }
  const nap = (st, ms) => new Promise((res) => { st.timer = setTimeout(res, ms); });
  function stop(st) { st.gen++; clearTimeout(st.timer); st.path = null; st.hop = null; st.arrive = null; freeUse(st); st.act = null; if (st.meet) { st.meet.meet = null; st.meet = null; } }
  function go(st, to) { // walk to a point, or to a seat and onto it; resolves on arrival (never, if something else sends them elsewhere first)
    const s = Array.isArray(to) ? { at: to } : to;
    if (st.use !== s.id) freeUse(st); // only now is the spot they were at free for someone else
    return new Promise((res) => {
      // off: the points back to the free floor, from the seat they are on or from halfway to one (the gap beside a bed is too narrow
      // for the grid). Each point on the way off and on says what is left of it from there, for when they are sent elsewhere
      const off = st.off || [], via = s.via || [], step = (q, left) => Object.assign([...q], { off: left });
      st.path = [...off.map((q, k) => step(q, off.slice(k + 1))), ...findPath(off.at(-1) || [st.x, st.y], via[0] || s.at), ...via.map((q, k) => step(q, via.slice(0, k + 1).reverse()))];
      if (via.length) st.path.push([...s.at, s.z || 0]);
      for (let q; (q = st.path[0]) && q[2] == null && Math.hypot(q[0] - st.x, q[1] - st.y) < 1e-3; st.path.shift()) if (q.off) st.off = q.off; // there already: they turn straight to where they go from here
      st.arrive = res; st.hop = null; st.to = s; st.onSeat = null; st.pose = 'idle'; st.lie = null; st.act = null; st.facing = null;
      if (!off.length) st.z = 0;
      if (st.path.length) heading(st); else { st.path = null; st.arrive = null; sortLayers(); res(); }
      paint(st);
    });
  }
  function face(st, look) { const dx = (look[0] - st.x) - (look[1] - st.y); if (Math.abs(dx) > 0.05) st.left = dx < 0; st.facing = [look[0] - st.x, look[1] - st.y]; } // sprites are drawn facing right (3D figures turn to it)
  // ---------- light on the 2D figures ----------
  // By day the sun comes from the upper left, as in the painting outside. At night the office is dim and bluish, and whatever
  // shines nearby lights people from its side: the street lamps and the vending machines out front, the lobby's screen, the
  // windows, the monitor they work at. It shows in their colours, along their edges, where it makes a flat drawing look rounder
  // (both in an svg filter of their own: fxHtml), and in the shadow they throw (the CSS).
  // A light: [the colours' factors r, g, b; what falls on the left edges r, g, b and how strong; on the right ones the same; the
  // thrown shadow: px right and px down per px of height, and how dark].
  const DAY = [1, 1, 1, 1, 0.965, 0.87, 0.5, 1, 1, 1, 0, 0.42, 0.2, 0.2];
  const NIGHT = [0.66, 0.665, 0.73]; // the factors with no light near: about as dim as the room (app.css), a little bluer
  const LIGHTS = [ // where, colour, how many tiles it reaches, how strong
    ...LAMPS.map((at) => ({ at, c: [1, 0.8, 0.46], r: 9, i: 1 })),
    { at: [VENDING[0].x + 1, VENDING[0].y + 0.7], c: [0.78, 0.9, 1], r: 7, i: 0.9 },
    { at: [0.2, 12.8], c: [0.6, 0.84, 1], r: 5, i: 0.7 }, // the lobby's screen
    ...[[12.2, 0], [18.2, 0], [0, 3.2]].map((at) => ({ at, c: [0.7, 0.8, 1], r: 4.5, i: 0.3 })), // the windows
  ];
  function lightAt(st) {
    if (document.documentElement.dataset.theme !== 'dark') return DAY;
    const mul = [...NIGHT], left = [0, 0, 0], right = [0, 0, 0];
    let best = 0, cast = [0, 0.15, 0];
    const shine = (c, i, dir) => c.forEach((v, k) => { mul[k] += v * i * 0.45; left[k] += v * i * (1 - dir) / 2; right[k] += v * i * (1 + dir) / 2; }); // dir: from the left of the screen (-1) to the right (1)
    for (const { at, c, r, i } of LIGHTS) {
      const dx = at[0] - st.x, dy = at[1] - st.y, d = Math.max(0.1, Math.hypot(dx, dy)), got = d < r ? i * (1 - d / r) ** 1.4 : 0;
      if (got < 0.02) continue;
      shine(c, got, (dx - dy) / d / Math.SQRT2);
      if (got > best) { const down = -(dx + dy) / d * 0.25; best = got; cast = [-(dx - dy) / d * 0.5, Math.abs(down) < 0.12 ? 0.12 : down, Math.min(0.3, got * 0.6)]; } // away from the strongest
    }
    if (st.onSeat === 'desk' && st.pose === 'work') shine([0.84, 0.94, 1], 0.5, -0.9); // their monitor, down-left of them
    const edge = (c) => { const m = Math.max(...c, 0.001); return [...c.map((v) => v / m), Math.min(0.85, m * 1.1)]; };
    return [...mul.map((v) => Math.min(1.04, v)), ...edge(left), ...edge(right), ...cast];
  }
  // The colours times the light, shade along the lower right edges, light along the left and the right ones. An edge is the figure
  // less itself, softened and moved the other way. (Painting the edges through masks made beforehand looks the same and was many
  // times slower: each is as big as the sheet.)
  const fxEdge = (k, dx, dy, alpha = 0) => `<feOffset in="soft" dx="${dx}" dy="${dy}" result="${k}1"/><feComposite in="SourceAlpha" in2="${k}1" operator="out" result="${k}2"/>`
    + `<feColorMatrix in="${k}2" type="matrix" values="0 0 0 0 .11 0 0 0 0 .07 0 0 0 0 .2 0 0 0 ${alpha} 0" result="${k}"/>`;
  const fxHtml = (id) => `<filter id="${id}" x="-20%" y="-5%" width="140%" height="125%" color-interpolation-filters="sRGB"><feColorMatrix in="SourceGraphic" type="matrix" result="lit"/>`
    + `<feGaussianBlur in="SourceAlpha" stdDeviation="1.6" result="soft"/>${fxEdge('shade', -3, -3.2, 0.3)}${fxEdge('left', 2, 1.4)}${fxEdge('right', -2, 1)}`
    + '<feMerge><feMergeNode in="lit"/><feMergeNode in="shade"/><feMergeNode in="left"/><feMergeNode in="right"/></feMerge></filter>';
  let fxDefs = null, fxN = 0;
  function shineOn(st, now) { // brings the light on a figure up to date, easing from one into the next
    if (!st.art || st.art.model || now < st.shone) return;
    st.shone = now + 110 + Math.random() * 40; // a few times a second will do: every change is a repaint
    const want = lightAt(st);
    if (!st.fx) {
      const id = 'ofx' + ++fxN;
      fxDefs.insertAdjacentHTML('beforeend', fxHtml(id));
      const el = fxDefs.lastElementChild, [tint, , left, right] = el.querySelectorAll('feColorMatrix'), merge = el.lastElementChild;
      st.fx = { el, tint, merge, sides: [[3, left, merge.children[2]], [7, right, merge.children[3]]], at: [...want], put: {} };
      st.el.style.setProperty('--fx', `url(#${id})`);
    }
    const fx = st.fx, v = fx.at;
    want.forEach((w, i) => { v[i] += (w - v[i]) * 0.55; });
    const [r, g, b] = v.map((x) => x.toFixed(2)), put = (key, val, set) => { if (fx.put[key] !== val) set(fx.put[key] = val); }; // only what has changed
    put('tint', `${r} 0 0 0 0 0 ${g} 0 0 0 0 0 ${b} 0 0 0 0 0 1 0`, (m) => fx.tint.setAttribute('values', m));
    for (const [i, matrix, node] of fx.sides) {
      const [cr, cg, cb, ca] = v.slice(i, i + 4).map((x) => x.toFixed(2));
      put(i, `0 0 0 0 ${cr} 0 0 0 0 ${cg} 0 0 0 0 ${cb} 0 0 0 ${ca} 0`, (m) => matrix.setAttribute('values', m));
      put('on' + i, ca > 0.02, (on) => (on ? fx.merge.append(node) : node.remove())); // nothing from that side: the browser skips working it out
    }
    ['--cx', '--cy', '--ca'].forEach((n, i) => put(n, v[11 + i].toFixed(2), (x) => st.el.style.setProperty(n, x)));
  }
  const gone = (st) => { st.el.remove(); st.fx?.el.remove(); };
  let lastT = 0, staged = false; // staged: nobody here but the figures test.stage() put on the floor
  function tick(now, testing) { // moves everyone who is walking
    if (staged && !testing) return;
    const dt = Math.min(0.5, (now - (lastT || now)) / 1000); lastT = now;
    let moved = false;
    for (const st of chars.values()) {
      const turns = turning(st, now);
      if (!st.path?.length) continue;
      const pace = turns && st.path[0][2] == null ? st.pace : 1; // (a hop doesn't wait for the turn)
      if (!pace) continue;
      moved = true;
      let t = dt * pace; // seconds left to spend
      while (t > 1e-6 && st.path.length) {
        const to = st.path[0], [tx, ty, tz] = to, dx = tx - st.x, dy = ty - st.y, dist = Math.hypot(dx, dy);
        const there = () => { st.x = tx; st.y = ty; st.path.shift(); if (to.off) st.off = to.off; };
        if (tz != null) { // a hop: up in an arc over the edge of the seat, and down on the spot
          if (!st.hop) {
            const top = Math.max(st.z, tz, surface(st.x, st.y), surface(tx, ty)) + 0.15;
            st.hop = { x: st.x, y: st.y, z: st.z, u: 0, a: 4 * (top - (st.z + tz) / 2) };
            if (st.path.length === 1 && st.to?.via) st.off = wayOff(st.to.via); // onto a seat: sent elsewhere halfway, they get down the same way
            paint(st);
          }
          const h = st.hop, use = Math.min(t, (1 - h.u) * HOP);
          t -= use; h.u = Math.min(1, h.u + use / HOP);
          st.x = h.x + (tx - h.x) * h.u; st.y = h.y + (ty - h.y) * h.u; st.z = h.z + (tz - h.z) * h.u + h.a * h.u * (1 - h.u);
          if (h.u > 1 - 1e-6) { there(); st.z = tz; st.hop = null; if (st.path.length) { heading(st); paint(st); } }
        } else if (dist <= SPEED * t) { there(); t -= dist / SPEED; if (st.path.length) heading(st, true); } else { st.x += dx / dist * SPEED * t; st.y += dy / dist * SPEED * t; t = 0; }
        if (st.turnAt === 0 && !st.hop) break; // the way bends, and they turn round: from the next frame on at that pace
      }
      place(st, true);
      if (!st.path.length) { st.path = null; const r = st.arrive; st.arrive = null; paint(st); r?.(); }
      if (st.turnAt === 0) st.turnAt = now + TURN; // a turn begun just now shows from this frame on
    }
    if (moved) sortLayers();
  }
  // live 3D figures: office3d.js (three.js) is loaded the first time someone has a 3D look
  let o3d = null, o3dLoading = false;
  function draw3d(now) {
    const list = [];
    for (const st of chars.values()) {
      if (!st.art?.model) continue;
      const cv = st.el.querySelector('canvas.b3d');
      if (!cv) continue;
      const walking = !!st.path?.length, anim = walking ? 'walk' : st.act || st.pose || 'idle';
      const atDesk = !walking && (st.onSeat === 'desk' || (st.pose === 'work' && !st.goal?.roam));
      const sleepDir = st.onSeat === 'sofa' ? 'sofa' : 'bed';
      const face = walking && st.face ? st.face : atDesk ? [0, 1] // at a desk: the screen is down-left of the chair
        : st.facing || (st.left ? [0, 1] : [1, 0]); // what they turned to (the coffee machine, who they chat with), else three-quarter right / left like the sprites
      const r = cv.getBoundingClientRect();
      const expr = st.npcId ? (L?.npcs?.find((x) => x.id === st.npcId)?.expr || 'auto') : (L?.exprs?.[st.name] || 'auto');
      list.push({ canvas: cv, url: st.art.model, anim, face, expr, atDesk, sleepDir, onScreen: r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight });
    }
    if (!list.length) return;
    if (o3d) return o3d.frame(list, view.k, now);
    if (!o3dLoading) { o3dLoading = true; import('/office3d.js').then((m) => { o3d = m; }, (e) => console.warn('office 3d:', e.message)); }
  }
  let lastLive = 0;
  function live(now) { // everything that moves by itself
    lastLive = now;
    tick(now);
    for (const st of chars.values()) shineOn(st, now);
  }
  const frame = (now) => { live(now); draw3d(now); requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  setInterval(() => { const now = performance.now(); if (now - lastLive > 150) live(now); }, 100); // no animation frames (a hidden pane, some webviews): keep going anyway
  let firstSync = true;
  function syncChars() {
    if (staged) return;
    const want = goals(), seen = new Set();
    for (const a of everyone()) {
      const g = want.get(a.name);
      if (!g) continue;
      seen.add(a.name);
      let st = chars.get(a.name), fresh = false;
      if (!st) {
        st = { name: a.name, el: document.createElement('div'), gen: 0, look: '', x: 0, y: 0, z: 0, pose: 'idle' };
        st.el.dataset.char = a.name; chars.set(a.name, st); layer.appendChild(st.el); fresh = true;
        if (firstSync) { const at = g.roam ? randomPoint() : g.seat.at; st.x = at[0]; st.y = at[1]; } else { st.x = ENTRANCE[0]; st.y = ENTRANCE[1]; } // came in the door
      }
      if (st.leaving) { st.leaving = false; stop(st); st.goal = null; } // came back on the way out
      st.art = charArt(a);
      const look = st.art?.key || '';
      if (st.look !== look || fresh) {
        st.look = look; st.view = st.turnAt = null;
        st.el.innerHTML = `<div class="btag"></div>${figHtml(st.art)}`; // not .tag: the page styles that as a badge
        st.tag = st.el.firstChild;
        setSpriteVars(st.el, st.art);
      }
      const c = color(a.name);
      st.el.style.setProperty('--c', c); st.el.style.setProperty('--h', `color-mix(in srgb, ${c} 65%, #2b2140)`);
      const key = g.roam ? 'roam' : `${g.key}@${g.seat.at}`;
      if (st.goalKey !== key) { // somewhere else to be: drop what they were doing and go
        stop(st); st.goal = g; st.goalKey = key; st.pose = 'idle';
        const gen = st.gen;
        if (g.roam) {
          if (fresh && firstSync) place(st, true);
          st.timer = setTimeout(() => roam(st, gen), fresh ? 400 + Math.random() * 2500 : 200);
        } else if (fresh && firstSync) { sit(st, g.seat, g.pose); place(st, true); }
        else (async () => {
          await go(st, g.seat); if (st.gen !== gen) return;
          sit(st, g.seat, g.pose); place(st); paint(st, a);
        })();
      }
      if (fresh && !firstSync) place(st, true);
      paint(st, a);
    }
    for (const [n, st] of chars) if (!seen.has(n) && !st.leaving) { // gone offline: walk out the door, then disappear
      stop(st); st.leaving = true; st.goalKey = null;
      const gen = st.gen;
      const left = () => { if (st.gen === gen && st.leaving) { gone(st); if (chars.get(n) === st) chars.delete(n); sortLayers(); } };
      go(st, ENTRANCE).then(left);
      setTimeout(left, 30000);
    }
    firstSync = false;
    sortLayers();
  }
  // ---------- idle: stroll about, use the lounge (coffee, a snack, a book), sit at your desk a while, chat with someone ----------
  const useBusy = new Map(); // spot id -> who is using it (or on the way)
  const freeUse = (st) => { if (st.use && useBusy.get(st.use) === st) useBusy.delete(st.use); st.use = null; };
  async function roam(st, gen) {
    const live = () => chars.get(st.name) === st && st.gen === gen && !st.leaving;
    const freeSpot = () => { const l = SPOTS.filter((s) => !useBusy.has(s.id) && ![...bedOf.values()].includes(s.id)); return l[Math.floor(Math.random() * l.length)]; }; // nobody there, nor napping on that end of the sofa
    while (live()) {
      const r = Math.random(), desk = st.goal?.desk;
      let s = null;
      if (r < 0.2 && await meetUp(st, live)) { /* had a chat */ }
      else if (r < 0.6 && (s = freeSpot())) {
        freeUse(st); useBusy.set(s.id, st); st.use = s.id;
        const seat = seatFor(st.art, s);
        await go(st, seat); if (!live()) return;
        sit(st, seat); face(st, s.look); st.act = s.act || null; place(st); paint(st, agentAny(st.name));
        await nap(st, 9000 + Math.random() * 14000); if (!live()) return;
        st.act = null; paint(st, agentAny(st.name));
      } else if (r >= 0.6 && r < 0.75 && desk != null) { // back to their desk for a moment
        const seat = seatFor(st.art, DESKS[desk].seat);
        await go(st, seat); if (!live()) return;
        sit(st, seat); place(st); paint(st, agentAny(st.name));
        await nap(st, 8000 + Math.random() * 12000); if (!live()) return;
      } else {
        await go(st, randomPoint(Math.random() < 0.6 ? [st.x, st.y] : null)); if (!live()) return;
      }
      await nap(st, 2000 + Math.random() * 5000);
    }
  }
  const wander = (st) => { if (st) { stop(st); const gen = st.gen; st.timer = setTimeout(() => roam(st, gen), 0); } }; // drop what they were doing, and off they go
  const agentAny = (name) => everyone().find((a) => a.name === name);
  const MEET_LINES = {
    chat: ['嗨～', '最近在忙什麼？', '哈哈哈', '真的假的！', '對呀對呀', '下次一起去吧', '辛苦了～', '原來如此'],
    chatcoffee: ['這杯好香', '提神一下', '再來一杯？', '今天也加油', '哈哈', '咖啡續命中'],
    chatsnack: ['這個好好吃', '分你一塊', '再一塊就好', '嘿嘿', '超好吃的', '還有別的口味嗎？'],
  };
  async function meetUp(st, live) { // two idle people walk up to each other, face each other and chat a while
    const c = [...chars.values()].filter((o) => o !== st && o.goal?.roam && !o.leaving && !o.path && !o.meet && !o.act);
    if (!c.length) return false;
    const o = c[Math.floor(Math.random() * c.length)];
    o.gen++; clearTimeout(o.timer); // the partner drops whatever it had planned
    const og = o.gen, oLive = () => chars.get(o.name) === o && o.gen === og && o.goal?.roam && !o.leaving, both = () => live() && oLive();
    st.meet = o; o.meet = st;
    let a = null, b = null; // two free cells side by side, between the two of them
    for (let n = 0; n < 40 && !b; n++) {
      const p = randomPoint([(st.x + o.x) / 2, (st.y + o.y) / 2]), [i, j] = cellOf(p);
      for (const [di, dj] of [[2, -2], [-2, 2], [2, 0], [0, 2]]) { const q = centre(i + di, j + dj); if (free(i + di, j + dj) && !crowded(q) && clearLine(p, q)) { a = p; b = q; break; } }
    }
    const act = Object.keys(MEET_LINES)[Math.floor(Math.random() * 3)];
    if (b) {
      const pa = go(st, a), pb = go(o, b);
      await Promise.race([Promise.all([pa, pb]), new Promise((r) => setTimeout(r, 20000))]);
      if (both() && !st.path && !o.path) {
        face(st, b); face(o, a); st.act = act; o.act = act; paint(st, agentAny(st.name)); paint(o, agentAny(o.name));
        const lines = MEET_LINES[act], end = Date.now() + 12000 + Math.random() * 12000;
        let who = Math.random() < 0.5;
        while (both() && Date.now() < end) {
          const n = (who ? st : o).name; who = !who;
          bubbles.set(n, { text: lines[Math.floor(Math.random() * lines.length)], until: Date.now() + 2600 }); renderSoon(); setTimeout(renderSoon, 2700);
          await new Promise((r) => setTimeout(r, 3000 + Math.random() * 1500));
        }
      }
    }
    for (const p of [st, o]) { if (p.meet) { p.act = null; p.meet = null; } }
    renderSoon();
    if (oLive()) o.timer = setTimeout(() => roam(o, og), b ? 1500 + Math.random() * 3000 : 0); // the partner goes on wandering
    return !!b || !live(); // no room to meet: something else, then
  }
  const NPC_LINES = { work: ['來工作了', '看起來很忙', '打打字…', '嗯嗯，有在做'], sleep: ['好睏…', '休息一下', '先瞇一下'], idle: ['散步', '逛逛', '去走走'] };
  function npcTick() { // pick each wanderer's next thing when the current one is over
    if (!loaded || !L?.npcs?.length) return;
    const now = Date.now();
    let changed = false;
    for (const a of npcs()) {
      const s = a.sim;
      if (now < s.until) continue;
      const r = Math.random();
      s.mode = s.mode === 'idle' && r < 0.4 ? 'work' : s.mode === 'idle' && r < 0.6 ? 'sleep' : 'idle'; // goals() sends it back to idle when no desk / bed is free
      s.until = now + 1000 * (s.mode === 'work' ? 40 + Math.random() * 80 : s.mode === 'sleep' ? 30 + Math.random() * 60 : 25 + Math.random() * 50);
      changed = true;
      if (s.mode !== 'idle' || Math.random() < 0.3) {
        const lines = NPC_LINES[s.mode];
        bubbles.set(a.name, { text: lines[Math.floor(Math.random() * lines.length)], until: now + 5000 }); setTimeout(renderSoon, 5100);
      }
    }
    if (changed) renderSoon();
  }
  setInterval(npcTick, 4000);

  function save() { clearTimeout(saveTimer); saveTimer = setTimeout(() => api('POST', '/api/base-layout', L).catch(() => {}), 250); }
  function render() {
    if (!loaded || !world) return;
    if (!L.npcs && !npcSeeded) { npcSeeded = true; L.npcs = NPC_DEFAULT(); save(); } // the two wanderers, once (rename them by clicking them)
    ensureDesks();
    updateScene();
    syncChars();
    $root().classList.toggle('editing', editing);
  }
  let pending = false;
  const renderSoon = () => { // next frame, or a moment later where there are no frames
    if (pending) return;
    pending = true;
    const run = () => { if (pending) { pending = false; render(); } };
    requestAnimationFrame(run); setTimeout(run, 120);
  };

  // ---------- camera ----------
  const apply = () => { if (world) world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`; };
  // Where the overview puts the building: the whole window between the top bar and the dock. The office is its own layer
  // under everything; the page's panels (team list, conversation, the dock) float over it and never move or resize it.
  function visibleArea() {
    const top = 60, bottom = innerHeight - 70;
    return { x: 0, y: top, w: Math.max(200, innerWidth), h: Math.max(100, bottom - top) };
  }
  const zoomed = () => view.k > minK * 1.01;
  function clamp() { // the overview: the floor centred. Zoomed in, you can look round the whole park outside (the painting's box), not
    // past it; along a side where that is smaller than the area, the floor stays centred
    const a = visibleArea(), k = view.k, [bx, by, bw, bh] = zoomed() ? (SCENE?.box || ENV_BOX) : [0, 0, W, H];
    const fit = (v, lo, span, start, size, own) => span * k <= size ? start + (size - own * k) / 2 : Math.min(start - lo * k, Math.max(start + size - (lo + span) * k, v));
    view.x = fit(view.x, bx, bw, a.x, a.w, W);
    view.y = fit(view.y, by, bh, a.y, a.h, H);
    $root().classList.toggle('zoomed', zoomed());
  }
  function relayout() { const a = visibleArea(); if (a.w < 100 || a.h < 100) return false; minK = Math.min(a.w / W, a.h / H); return true; }
  function fit() {
    if (!relayout()) return;
    view.k = minK; clamp(); apply();
  }
  function relayoutSoon() { // the window changed size: refit the overview, or keep the zoom and re-clamp
    if (!zoomed()) return fit();
    relayout(); view.k = Math.max(view.k, minK); clamp(); apply();
  }
  function lookAt(x, y, zoom) { // bring a point of the floor (tiles) into the middle of what you can see
    const a = visibleArea(), [sx, sy] = P(x, y, 1);
    if (zoom) view.k = Math.max(view.k, Math.min(minK * 3, 1.2));
    view.x = a.x + a.w / 2 - sx * view.k; view.y = a.y + a.h / 2 - sy * view.k;
    clamp(); apply();
  }
  function focus(ch, { zoom = false } = {}) { // someone working in this channel (or the lobby screen for #general, the board for #排程)
    if (!loaded) return;
    renderSoon();
    if (!zoom && !zoomed()) return; // the overview already shows everything
    const st = [...chars.values()].find((s) => agentAny(s.name)?.working?.channel === ch);
    if (st) return lookAt(st.x, st.y, zoom);
    if (ch === 'general') return lookAt(2, 12.8, zoom);
    if (ch === SCHED_CH) return lookAt(2, 16.3, zoom);
  }
  const toWorld = (cx, cy) => { const b = $root().getBoundingClientRect(); return { x: (cx - b.left - view.x) / view.k, y: (cy - b.top - view.y) / view.k }; };

  // ---------- pointer: pan, click, and (in edit mode) drag a nameplate to swap desks ----------
  let ptr = null, dragFrom = null;
  const deskAt = (cx, cy) => { const el = document.elementFromPoint(cx, cy)?.closest?.('#office [data-rid^="desk:"]'); return el ? +el.dataset.rid.slice(5) : null; };
  function onDown(e) {
    if (e.button !== 0 || e.target.closest('button')) return;
    const desk = e.target.closest('[data-rid^="desk:"]');
    if (editing && desk) {
      const i = +desk.dataset.rid.slice(5), s = seatMap().get(i);
      if (s?.fixed) { dragFrom = i; renderSoon(); }
    } else ptr = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false, target: e.target };
    $root().setPointerCapture(e.pointerId);
  }
  function onMove(e) {
    if (dragFrom != null) {
      const to = deskAt(e.clientX, e.clientY);
      scene.querySelectorAll('.oplate.drop').forEach((el) => el.classList.remove('drop'));
      if (to != null && to !== dragFrom) scene.querySelector(`[data-plate="${to}"]`)?.classList.add('drop');
      return;
    }
    if (!ptr) return;
    const dx = e.clientX - ptr.x, dy = e.clientY - ptr.y;
    if (!ptr.moved && Math.hypot(dx, dy) > 5) { ptr.moved = true; if (zoomed()) $root().classList.add('panning'); }
    if (ptr.moved && zoomed()) { view.x = ptr.vx + dx; view.y = ptr.vy + dy; clamp(); apply(); } // the overview itself never moves
  }
  function onUp(e) {
    $root().classList.remove('panning');
    if (dragFrom != null) {
      const from = dragFrom, to = deskAt(e.clientX, e.clientY);
      dragFrom = null;
      if (to != null && to !== from) { // swap: the other desk's owner (if any) takes this one
        const seats = seatMap(), a = seats.get(from), b = seats.get(to);
        if (a?.fixed && !(b && !b.fixed)) { L.desks[a.name] = to; if (b) L.desks[b.name] = from; save(); }
        else if (b && !b.fixed) alert(`${b.name} 是臨時成員，正在用那張工位；等它離開再換。`);
      }
      render();
      return;
    }
    if (ptr && !ptr.moved) click(ptr.target);
    ptr = null;
  }
  function click(t) { // a person: their card (the page's); a place: what it is for; the bare floor: close the card
    if (editing) return;
    const ch = t.closest('[data-char]');
    if (ch) return ch.dataset.char.startsWith('npc:') ? npcInfo(ch.dataset.char.slice(4)) : openMember(ch.dataset.char);
    const r = t.closest('[data-rid]');
    if (r) openRoom(r.dataset.rid); else closeMember();
  }
  function openRoom(rid) { // what clicking a place does (also used by the menus)
    if (rid === 'lobby') return loadChannel('general');
    if (rid === 'sched') return openSheet('sched', { keep: true });
    if (rid === 'arc') return openSheet('notes', { keep: true });
    if (rid === 'dorm') return dormInfo();
    const owner = ownerOf(rid); // the corner office, a desk: whoever sits there
    if (owner) openMember(owner);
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
  function npcInfo(id) { // a wanderer: rename it, pick its chibi
    const n = L?.npcs?.find((x) => x.id === id);
    if (!n) return;
    const k = npcSim.get(id)?.mode || 'idle';
    const doing = k === 'work' ? '⌨ 在空的工位假裝工作' : k === 'sleep' ? '😴 在休息艙偷懶' : '🚶 到處閒逛';
    openForm({
      title: `🚶 ${n.name}`, okText: '儲存',
      fields: [{ key: 'info', type: 'html', html: `<div>${doing}</div><div class="st" style="margin-top:4px">閒逛人員：沒有真的在工作，只會用沒人用的工位和床。</div>` },
        { key: 'name', label: '名字', value: n.name, placeholder: '最多 20 字' }, ...lookField(null, n.look, '預設'), ...exprField(n.expr)],
      onSubmit: async (v) => {
        const nm = String(v.name || '').trim().slice(0, 20);
        if (nm) n.name = nm;
        if (v.look != null) n.look = v.look;
        if (v.expr != null) { if (v.expr && v.expr !== 'auto') n.expr = v.expr; else delete n.expr; }
        save(); render();
      },
    });
  }
  const EXPR_OPTIONS = [
    { value: 'auto', label: '動作自動（預設）' },
    { value: 'neutral', label: '自然預設' },
    { value: 'happy', label: '開心微笑 ^_^' },
    { value: 'wink', label: '俏皮眨眼 ;)' },
    { value: 'talk', label: '開心說話 :D' },
    { value: 'yum', label: '美味嚼嚼' },
    { value: 'focus', label: '專注工作' },
    { value: 'surprised', label: '驚喜星星眼 ✨' },
    { value: 'sleep', label: '香甜熟睡 u_u' },
    { value: 'blush', label: '害羞臉紅' },
  ];
  const exprOptions = () => (Object.values(ART?.chars || {}).some((c) => c.model) ? EXPR_OPTIONS : []); // only a 3D figure has them: nothing to choose in an art set without one
  function exprField(value = 'auto') {
    return exprOptions().length ? [{ key: 'expr', type: 'select', label: '3D 表情差分', value: value || 'auto', options: EXPR_OPTIONS }] : [];
  }
  const getExpr = (name) => L?.exprs?.[name] || 'auto';
  function setExpr(name, expr) {
    if (expr == null || !L) return;
    const val = expr === 'auto' ? '' : expr;
    if ((L.exprs?.[name] || '') === val) return;
    L.exprs ||= {};
    if (val) L.exprs[name] = val; else delete L.exprs[name];
    save(); render();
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
    openForm({ title: '😴 休息艙', okText: '關閉', fields: [{ key: 'd', type: 'html', html: list.length ? list.map((a) => `<div class="card" style="margin:4px 0"><b>${esc(a.name)}</b>：額度用完，${esc(fmtTime(a.continues[0].at))} 在 #${esc(a.continues[0].channel)} 自動繼續</div>`).join('') : '<div class="muted">現在沒有人在休息。派工員額度用完、等重置時會來這裡睡。</div>' }], onSubmit: async () => {} });
  }
  // ---------- public ----------
  async function init() {
    const root = $root();
    world = document.createElement('div'); world.className = 'world'; root.appendChild(world);
    world.style.width = W + 'px'; world.style.height = H + 'px';
    scene = document.createElement('div'); layer = document.createElement('div'); // the floor and furniture, the people
    scene.className = 'oscene'; layer.className = 'olayer';
    world.append(scene, layer);
    world.insertAdjacentHTML('beforeend', '<svg class="ofx" width="0" height="0" aria-hidden="true"><defs></defs></svg>'); // the figures' light
    fxDefs = world.lastElementChild.firstElementChild;
    buildScene();
    root.addEventListener('pointerdown', onDown);
    root.addEventListener('pointermove', onMove);
    root.addEventListener('pointerup', onUp);
    root.addEventListener('pointercancel', onUp);
    root.addEventListener('wheel', onWheel, { passive: false });
    api('GET', '/api/schedules').then((d) => { SCHED = Array.isArray(d) ? d : []; renderSoon(); }).catch(() => {}); // the schedule board
    const [d, art, sc] = await Promise.all([api('GET', '/api/base-layout').catch(() => null), loadArt(), loadScene()]);
    L = d && typeof d === 'object' ? d : {}; ART = art;
    root.classList.toggle('bpix', !!ART?.pixelated);
    if (sc) { SCENE = sc; buildScene(); } // the painted scenery replaces the drawn one
    loaded = true;
    render(); fit();
    addEventListener('resize', relayoutSoon);
  }
  // For checking how people, furniture, shadows and light look (office.test, e.g. from the console): stage() empties the floor and
  // puts these figures on it, list: [{ look, seat: 'desk3' | 'bed0' | 'nap0' | 'boss' | a spot's id, or at: [x, y], pose, act,
  // left, lookAt, label }]; they move only with send(which, a seat or [x, y]) and step(seconds). Reload to get the office back.
  const seatNamed = (n) => ({ boss: BOSS_SEAT, ...Object.fromEntries([...DESKS.map((d) => ['desk' + d.i, d.seat]), ...BEDS.map((b) => ['bed' + b.j, b]), ...SOFA_NAP.map((s, k) => ['nap' + k, s]), ...SPOTS.map((s) => [s.id, s])]) })[n];
  const test = {
    stage(list) {
      staged = true;
      for (const st of chars.values()) { stop(st); gone(st); }
      chars.clear();
      list.forEach((c, n) => {
        const art = ART?.chars?.[c.look] || ART?.chars?.default || null, el = document.createElement('div');
        el.dataset.char = 'stage' + n;
        el.innerHTML = `<div class="btag">${c.label ? `<b>${esc(c.label)}</b>` : ''}</div>${figHtml(art)}`;
        setSpriteVars(el, art); layer.appendChild(el);
        const st = { name: 'stage' + n, el, tag: el.firstChild, art, look: art?.key || '', gen: 0, x: c.at?.[0], y: c.at?.[1], z: 0, pose: c.pose || 'idle', act: c.act, goal: {} };
        chars.set(st.name, st);
        if (c.seat) test.settle(st, c.seat, c.pose, c.act);
        if (c.lookAt) face(st, c.lookAt);
        if (c.left != null) st.left = c.left;
        st.view = st.turnAt = null; place(st, true); paint(st);
      });
      sortLayers();
    },
    settle(st, name, pose, act) {
      const s = seatFor(st.art, seatNamed(name));
      sit(st, s, pose || (s.lie ? 'sleep' : s.on === 'desk' ? 'work' : 'idle')); st.act = act ?? s.act ?? null;
      if (s.look) face(st, s.look);
      place(st); paint(st);
    },
    send(n, to) { const st = chars.get('stage' + n); return go(st, Array.isArray(to) ? to : seatFor(st.art, seatNamed(to))).then(() => { if (!Array.isArray(to)) test.settle(st, to); }); },
    step(s) { for (; s > 1e-9; s -= 0.1) tick(lastT + Math.min(s, 0.1) * 1000, true); },
    people: () => [...chars.values()],
    camera(x, y, k) { view.k = Math.max(minK, k); lookAt(x, y, false); },
  };
  function setEditing(v) {
    editing = !!v; dragFrom = null;
    document.body.classList.toggle('base-edit', editing);
    render();
  }
  function reset() { // everyone back to the automatic seating (in the order the hub lists members)
    if (!confirm('重新自動分配所有工位？（依成員順序，從 1 號開始）')) return;
    L.desks = {}; render(); save();
  }
  function onEvent(ev, d) {
    if (ev === 'base_layout') { if (dragFrom == null) { L = d && typeof d === 'object' ? d : {}; renderSoon(); } return; }
    if (ev === 'schedules') { SCHED = Array.isArray(d) ? d : []; renderSoon(); return; }
    if (ev === 'message' && d.kind !== 'system' && d.author !== 'system') {
      noteCall(d);
      const text = String(d.content || '').replace(/```[\s\S]*?```/g, '[程式碼]').replace(/[*_`>#]/g, '').split('\n').map((s) => s.trim()).find(Boolean) || (d.images?.length ? '[圖片]' : '');
      if (text) { bubbles.set(d.author, { text: text.length > 60 ? text.slice(0, 60) + '…' : text, until: Date.now() + 8000 }); setTimeout(renderSoon, 8100); }
    }
    if (['message', 'agents', 'projects', 'channels', 'roles'].includes(ev)) renderSoon();
  }
  async function reloadArt() { // re-read art.json, scene.json and every image (for trying out new art without reloading the page)
    [ART, SCENE] = await Promise.all([loadArt(), loadScene()]); $root().classList.toggle('bpix', !!ART?.pixelated);
    buildScene();
    for (const st of chars.values()) st.look = null; // rebuild every figure
    render();
    return ART ? ART.name : '沒有素材，小人用 CSS 樣板';
  }
  function setPainted(on) { // the painted scenery on or off (this window only)
    try { if (on) localStorage.removeItem('hub.officePaint'); else localStorage.setItem('hub.officePaint', '0'); } catch {}
    return reloadArt();
  }
  function useArt(set) { // pick an art set folder under office-art/ ('' = office-art/art.json); remembered in this window
    try { if (set) localStorage.setItem('hub.officeArt', set); else localStorage.removeItem('hub.officeArt'); } catch {}
    return reloadArt();
  }
  setInterval(renderSoon, 30_000); // minutes on the tags, the schedule board
  const ownerOf = (rid) => (rid === 'boss' ? bossName() : rid?.startsWith('desk:') ? seatMap().get(+rid.slice(5))?.name || null : null); // who a desk belongs to (right-click menu)

  // ---------- for the page: pick people out, find someone, where they sit, how they look ----------
  function highlight(names) { // light up these members and fade the rest; null: everyone back to normal
    const next = names ? new Set(names) : null;
    if (!next && !hlSet) return;
    hlSet = next;
    for (const st of chars.values()) paint(st);
  }
  const flashPlate = { i: null, until: 0 };
  function locate(name, { zoom = true } = {}) { // bring a member into view and flash them (or their desk when they're out); false if nowhere
    if (!loaded) return false;
    const st = chars.get(name), here = st && !st.leaving;
    const di = deskOf(name), at = here ? [st.x, st.y] : (bossName() === name ? BOSS_SEAT : DESKS[di]?.seat)?.at;
    if (!at) return false;
    if (zoom || zoomed()) lookAt(at[0], at[1], zoom);
    if (here) { st.found = Date.now() + 2400; paint(st); setTimeout(() => paint(st), 2500); }
    else if (di != null) { flashPlate.i = di; flashPlate.until = Date.now() + 2400; updateScene(); setTimeout(renderSoon, 2500); }
    return true;
  }
  function seatOf(name) { // { desk: number or null, boss, temp }
    const a = agentOf(name);
    if (!loaded || !a) return null;
    return { desk: deskOf(name), boss: bossName() === name, temp: isTemp(a) };
  }
  const lookOptions = () => Object.entries(ART?.chars || {}).map(([k, c]) => ({ value: k, label: c.label || k }));
  const getLook = (name) => L?.looks?.[name] || '';
  // For the art tools: every group once (where its first one stands), its pieces relative to that spot, in the order made.
  function groupsInfo() {
    const out = {};
    for (const p of PIECES) {
      if (!p.g) continue;
      const G = (out[p.g] ||= { key: p.g, a: p.a, pieces: [] });
      if (G.a === p.a) G.pieces.push({ gi: p.gi, x: p.x - p.a[0], y: p.y - p.a[1], z: p.z, w: p.w, d: p.d, h: p.h, c: p.c, op: p.op || 1 });
    }
    return Object.values(out);
  }
  const parkPond = () => ({ at: [POND.x, POND.y], svg: flat(pondInner()) }); // the pond alone, for the art tools
  return { init, sceneSvg, groupsInfo, parkThings, parkPond, P, findPath, PIECES, DESKS, BEDS, SPOTS, BOSS_SEAT, ENTRANCE, test, render: renderSoon, relayout: relayoutSoon, onEvent, fit, focus, openRoom, ownerOf, setEditing, reset, reloadArt, useArt, setPainted,
    highlight, locate, seatOf, lookOptions, getLook, setLook, exprOptions, getExpr, setExpr, npcInfo, get editing() { return editing; }, get hasPaint() { return hasPaint; }, get painted() { return !!SCENE; } };
})();
