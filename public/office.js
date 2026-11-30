// The office: one open-plan floor seen from above at a 2:1 isometric angle. Everyone has a desk of their own:
// working members sit at it, members waiting for a continuation sleep in the rest pods, the human sits in the corner
// office, and idle members wander the lounge and the lobby (a coffee, a snack, a chat with someone).
// The floor plan is fixed (PLAN below); which desk is whose, each member's look and the wanderers are stored in the hub
// (/api/base-layout). Wheel to zoom in; only while zoomed can you drag to look around. In edit mode ("調整座位") drag a
// nameplate onto another desk to swap seats. Uses the page's globals (state, esc, chan, api, loadChannel, openForm, ...).
window.office = (() => {
  // ---------- geometry: tiles (x runs to the back-right wall, y to the back-left wall), world px for drawing ----------
  const GW = 28, GD = 18, WALL = 3.2; // the floor in tiles, the back walls' height in tiles
  const T = 48; // one tile along x moves T px right and T/2 down; one tile up is T px
  const PAD = 48;
  const OX = PAD + GD * T, OY = PAD + 40 + WALL * T;
  const W = 2 * PAD + (GW + GD) * T, H = OY + (GW + GD) * T / 2 + PAD;
  const P = (x, y, z = 0) => [OX + (x - y) * T, OY + (x + y) * T / 2 - z * T];
  const depth = (x, y) => Math.round((x + y) * 40) + 10; // z-index: nearer the viewer is higher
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
  const ZONES = [ // floor tints
    { x: 0, y: 0, w: 8, d: 9, c: '#f1e0c3' }, // lounge
    { x: 0, y: 9.5, w: 8.5, d: 8.5, c: '#dedad2' }, // lobby
    { x: 22, y: 0, w: 6, d: 7, c: '#e3ddf0' }, // rest pods
    { x: 22, y: 7, w: 6, d: 11, c: '#f0d8cd' }, // the human's office
    { x: 3, y: 17.3, w: 2, d: 0.7, c: '#b8b2a6' }, // the doormat at the entrance
  ];
  const ENTRANCE = [4, 17.6];
  // Furniture: boxes in tiles (x, y, w, d, h; z = how high it floats, e.g. a monitor on a desk). Each one is its own
  // element layered by depth, so people walk in front of and behind it. "walk" pieces don't block the way (chairs, stools).
  const PIECES = [];
  const add = (x, y, w, d, h, c, o = {}) => { const p = { x, y, w, d, h, c, z: 0, ...o }; PIECES.push(p); return p; };
  const GLASS = '#b9d6ea';
  function glass(x0, y0, x1, y1) { // a straight glass wall, cut into tile-long panes so people layer right against it
    const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) - 1e-6);
    for (let k = 0; k < n; k++) {
      const xa = x0 + (x1 - x0) * k / n, ya = y0 + (y1 - y0) * k / n, xb = x0 + (x1 - x0) * (k + 1) / n, yb = y0 + (y1 - y0) * (k + 1) / n;
      add(x0 === x1 ? xa - 0.06 : xa, y0 === y1 ? ya - 0.06 : ya, x0 === x1 ? 0.12 : xb - xa, y0 === y1 ? 0.12 : yb - ya, WALL - 0.5, GLASS, { op: 0.42 });
    }
  }
  // lounge: a counter with the coffee machine, a fridge, a round table with two stools, a sofa, a plant
  add(0.4, 0.3, 5, 1, 1.1, '#c49a6c'); add(1, 0.45, 0.7, 0.6, 0.7, '#55524c', { z: 1.1 });
  add(6, 0.3, 1.2, 1, 2.4, '#d8d8d8');
  add(3.2, 3.6, 1.6, 1.6, 0.8, '#d8b88f'); add(2.3, 4.1, 0.6, 0.6, 0.5, '#8a8a8a', { walk: true }); add(5.1, 4.1, 0.6, 0.6, 0.5, '#8a8a8a', { walk: true });
  add(1, 6.4, 4.5, 0.35, 1.2, '#7f9cc0'); add(1, 6.75, 4.5, 1, 0.6, '#8fabce');
  add(7.1, 7.6, 0.6, 0.6, 1.3, '#6a9a5a');
  // lobby: the reception counter and a plant (the status screen and the schedule board hang on the wall: see boards)
  add(2, 13, 4, 1, 1.1, '#c49a6c');
  add(7.3, 16.8, 0.6, 0.6, 1.3, '#6a9a5a');
  // desks: two columns of five, each with a partition behind and on its left, the chair behind the desk (people face you)
  const DESKS = Array.from({ length: DESK_COUNT }, (_, i) => {
    const x = i % 2 ? 16 : 10.6, y = 1.9 + Math.floor(i / 2) * 3.2;
    return { i, x, y, seat: [x + 1.5, y + 0.55] };
  });
  for (const d of DESKS) {
    add(d.x - 0.1, d.y - 0.2, 3.3, 0.15, 1.5, '#a9bccd');
    add(d.x - 0.3, d.y - 0.2, 0.15, 3.0, 1.5, '#a9bccd');
    add(d.x + 1.15, d.y + 0.2, 0.7, 0.7, 0.55, '#56585c', { walk: true });
    add(d.x, d.y + 1.2, 3, 1.6, 1.0, '#c9a27a', { rid: 'desk:' + d.i });
    add(d.x + 1.05, d.y + 2.45, 0.9, 0.15, 0.7, '#2f3338', { z: 1.0, rid: 'desk:' + d.i, mon: d.i });
  }
  // rest pods: three beds behind glass (door on the side facing the desks)
  glass(22, 0, 22, 4.8); glass(22, 6.4, 22, 7);
  const BEDS = [0, 1, 2].map((j) => ({ j, at: [23.4 + j * 1.8, 2.4] }));
  for (const b of BEDS) { add(b.at[0] - 0.7, 0.4, 1.4, 3.4, 0.5, '#efe9f7', { rid: 'dorm' }); add(b.at[0] - 0.7, 0.4, 1.4, 0.7, 0.68, '#ffffff', { rid: 'dorm' }); }
  // the human's office: glass on two sides (door toward the desks), a bookshelf with the handoff notes, a big desk, a sofa
  glass(22, 7, 28, 7); glass(22, 7, 22, 9); glass(22, 10.8, 22, 18);
  add(22.5, 7.35, 2.6, 0.6, 2.4, '#a6744f', { rid: 'arc' });
  add(25.2, 9.4, 0.9, 0.9, 0.75, '#3a3a3a', { walk: true });
  add(23.6, 10.7, 3.6, 1.8, 1.05, '#8a5a3c', { rid: 'boss' }); add(25, 12.1, 1.1, 0.15, 0.75, '#2f3338', { z: 1.05, rid: 'boss', mon: 'boss' });
  add(24.2, 14.5, 2, 1, 0.45, '#d8b88f');
  add(23.2, 16.1, 4, 0.3, 1.1, '#c87d5e'); add(23.2, 16.4, 4, 1, 0.6, '#d68e70');
  add(27.2, 7.5, 0.6, 0.6, 1.3, '#6a9a5a');
  const BOSS_SEAT = [25.65, 9.85];
  // where idle people go to do something: the spot, what they do there, and what they look at
  const SPOTS = [
    { id: 'coffee', at: [1.35, 1.8], look: [1.35, 0.5], act: 'coffee' },
    { id: 'fridge', at: [6.6, 1.9], look: [6.6, 0.5], act: 'snack' },
    { id: 'stool1', at: [2.6, 4.4], look: [4, 4.4], act: 'coffee' },
    { id: 'stool2', at: [5.4, 4.4], look: [4, 4.4], act: 'snack' },
    { id: 'sofa1', at: [2.2, 7.3], look: [2.2, 9], act: 'read' },
    { id: 'sofa2', at: [4.3, 7.3], look: [4.3, 9], act: 'read' },
    { id: 'screen', at: [1.8, 12.6], look: [0, 12.6], act: '' }, // watching the lobby screen
  ];
  const SOFA_NAP = [[2.2, 7.3], [4.3, 7.3]]; // more sleepers than beds: they nap on the lounge sofa
  // the lobby's wall: the status screen and the schedule board (live text on the x = 0 wall)
  const BOARDS = [
    { rid: 'lobby', cls: 'oscreen', y0: 14.8, y1: 10.8, z: 2.75, h: 1.7 },
    { rid: 'sched', cls: 'oboard', y0: 17.4, y1: 15.3, z: 2.45, h: 1.4 },
  ];

  // ---------- walking: a grid of half tiles; furniture and glass block it ----------
  const CELL = 0.5, GX = GW / CELL, GY = GD / CELL, R = 0.2;
  const blocked = new Uint8Array(GX * GY);
  for (let j = 0; j < GY; j++) for (let i = 0; i < GX; i++) {
    const cx = (i + 0.5) * CELL, cy = (j + 0.5) * CELL;
    blocked[j * GX + i] = PIECES.some((p) => !p.walk && p.z < 1 && cx > p.x - R && cx < p.x + p.w + R && cy > p.y - R && cy < p.y + p.d + R) ? 1 : 0;
  }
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
  function clearLine(a, b) { // nothing blocks a straight walk from a to b (tile coords)
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.2);
    for (let k = 1; k < n; k++) { const [i, j] = cellOf([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]); if (!free(i, j)) return false; }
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
  function randomPoint(near) { // a free spot to stroll to (near: within a few tiles of there)
    for (let n = 0; n < 60; n++) {
      const [x0, y0, x1, y1] = ROAM[Math.floor(Math.random() * ROAM.length)];
      const p = near ? [near[0] + (Math.random() - 0.5) * 8, near[1] + (Math.random() - 0.5) * 8] : [x0 + Math.random() * (x1 - x0), y0 + Math.random() * (y1 - y0)];
      if (!ROAM.some(([a, b, c, d]) => p[0] > a && p[0] < c && p[1] > b && p[1] < d)) continue;
      if (DESKS.some((d) => p[0] > d.x - 0.4 && p[0] < d.x + 3.2 && p[1] > d.y - 0.3 && p[1] < d.y + 2.9)) continue; // not into someone's chair
      const [i, j] = cellOf(p);
      if (free(i, j)) return centre(i, j);
    }
    return [4, 11];
  }

  // ---------- art: optional character sprite sheets (public/office-art/art.json "chars", see its README.md) ----------
  // The set comes from ?art=<folder> or localStorage 'hub.officeArt' (office-art/<folder>/art.json), else office-art/art.json.
  // Furniture is drawn by the code for now.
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
    await Promise.all(jobs);
    console.info(`office art: "${art.name}" — ${Object.keys(art.chars).length} 個小人`);
    return art;
  }
  const cu = (u) => `url('${u.replace(/'/g, '%27')}')`;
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
  // A goal is a spot (seat, bed, ...) with a pose, or { roam: true } for wandering about.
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
    const BEDLIKE = [...BEDS.map((b) => ({ id: 'bed' + b.j, at: b.at, z: 0.5 })), ...SOFA_NAP.map((at, k) => ({ id: 'sofa' + k, at, z: 0 }))];
    for (const n of sleepers) if (!bedOf.has(n)) { const b = BEDLIKE.find((x) => ![...bedOf.values()].includes(x.id)); if (b) bedOf.set(n, b.id); }
    for (const a of list) {
      const k = kindOf(a), human = a.kind === 'human', di = a.npc ? npcDesk.get(a.name) : deskOf(a.name, seats);
      const seat = a.name === boss ? BOSS_SEAT : di != null ? DESKS[di].seat : null;
      if (k === 'sleep') {
        const b = BEDLIKE.find((x) => x.id === bedOf.get(a.name));
        out.set(a.name, b ? { key: b.id, at: b.at, z: b.z, pose: 'sleep', lift: 30 } : { roam: true });
      } else if ((k === 'work' || human) && seat) out.set(a.name, { key: 'seat', at: seat, pose: 'work' }); // humans online are at their computer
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
  function floorSvg() {
    let s = poly([[0, 0, 0], [GW, 0, 0], [GW, GD, 0], [0, GD, 0]], '#e6e3dc');
    for (let x = 2; x < GW; x += 2) s += `<line x1="${P(x, 0)[0]}" y1="${P(x, 0)[1]}" x2="${P(x, GD)[0]}" y2="${P(x, GD)[1]}" stroke="#000" stroke-opacity=".035"/>`;
    for (let y = 2; y < GD; y += 2) s += `<line x1="${P(0, y)[0]}" y1="${P(0, y)[1]}" x2="${P(GW, y)[0]}" y2="${P(GW, y)[1]}" stroke="#000" stroke-opacity=".035"/>`;
    for (const z of ZONES) s += poly([[z.x, z.y, 0], [z.x + z.w, z.y, 0], [z.x + z.w, z.y + z.d, 0], [z.x, z.y + z.d, 0]], z.c);
    // the two back walls (the front ones are left out so you can see in), their tops, and the windows
    s += poly([[0, 0, 0], [GW, 0, 0], [GW, 0, WALL], [0, 0, WALL]], '#f5f3ef') + poly([[0, 0, 0], [0, GD, 0], [0, GD, WALL], [0, 0, WALL]], '#e2dfd8');
    s += poly([[0, 0, 0.18], [GW, 0, 0.18], [GW, 0, 0], [0, 0, 0]], '#cfc8bb') + poly([[0, 0, 0.18], [0, GD, 0.18], [0, GD, 0], [0, 0, 0]], '#c4bdaf'); // skirting
    s += poly([[-0.25, -0.25, WALL], [GW, -0.25, WALL], [GW, 0, WALL], [0, 0, WALL], [0, GD, WALL], [-0.25, GD, WALL]], '#bdb5a6');
    s += poly([[GW, -0.25, WALL], [GW, 0, WALL], [GW, 0, 0], [GW, -0.25, 0]], '#a9a192') + poly([[-0.25, GD, WALL], [0, GD, WALL], [0, GD, 0], [-0.25, GD, 0]], '#b3ab9c');
    for (const [a, b] of [[9.5, 15], [15.5, 21]]) s += poly([[a, 0, 1.1], [b, 0, 1.1], [b, 0, 2.7], [a, 0, 2.7]], '#cfe3f2') + poly([[a, 0, 1.1], [b, 0, 1.1], [b, 0, 1.2], [a, 0, 1.2]], '#b8b0a2');
    for (const [a, b] of [[1.5, 5]]) s += poly([[0, a, 1.2], [0, b, 1.2], [0, b, 2.7], [0, a, 2.7]], '#cfe3f2');
    return `<svg class="ofloor" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${s}</svg>`;
  }
  const flLabel = (x, y, text, cls = '') => { const [sx, sy] = P(x, y); return `<div class="ofl ${cls}" style="left:${sx}px;top:${sy}px">${esc(text)}</div>`; };
  function buildScene() {
    let h = floorSvg();
    h += flLabel(0.7, 7.9, '茶水休息區') + flLabel(0.7, 16.5, '大廳') + flLabel(8.4, 16.5, '工位區') + flLabel(22.5, 6.1, '休息艙') + flLabel(22.5, 16.7, '辦公室', 'boss');
    PIECES.forEach((p, n) => {
      const cx = p.x + p.w / 2, cy = p.y + p.d / 2;
      h += `<svg class="op${p.mon != null ? ' mon' : ''}" data-n="${n}"${p.rid ? ` data-rid="${p.rid}"` : ''}${p.mon != null ? ` data-mon="${p.mon}"` : ''} style="z-index:${depth(cx, cy)}${p.op ? `;opacity:${p.op}` : ''}">${boxSvg(p)}${p.mon != null ? `<circle class="led" cx="${P(p.x + p.w / 2, p.y + p.d, p.z + 0.12)[0]}" cy="${P(p.x + p.w / 2, p.y + p.d, p.z + 0.12)[1]}" r="2.6"/>` : ''}</svg>`;
    });
    // nameplates on the partition behind each chair (the desk fronts are hidden by the next row's partitions)
    for (const d of DESKS) { const [sx, sy] = P(d.x + 0.3, d.y - 0.04, 1.42); h += `<div class="oplate" data-rid="desk:${d.i}" data-plate="${d.i}" style="left:${sx}px;top:${sy}px;width:${2.4 * T}px;height:${0.42 * T}px;z-index:${depth(d.x + 1.5, d.y - 0.04)}"></div>`; }
    for (const b of BOARDS) { const [sx, sy] = P(0.22, b.y0, b.z); h += `<div class="${b.cls}" data-rid="${b.rid}" style="left:${sx}px;top:${sy}px;width:${(b.y0 - b.y1) * T}px;height:${b.h * T}px;z-index:${depth(0.2, (b.y0 + b.y1) / 2)}"></div>`; }
    scene.innerHTML = h;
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
      el.className = `oplate${s ? '' : ' free'}${s && !s.fixed ? ' temp' : ''}${a && kindOf(a) === 'off' ? ' off' : ''}${s?.name === me ? ' me' : ''}${dragFrom === +el.dataset.plate ? ' from' : ''}`;
      if (s) el.style.setProperty('--c', color(s.name)); else el.style.removeProperty('--c');
    }
    const boss = bossName();
    for (const el of scene.querySelectorAll('[data-mon]')) {
      const m = el.dataset.mon, s = m === 'boss' ? (boss && { name: boss }) : seats.get(+m), a = s && byName.get(s.name);
      el.classList.toggle('on', !!a && (kindOf(a) === 'work' || (a.kind === 'human' && kindOf(a) !== 'off')));
    }
    const bl = scene.querySelector('.ofl.boss'); if (bl) bl.textContent = boss ? `${boss}的辦公室` : '辦公室';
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
  const chars = new Map(); // name -> { name, el, tag, x, y, z, pose, act, left, goal, gen, timer, path, arrive, leaving }
  let scene = null, layer = null;
  const SPEED = 2.2; // tiles per second
  function place(st) {
    const [sx, sy] = P(st.x, st.y, st.z || 0);
    st.el.style.left = sx.toFixed(1) + 'px'; st.el.style.top = sy.toFixed(1) + 'px';
    st.el.style.zIndex = depth(st.x, st.y) + (st.lift || 3);
  }
  function paint(st, a) {
    const pose = st.path?.length ? 'walk' : st.pose || 'idle';
    st.el.className = `bchar ${pose}${st.art ? ' bart' : ''}${st.name === me ? ' me' : ''}${st.act ? ` act-${st.act}${!st.art || st.art.anims[st.act] === st.art.anims.idle ? ' prop' : ''}` : ''}${st.left ? ' left' : ''}`;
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
    const m = (u, cls) => (u ? `<i class="bl ${cls}" style="-webkit-mask-image:${cu(u)};mask-image:${cu(u)}"></i>` : '');
    return `<div class="bspr"><div class="bstrip"><i class="bl" style="background-image:${cu(art.src)}"></i>${m(art.tint, 'bt')}${m(art.hair, 'bh')}</div></div>${zz}`;
  }
  const SPRITE_VARS = ['--dw', '--dh', '--cols', '--rows', ...ANIMS.flatMap((n) => [`--${n}-r`, `--${n}-n`, `--${n}-t`])];
  function setSpriteVars(el, art) {
    if (!art) { for (const v of SPRITE_VARS) el.style.removeProperty(v); return; }
    const s = (v, x) => el.style.setProperty(v, x);
    s('--dw', art.dw + 'px'); s('--dh', art.dh + 'px'); s('--cols', art.cols); s('--rows', art.rows);
    for (const n of ANIMS) { const a = art.anims[n]; s(`--${n}-r`, a.r); s(`--${n}-n`, a.n); s(`--${n}-t`, a.t + 's'); }
  }
  const nap = (st, ms) => new Promise((res) => { st.timer = setTimeout(res, ms); });
  function stop(st) { st.gen++; clearTimeout(st.timer); st.path = null; st.arrive = null; freeUse(st); st.act = null; if (st.meet) { st.meet.meet = null; st.meet = null; } }
  function go(st, to) { // walk there along the grid; resolves on arrival (never, if something else sends them elsewhere first)
    return new Promise((res) => {
      st.path = findPath([st.x, st.y], to); st.arrive = res; st.z = 0; st.lift = 3; st.act = null;
      if (!st.path.length) { st.path = null; st.arrive = null; res(); }
      paint(st);
    });
  }
  function face(st, look) { const dx = (look[0] - st.x) - (look[1] - st.y); if (Math.abs(dx) > 0.05) st.left = dx < 0; } // sprites are drawn facing right
  let lastT = 0;
  function tick(now) { // moves everyone who is walking
    const dt = Math.min(0.5, (now - (lastT || now)) / 1000); lastT = now;
    for (const st of chars.values()) {
      if (!st.path?.length) continue;
      let step = SPEED * dt;
      while (step > 0 && st.path.length) {
        const [tx, ty] = st.path[0], dx = tx - st.x, dy = ty - st.y, dist = Math.hypot(dx, dy);
        if (Math.abs(dx - dy) > 0.02 && st.left !== (dx - dy < 0)) { st.left = dx - dy < 0; st.el.classList.toggle('left', st.left); }
        if (dist <= step) { st.x = tx; st.y = ty; st.path.shift(); step -= dist; } else { st.x += dx / dist * step; st.y += dy / dist * step; step = 0; }
      }
      place(st);
      if (!st.path.length) { st.path = null; const r = st.arrive; st.arrive = null; paint(st); r?.(); }
    }
  }
  const frame = (now) => { tick(now); requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  setInterval(() => { const now = performance.now(); if (now - lastT > 150) tick(now); }, 100); // no animation frames (a hidden pane, some webviews): keep walking anyway
  let firstSync = true;
  function syncChars() {
    const want = goals(), seen = new Set();
    for (const a of everyone()) {
      const g = want.get(a.name);
      if (!g) continue;
      seen.add(a.name);
      let st = chars.get(a.name), fresh = false;
      if (!st) {
        st = { name: a.name, el: document.createElement('div'), gen: 0, look: '', x: 0, y: 0, z: 0, pose: 'idle' };
        st.el.dataset.char = a.name; chars.set(a.name, st); layer.appendChild(st.el); fresh = true;
        if (firstSync) { const at = g.roam ? randomPoint() : g.at; st.x = at[0]; st.y = at[1]; } else { st.x = ENTRANCE[0]; st.y = ENTRANCE[1]; } // came in the door
      }
      if (st.leaving) { st.leaving = false; stop(st); st.goal = null; } // came back on the way out
      st.art = charArt(a);
      const look = st.art?.key || '';
      if (st.look !== look || fresh) {
        st.look = look;
        st.el.innerHTML = `<div class="btag"></div>${figHtml(st.art)}`; // not .tag: the page styles that as a badge
        st.tag = st.el.firstChild;
        setSpriteVars(st.el, st.art);
      }
      const c = color(a.name);
      st.el.style.setProperty('--c', c); st.el.style.setProperty('--h', `color-mix(in srgb, ${c} 65%, #2b2140)`);
      const key = g.roam ? 'roam' : `${g.key}@${g.at}`;
      if (st.goalKey !== key) { // somewhere else to be: drop what they were doing and go
        stop(st); st.goal = g; st.goalKey = key; st.pose = 'idle';
        const gen = st.gen;
        if (g.roam) {
          if (fresh && firstSync) place(st);
          st.timer = setTimeout(() => roam(st, gen), fresh ? 400 + Math.random() * 2500 : 200);
        } else if (fresh && firstSync) { st.pose = g.pose; st.z = g.z || 0; st.lift = g.lift || 3; place(st); }
        else (async () => {
          await go(st, g.at); if (st.gen !== gen) return;
          st.pose = g.pose; st.z = g.z || 0; st.lift = g.lift || 3; st.left = false; place(st); paint(st, a);
        })();
      }
      if (fresh && !firstSync) place(st);
      paint(st, a);
    }
    for (const [n, st] of chars) if (!seen.has(n) && !st.leaving) { // gone offline: walk out the door, then disappear
      stop(st); st.leaving = true; st.goalKey = null;
      const gen = st.gen;
      const gone = () => { if (st.gen === gen && st.leaving) { st.el.remove(); if (chars.get(n) === st) chars.delete(n); } };
      go(st, ENTRANCE).then(gone);
      setTimeout(gone, 30000);
    }
    firstSync = false;
  }
  // ---------- idle: stroll about, use the lounge (coffee, a snack, a book), sit at your desk a while, chat with someone ----------
  const useBusy = new Map(); // spot id -> who is using it (or on the way)
  const freeUse = (st) => { if (st.use && useBusy.get(st.use) === st) useBusy.delete(st.use); st.use = null; };
  async function roam(st, gen) {
    const live = () => chars.get(st.name) === st && st.gen === gen && !st.leaving;
    while (live()) {
      const r = Math.random(), desk = st.goal?.desk;
      if (r < 0.2 && await meetUp(st, live)) { /* had a chat */ }
      else if (r < 0.6) {
        const sp = SPOTS.filter((s) => !useBusy.has(s.id) && !bedOfSpot(s.id));
        const s = sp[Math.floor(Math.random() * sp.length)];
        if (s) {
          useBusy.set(s.id, st); st.use = s.id;
          await go(st, s.at); if (!live()) return;
          face(st, s.look); st.act = s.act || null; paint(st, agentAny(st.name));
          await nap(st, 9000 + Math.random() * 14000); if (!live()) return;
          st.act = null; freeUse(st); paint(st, agentAny(st.name));
        }
      } else if (r < 0.75 && desk != null) { // back to their desk for a moment
        await go(st, DESKS[desk].seat); if (!live()) return;
        st.left = false; paint(st, agentAny(st.name));
        await nap(st, 8000 + Math.random() * 12000); if (!live()) return;
      } else {
        await go(st, randomPoint(Math.random() < 0.6 ? [st.x, st.y] : null)); if (!live()) return;
      }
      await nap(st, 2000 + Math.random() * 5000);
    }
  }
  const bedOfSpot = (id) => (id === 'sofa1' || id === 'sofa2') && [...bedOf.values()].includes(id === 'sofa1' ? 'sofa0' : 'sofa1'); // a sofa someone is napping on
  const agentAny = (name) => everyone().find((a) => a.name === name);
  const MEET_LINES = {
    chat: ['嗨～', '最近在忙什麼？', '哈哈哈', '真的假的！', '對呀對呀', '下次一起去吧', '辛苦了～', '原來如此'],
    chatcoffee: ['這杯好香', '提神一下', '再來一杯？', '今天也加油', '哈哈', '咖啡續命中'],
    chatsnack: ['這個好好吃', '分你一塊', '再一塊就好', '嘿嘿', '超好吃的', '還有別的口味嗎？'],
  };
  async function meetUp(st, live) { // two idle people walk up to each other, face each other and chat a while
    const c = [...chars.values()].filter((o) => o !== st && o.goal?.roam && !o.leaving && !o.path && !o.use && !o.meet && !o.act);
    if (!c.length) return false;
    const o = c[Math.floor(Math.random() * c.length)];
    o.gen++; clearTimeout(o.timer); // the partner drops whatever it had planned
    const og = o.gen, oLive = () => chars.get(o.name) === o && o.gen === og && o.goal?.roam && !o.leaving, both = () => live() && oLive();
    st.meet = o; o.meet = st;
    let a = null, b = null; // two free cells side by side, between the two of them
    for (let n = 0; n < 40 && !b; n++) {
      const p = randomPoint([(st.x + o.x) / 2, (st.y + o.y) / 2]), [i, j] = cellOf(p);
      for (const [di, dj] of [[2, -2], [-2, 2], [2, 0], [0, 2]]) if (free(i + di, j + dj) && clearLine(p, centre(i + di, j + dj))) { a = p; b = centre(i + di, j + dj); break; }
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
    if (oLive()) o.timer = setTimeout(() => roam(o, og), 1500 + Math.random() * 3000); // the partner goes on wandering
    return true;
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
  const area = () => ({ x: 0, y: 56, w: innerWidth, h: innerHeight - 56 });
  function visibleArea() { // the part not covered by the chat panel
    const a = area(), chat = document.body.classList.contains('chat-open') && innerWidth > 900 ? document.getElementById('main').getBoundingClientRect() : null;
    return chat ? { ...a, w: Math.max(200, chat.left - 8) } : a;
  }
  const zoomed = () => view.k > minK * 1.01;
  function clamp() { // keep the floor covering the area while zoomed; centred when it is smaller
    const a = visibleArea(), w = W * view.k, h = H * view.k;
    view.x = w <= a.w ? a.x + (a.w - w) / 2 : Math.min(a.x, Math.max(a.x + a.w - w, view.x));
    view.y = h <= a.h ? a.y + (a.h - h) / 2 : Math.min(a.y, Math.max(a.y + a.h - h, view.y));
    $root().classList.toggle('zoomed', zoomed());
  }
  function relayout() { const a = visibleArea(); if (a.w < 100 || a.h < 100) return false; minK = Math.min(a.w / W, a.h / H); return true; }
  function fit() {
    if (!relayout()) return;
    view.k = minK; clamp(); apply();
  }
  function relayoutSoon() { // window or chat panel changed size: refit the overview, or keep the zoom and re-clamp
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
  function click(t) {
    if (editing) return;
    const ch = t.closest('[data-char]'); if (ch) return memberInfo(ch.dataset.char);
    const r = t.closest('[data-rid]'); if (r) openRoom(r.dataset.rid);
  }
  function openRoom(rid) { // what clicking a place does (also used by the menus)
    if (rid === 'lobby') return loadChannel('general');
    if (rid === 'sched') return chan(SCHED_CH) ? loadChannel(SCHED_CH) : editSchedules();
    if (rid === 'arc') return archive().catch((err) => alert(err.message));
    if (rid === 'dorm') return dormInfo();
    if (rid === 'boss') { const b = bossName(); return b && memberInfo(b); }
    if (rid?.startsWith('desk:')) { const s = seatMap().get(+rid.slice(5)); return s ? memberInfo(s.name) : null; }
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
    const k = kindOf(a), sleep = a.continues?.[0], di = deskOf(name), boss = bossName() === name;
    const target = k === 'work' ? a.working.channel : k === 'sleep' ? sleep.channel : k === 'wait' ? calls.get(a.name)?.channel || null : null;
    const doing = k === 'work' ? `⌨ 正在處理 #${esc(a.working.channel)}（${esc(mins(a.working.started))}${a.working.queued ? `，還有 ${a.working.queued} 件排隊` : ''}）`
      : k === 'sleep' ? `😴 額度用完，${esc(fmtTime(sleep.at))} 在 #${esc(sleep.channel)} 自動繼續` : k === 'wait' ? `📣 在 #${esc(target || '')} 被 @，回覆後就不會再顯示`
      : k === 'idle' ? (a.kind === 'human' ? '💻 在線' : '🚶 沒有工作，在辦公室閒逛') : '🌙 不在（離線）';
    const seat = boss ? '🏢 角落的獨立辦公室' : di != null ? `🪑 ${di + 1} 號工位${isTemp(a) ? '（臨時，離開後讓出）' : ''}` : isTemp(a) ? '🪑 沒有空的工位，在茶水區等' : '';
    openForm({
      title: `${a.name}${a.name === me ? '（你）' : ''}`, okText: target ? `前往 #${target}` : '編輯標籤和頭貼',
      fields: [{ key: 'info', type: 'html', html: `<div style="display:flex;gap:12px;align-items:center">${avatarHtml(a.name, 'width:56px;height:56px;margin:0;font-size:22px')}<div>
        <div>${doing}</div><div class="st" style="margin-top:4px">${esc(labelOf(a))}${a.worker ? ' · 🤖 派工員' : ''}${a.project ? ' · 📁' + esc(a.project) : ''}${seat ? ' · ' + seat : ''}</div>
        ${a.status ? `<div style="font-size:13px;margin-top:4px">💬 ${esc(a.status)}</div>` : ''}${chips(a.roles || [])}</div></div>` }, ...lookField(name)],
      onSubmit: async (v) => { setLook(name, v.look); if (target) loadChannel(target); else setTimeout(() => editProfile(name), 50); },
    });
    document.getElementById('f_look')?.addEventListener('change', (e) => setLook(name, e.target.value)); // takes effect at once
  }
  function npcInfo(id) { // a wanderer: rename it, pick its chibi
    const n = L?.npcs?.find((x) => x.id === id);
    if (!n) return;
    const k = npcSim.get(id)?.mode || 'idle';
    const doing = k === 'work' ? '⌨ 在空的工位假裝工作' : k === 'sleep' ? '😴 在休息艙偷懶' : '🚶 到處閒逛';
    openForm({
      title: `🚶 ${n.name}`, okText: '儲存',
      fields: [{ key: 'info', type: 'html', html: `<div>${doing}</div><div class="st" style="margin-top:4px">閒逛人員：沒有真的在工作，只會用沒人用的工位和床。</div>` },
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
    openForm({ title: '😴 休息艙', okText: '關閉', fields: [{ key: 'd', type: 'html', html: list.length ? list.map((a) => `<div class="card" style="margin:4px 0"><b>${esc(a.name)}</b>：額度用完，${esc(fmtTime(a.continues[0].at))} 在 #${esc(a.continues[0].channel)} 自動繼續</div>`).join('') : '<div class="muted">現在沒有人在休息。派工員額度用完、等重置時會來這裡睡。</div>' }], onSubmit: async () => {} });
  }
  async function archive() {
    // one tab per project; the first five notes are exactly what a worker reads when it starts a new conversation there
    const projects = state.projects;
    if (!projects.length) return openForm({ title: '📚 交接筆記', okText: '關閉', fields: [{ key: 'n', type: 'html', html: '<div class="muted">還沒有專案</div>' }], onSubmit: async () => {} });
    const here = chan(state.channel)?.project;
    let cur = [here, localStorage.getItem('hub.arcTab')].find((n) => n && projects.some((p) => p.name === n)) || projects[0].name;
    const noteHtml = (n, i) => `<div class="card note" style="margin:6px 0${i >= 5 ? ';opacity:.6' : ''}"><div class="row" style="margin:0 0 4px"><b style="color:${color(n.author)}">${esc(n.author)}</b><span class="st" style="margin-left:auto">#${n.id} · ${fmtTime(n.created_at)}</span></div><div class="d" style="color:var(--text);max-height:14em;overflow:auto">${esc(n.content)}</div></div>`;
    openForm({ title: '📚 書櫃：交接筆記', okText: '關閉', fields: [{ key: 'notes', type: 'html', html: `<div class="tabbar" data-arctabs>${projects.map((p) => `<button type="button" data-arctab="${esc(p.name)}">📁 ${esc(p.title || p.name)}</button>`).join('')}</div><div data-arcbody style="height:56vh;overflow-y:auto;padding-right:4px"></div>` }], onSubmit: async () => {} });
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
    world.style.width = W + 'px'; world.style.height = H + 'px';
    scene = document.createElement('div'); layer = document.createElement('div'); // the floor and furniture, the people
    scene.className = 'oscene'; layer.className = 'olayer';
    world.append(scene, layer);
    buildScene();
    root.addEventListener('pointerdown', onDown);
    root.addEventListener('pointermove', onMove);
    root.addEventListener('pointerup', onUp);
    root.addEventListener('pointercancel', onUp);
    root.addEventListener('wheel', onWheel, { passive: false });
    api('GET', '/api/schedules').then((d) => { SCHED = Array.isArray(d) ? d : []; renderSoon(); }).catch(() => {}); // the schedule board
    const [d, art] = await Promise.all([api('GET', '/api/base-layout').catch(() => null), loadArt()]);
    L = d && typeof d === 'object' ? d : {}; ART = art;
    root.classList.toggle('bpix', !!ART?.pixelated);
    loaded = true;
    render(); fit();
    addEventListener('resize', relayoutSoon);
  }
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
  async function reloadArt() { // re-read art.json and every image (for trying out new art without reloading the page)
    ART = await loadArt(); $root().classList.toggle('bpix', !!ART?.pixelated);
    for (const st of chars.values()) st.look = null; // rebuild every figure
    render();
    return ART ? ART.name : '沒有素材，小人用 CSS 樣板';
  }
  function useArt(set) { // pick an art set folder under office-art/ ('' = office-art/art.json); remembered in this window
    try { if (set) localStorage.setItem('hub.officeArt', set); else localStorage.removeItem('hub.officeArt'); } catch {}
    return reloadArt();
  }
  setInterval(renderSoon, 30_000); // minutes on the tags, the schedule board
  const ownerOf = (rid) => (rid === 'boss' ? bossName() : rid?.startsWith('desk:') ? seatMap().get(+rid.slice(5))?.name || null : null); // who a desk belongs to (right-click menu)
  return { init, render: renderSoon, relayout: relayoutSoon, onEvent, fit, focus, openRoom, ownerOf, setEditing, reset, reloadArt, useArt, get editing() { return editing; } };
})();
