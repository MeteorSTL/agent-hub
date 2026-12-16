/* Agent Hub web page: everything around the office — the top bar, the team roster, the member card, the conversation
   panel, the dock, the big windows (tasks, projects, handoff notes, schedules, workers), search (Ctrl K),
   notifications and toasts. Talks to the hub over /api and listens on /api/events.
   A plain script on purpose: office.js and the desktop app use its globals (state, me, api, esc, loadChannel, openForm…). */

// ---------- basics ----------
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const store = {
  get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  json(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
};
const state = {
  channel: 'general', channels: [], messages: new Map(), agents: [], tasks: [], roles: [], projects: [], settings: {},
  unread: {}, replyTo: null, lastSeen: store.json('hub.lastSeen', {}), recent: store.json('hub.recent', []), drafts: store.json('hub.drafts', {}),
  mentions: [], feed: null, events: [], schedules: null, dispatch: null, memory: null, older: {}, lastNote: {}, notes: {},
};
let me = store.get('hub.name', '');
const BROADCAST = new Set(['all', 'everyone', 'here']);
const FIXED_CH = new Set(['general', '排程']); // can't be deleted or archived
const SCHED_CH = '排程';
const enc = encodeURIComponent;

const api = async (method, path, body) => {
  const r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json(); if (!r.ok) throw new Error(d.error); return d;
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => String(s || '').trim().toLowerCase().replace(/[^\p{L}\p{N}_.-]+/gu, '-').replace(/^-+|-+$/g, '');
const plain = (s) => String(s || '').replace(/```[\s\S]*?```/g, '[程式碼]').replace(/[*_`>#]/g, '').replace(/\s+/g, ' ').trim();
const saveSeen = () => store.set('hub.lastSeen', JSON.stringify(state.lastSeen));

// ---------- colours, names, avatars ----------
const PALETTE = ['#5865f2', '#eb459e', '#3ba55c', '#faa61a', '#ed4245', '#9b59b6', '#1abc9c', '#e67e22', '#3498db'];
const KNOWN = { claude: '#d97757', codex: '#10a37f', gemini: '#4285f4', system: '#6d7682' };
const hashOf = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.codePointAt(0)) >>> 0, 7);
const hashColor = (name) => PALETTE[hashOf(name) % PALETTE.length];
function color(name) {
  const a = agentOf(name);
  const role = a?.roles?.length && state.roles.find((r) => r.name === a.roles[0]);
  if (role) return role.color;
  const base = a?.base || String(name).replace(/-\d+$/, '');
  return KNOWN[name] || KNOWN[base] || hashColor(name);
}
const PCOLORS = ['#e2683c', '#c9922e', '#3d7be0', '#2fa58b', '#9b59b6', '#d14d8a', '#5b8c3a', '#7a6fd8', '#c0563d', '#2b8fb3'];
const projColor = (name) => PCOLORS[hashOf(name) % PCOLORS.length];
const initial = (name) => (name === 'system' ? '⚙' : [...String(name)][0]?.toUpperCase() || '?');
const agentOf = (name) => state.agents.find((a) => a.name === name);
const chan = (name) => state.channels.find((c) => c.name === name);
const proj = (name) => name && state.projects.find((p) => p.name === name);
// an archived project shows only in the projects panel's archive: its channels, tasks, notes and messages stay out of the rest
const shelved = (project) => !!proj(project)?.archived;
const liveCh = (name) => { const c = chan(name); return !!c && !shelved(c.project); };
const roleColor = (name) => state.roles.find((r) => r.name === name)?.color;
// what the small line under a name shows: the member's label, else the default identity
const labelOf = (a) => a?.label || (a?.kind === 'human' ? '人類' : a?.base || 'AI');
// Offline auto-numbered sessions (codex-2, codex-3…) are just released name slots: hidden everywhere.
const isSlot = (a) => a.kind !== 'human' && !a.online && !a.worker && a.name !== a.base && /^.+-\d+$/.test(a.name) && a.name.startsWith(a.base + '-');
const isTemp = (a) => a.kind !== 'human' && !a.worker && !!a.base && a.name !== a.base && a.name.startsWith(a.base + '-') && /-\d+$/.test(a.name);
const people = () => state.agents.filter((a) => a.name !== 'system' && !isSlot(a));
function avatarHtml(name, cls = '', o = {}) {
  const url = o.src !== undefined ? o.src : agentOf(name)?.avatar;
  const st = o.st ? ` data-st="${o.st}"` : '';
  const ic = o.ic ? `<i class="ic">${o.ic}</i>` : '';
  return url ? `<span class="av img ${cls}"${st}><img src="${esc(url)}" alt="">${ic}</span>`
    : `<span class="av ${cls}" style="--c:${color(name)}"${st}>${esc(initial(name))}${ic}</span>`;
}
function ptag(name, { btn = false, short = false } = {}) {
  const p = proj(name); if (!p) return '';
  const t = esc(p.title || p.name);
  return `<${btn ? 'button type="button"' : 'span'} class="ptag" data-proj="${esc(p.name)}" style="--pc:${projColor(p.name)}" title="專案：${t}">${short ? '' : '📁 '}${t}</${btn ? 'button' : 'span'}>`;
}
const CHEV = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'; // a small chevron pointing down; rotate it for other directions
const chIcon = (c) => (c?.archived ? '📦' : c?.roles?.length ? '🔒' : '#');
const chips = (roles) => (roles?.length ? `<div class="chips">${roles.map((r) => `<span class="chip"><i style="background:${roleColor(r)}"></i>${esc(r)}</span>`).join('')}</div>` : '');

// ---------- time ----------
const pad = (n) => String(n).padStart(2, '0');
const hm = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
function fmtTime(ms) { return (sameDay(ms, Date.now()) ? '今天 ' : new Date(ms).toLocaleDateString() + ' ') + hm(ms); }
function dayWord(t) { return sameDay(t, Date.now()) ? '今天' : sameDay(t, Date.now() + 86400000) ? '明天' : sameDay(t, Date.now() - 86400000) ? '昨天' : `${new Date(t).getMonth() + 1}/${new Date(t).getDate()}`; }
const whenAt = (t) => (sameDay(t, Date.now()) ? '' : dayWord(t) + ' ') + hm(t);
function ago(t) {
  if (!t) return '';
  const s = (Date.now() - t) / 1000;
  if (s < 60) return '剛剛';
  if (s < 3600) return `${Math.floor(s / 60)} 分鐘前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小時前`;
  return dayWord(t) === '昨天' ? '昨天' : dayWord(t);
}
function agoShort(t) {
  if (!t) return '';
  const s = (Date.now() - t) / 1000;
  return s < 60 ? '剛剛' : s < 3600 ? `${Math.floor(s / 60)} 分` : s < 86400 ? `${Math.floor(s / 3600)} 小時` : dayWord(t);
}
const dur = (t) => { const m = Math.floor((Date.now() - t) / 60000); return m < 1 ? '不到 1 分鐘' : m < 60 ? `${m} 分鐘` : `${Math.floor(m / 60)} 小時 ${m % 60} 分`; };
const mins = dur; // office.js
function dayLabel(t) { const w = '日一二三四五六'[new Date(t).getDay()]; return sameDay(t, Date.now()) ? '今天' : sameDay(t, Date.now() - 86400000) ? '昨天' : `${new Date(t).getMonth() + 1} 月 ${new Date(t).getDate()} 日（${w}）`; }

// ---------- images ----------
// crop to a centered square and shrink, so avatars stay small (~10-30KB)
function resizeImage(file, size = 256) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(img.width, img.height);
      const c = document.createElement('canvas'); c.width = c.height = size;
      c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
      URL.revokeObjectURL(img.src);
      const webp = c.toDataURL('image/webp', 0.85);
      resolve(webp.startsWith('data:image/webp') ? webp : c.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error('無法讀取這張圖片'));
    img.src = URL.createObjectURL(file);
  });
}
// Big photos are scaled down before sending (max 2560px, server limit 10MB). Small files are sent as-is.
function prepImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const max = 2560;
      if (img.width <= max && img.height <= max && file.size <= 4 * 1024 * 1024) {
        const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(new Error('無法讀取這張圖片')); r.readAsDataURL(file);
      } else {
        const k = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        const webp = c.toDataURL('image/webp', 0.9);
        resolve(webp.startsWith('data:image/webp') ? webp : c.toDataURL('image/jpeg', 0.9));
      }
      URL.revokeObjectURL(img.src);
    };
    img.onerror = () => reject(new Error('無法讀取這張圖片'));
    img.src = URL.createObjectURL(file);
  });
}
function showImage(src) { const v = $('#viewer'); v.querySelector('img').src = src; v.querySelector('a').href = src; v.classList.add('on'); }

function md(text) {
  const blocks = [];
  let s = String(text).replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => { blocks.push(code.replace(/\n$/, '')); return `\u0000${blocks.length - 1}\u0000`; });
  s = esc(s)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|\n)&gt; ?([^\n]*)/g, '$1<blockquote>$2</blockquote>')
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|[^\w/])@([\p{L}\p{N}_.-]+)/gu, (_, pre, n) => {
      const rc = roleColor(n.toLowerCase());
      return `${pre}<span class="ment-t" ${rc ? `style="background:${rc}2e;color:${rc}"` : ''}>@${n}</span>`;
    });
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<pre><code>${esc(blocks[i])}</code></pre>`).replace(/<\/blockquote>\n/g, '</blockquote>');
}

// ---------- day / night ----------
const darkMq = matchMedia('(prefers-color-scheme: dark)');
const themePref = () => store.get('hub.theme', 'auto');
function applyTheme() {
  const p = themePref(), dark = p === 'dark' || (p === 'auto' && darkMq.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const b = $('#htheme'); if (b) { b.textContent = dark ? '☀️' : '🌙'; b.title = dark ? '換成白天（淺色）' : '換成夜晚（深色）'; }
}
function setTheme(p) { store.set('hub.theme', p); applyTheme(); }
const toggleTheme = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
darkMq.addEventListener?.('change', applyTheme);
applyTheme();

// ---------- who is doing what ----------
const myRoles = () => agentOf(me)?.roles || [];
const reachesMe = (m) => !!me && m.author !== me && m.mentions.some((x) => x === me || BROADCAST.has(x) || myRoles().includes(x));
const unreadMentions = () => state.mentions.filter((m) => m.id > (state.lastSeen[m.channel] || 0));
function asks() { // AI members whose @-me hasn't been read yet: name -> their newest such message
  const map = new Map();
  for (const m of unreadMentions()) { const a = agentOf(m.author); if (a && a.kind !== 'human' && !map.has(a.name)) map.set(a.name, m); }
  return map;
}
function stOf(a, ask = asks()) { // work | sleep | call (asked you something) | idle | off
  if (!a) return 'off';
  if (a.working) return 'work';
  if (a.continues?.length) return 'sleep';
  if (ask.has(a.name)) return 'call';
  return a.online || a.worker ? 'idle' : 'off'; // a dispatch worker with nothing to do is always around
}
const TYPE_TITLE = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini（agy）' };
const workerOf = (name) => state.dispatch?.workers?.find((w) => w.name === name);
function activityHtml(a, st, ask) {
  if (st === 'work') return `⌨ <b>#${esc(a.working.channel)}</b> · ${dur(a.working.started)}${a.working.queued ? ` · 排隊 ${a.working.queued}` : ''}`;
  if (st === 'sleep') { const c = a.continues[0]; return `💤 ${whenAt(c.at)} 回 #${esc(c.channel)} 繼續`; }
  if (st === 'call') return `📣 在 #${esc(ask.get(a.name).channel)} 找你`;
  if (st === 'idle') {
    if (a.name === me) { const n = unreadMentions().length; return n ? `📣 ${n} 則 @你還沒看` : '💻 在線'; }
    if (a.kind === 'human') return '💻 在線';
    return a.status ? `💬 ${esc(a.status)}` : a.worker ? '🚶 待命中' : '🚶 在線，沒有工作';
  }
  return `🌙 ${a.last_seen ? ago(a.last_seen) + '離開' : '離線'}`;
}

// ---------- modal form ----------
// fields: {key, label, type: text|textarea|color|checkbox|checks|select|html|avatar, value, options:[{value,label,color}], hint, placeholder}
function openForm({ title, fields, okText = '儲存', deletable = false, deleteText = '刪除', deleteConfirm = '確定要刪除嗎？', required = false, cancelText = '取消', onSubmit }) {
  const form = $('#dlgform');
  fields = fields.filter(Boolean);
  form.innerHTML = `<h3>${esc(title)}</h3>` + fields.map((f) => {
    const id = 'f_' + f.key;
    if (f.type === 'html') return `<div class="f">${f.label ? `<span class="flabel">${esc(f.label)}</span>` : ''}${f.html}</div>`;
    if (f.type === 'checkbox') return `<label class="f inline"><input type="checkbox" id="${id}" ${f.value ? 'checked' : ''}> ${esc(f.label)}</label>${f.hint ? `<small style="color:var(--ink3);margin-top:-8px">${esc(f.hint)}</small>` : ''}`;
    if (f.type === 'avatar') return `<label class="f">${esc(f.label)}<div class="avedit"><span id="${id}_prev">${avatarHtml(f.name, 'l', { src: f.value || null })}</span><div class="col2"><input type="file" id="${id}" accept="image/png,image/jpeg,image/webp,image/gif"><label class="f inline"><input type="checkbox" id="${id}_rm"> 移除頭貼</label></div></div></label>`;
    let input;
    if (f.type === 'textarea') input = `<textarea id="${id}" rows="${f.rows || 3}" placeholder="${esc(f.placeholder || '')}">${esc(f.value || '')}</textarea>`;
    else if (f.type === 'color') input = `<input type="color" id="${id}" value="${esc(f.value || '#5865f2')}">`;
    else if (f.type === 'select') input = `<select id="${id}">${f.options.map((o) => `<option value="${esc(o.value)}" ${o.value === (f.value ?? '') ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
    else if (f.type === 'checks') input = `<div class="checks" id="${id}">${f.options.length ? f.options.map((o) => `<label><input type="checkbox" value="${esc(o.value)}" ${(f.value || []).includes(o.value) ? 'checked' : ''}>${o.color ? `<i style="width:10px;height:10px;border-radius:50%;background:${o.color}"></i>` : ''}${esc(o.label)}</label>`).join('') : `<span style="color:var(--ink3)">${esc(f.empty || '（沒有選項）')}</span>`}</div>`;
    else input = `<input id="${id}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}" ${f.readonly ? 'readonly style="opacity:.6"' : ''}${f.list ? ` list="${id}_dl" autocomplete="off"` : ''}>${f.list ? `<datalist id="${id}_dl">${f.list.map((o) => `<option value="${esc(o)}">`).join('')}</datalist>` : ''}`;
    return `<label class="f">${esc(f.label)}${f.hint ? ` <small>${esc(f.hint)}</small>` : ''}${input}</label>`;
  }).join('') + `<div class="err" id="dlgerr"></div><div class="btns">${deletable ? `<button type="button" class="del" id="dlgdel">${esc(deleteText)}</button>` : ''}<button type="button" class="cancel" id="dlgcancel">${esc(cancelText)}</button><button class="ok" value="ok">${esc(okText)}</button></div>`;
  const d = $('#dlg');
  const read = () => Object.fromEntries(fields.filter((f) => f.type !== 'html').map((f) => {
    const el = $('#f_' + f.key);
    if (f.type === 'checkbox') return [f.key, el.checked];
    if (f.type === 'avatar') return [f.key, { file: el.files[0] || null, remove: $('#f_' + f.key + '_rm').checked }];
    if (f.type === 'checks') return [f.key, [...el.querySelectorAll('input:checked')].map((i) => i.value)];
    return [f.key, el.value.trim()];
  }));
  const run = async (values) => {
    const ok = form.querySelector('.ok'); ok.disabled = true;
    try { await onSubmit(values); if (form.dataset.gen === gen) d.close(); } catch (e) { $('#dlgerr').textContent = e.message; } finally { ok.disabled = false; }
  };
  const gen = String(Math.random()); form.dataset.gen = gen; // a submit that opens another form must not close it
  form.onsubmit = (e) => { e.preventDefault(); run(read()); };
  $('#dlgcancel').onclick = () => d.close();
  $('#dlgcancel').style.display = required ? 'none' : '';
  d.oncancel = required ? (e) => e.preventDefault() : null;
  if (deletable) $('#dlgdel').onclick = () => { if (confirm(deleteConfirm)) run({ __delete: true }); };
  for (const f of fields.filter((x) => x.type === 'avatar')) {
    $('#f_' + f.key).onchange = (e) => {
      const file = e.target.files[0];
      if (file) { $('#f_' + f.key + '_prev').innerHTML = avatarHtml(f.name, 'l', { src: URL.createObjectURL(file) }); $('#f_' + f.key + '_rm').checked = false; }
    };
  }
  if (!d.open) d.showModal();
  form.querySelector('input:not([readonly]):not([type=checkbox]):not([type=file]),textarea')?.focus();
}
const closeForm = () => $('#dlg').open && $('#dlg').close();

// ---------- top bar ----------
let hlFilter = null, hoverName = null; // which members the office lights up: a status filter, or the roster row under the mouse
function applyHighlight() {
  const names = hlFilter ? people().filter((a) => stOf(a) === hlFilter && !(hlFilter === 'idle' && a.kind === 'human')).map((a) => a.name) : hoverName ? [hoverName] : null;
  window.office?.highlight?.(names);
}
function renderHud() {
  const ps = people(), ask = asks();
  const n = { work: 0, idle: 0, sleep: 0 };
  for (const a of ps) { const s = stOf(a, ask); if (s === 'work') n.work++; else if (s === 'sleep') n.sleep++; else if (s === 'idle' && a.kind !== 'human') n.idle++; }
  const um = unreadMentions().length;
  const pill = (k, cls, text, title) => `<button class="stp ${cls}${hlFilter === k ? ' on' : ''}" data-hl="${k}" title="${title}">${text}</button>`;
  let html = '';
  if (n.work) html += pill('work', 'st-work', `⌨ ${n.work} 工作中`, '在辦公室標出正在工作的人（再按一次取消）');
  if (um) html += pill('call', 'st-call', `📣 ${um} 找你`, '有人 @ 你，還沒看');
  if (n.idle) html += pill('idle', 'st-idle', `🚶 ${n.idle} 閒著`, '在辦公室標出沒事做的 AI（再按一次取消）');
  if (n.sleep) html += pill('sleep', 'st-sleep', `💤 ${n.sleep} 等額度`, '額度用完、等重置後自動繼續（再按一次取消）');
  $('#hstats').innerHTML = html || `<span class="st-none">${ps.some((a) => a.online && a.name !== me) ? '☕ 大家都閒著' : '🌙 大家都不在'}</span>`;
  if (hlFilter && hlFilter !== 'call' && !html.includes(`data-hl="${hlFilter}"`)) { hlFilter = null; applyHighlight(); }
  $('#hbelln').hidden = !um; $('#hbelln').textContent = um > 99 ? '99+' : um;
  $('#meav').innerHTML = me ? avatarHtml(me, 's') : '';
  $('#mename').textContent = me;
}
$('#hstats').onclick = (e) => {
  const b = e.target.closest('[data-hl]'); if (!b) return;
  if (b.dataset.hl === 'call') return openNotif('me');
  hlFilter = hlFilter === b.dataset.hl ? null : b.dataset.hl;
  renderHud(); renderRoster(); applyHighlight();
};
$('#hc').onclick = () => openPal();
$('#htheme').onclick = toggleTheme;
$('#hbell').onclick = () => (isNotifOpen() ? closeNotif() : openNotif());
$('#hroster').onclick = () => setShowRoster(!document.body.classList.contains('show-roster'));
function setShowRoster(on) { document.body.classList.toggle('show-roster', on); $('#hroster').classList.toggle('on', on); } // narrow screens: the team list full-screen
$('#hme').onclick = (e) => {
  const r = e.currentTarget.getBoundingClientRect(), p = themePref();
  openCtx(r.right - 220, r.bottom + 6, `${me}（你）`, [
    { icon: '🖼', label: '我的頭貼和標籤', run: () => editProfile(me) },
    { icon: '✏️', label: '改名', run: renameMe },
    '-',
    { icon: '☀️', label: '白天（淺色）', chk: p === 'light', run: () => setTheme('light') },
    { icon: '🌙', label: '夜晚（深色）', chk: p === 'dark', run: () => setTheme('dark') },
    { icon: '🖥', label: '跟電腦設定一樣', chk: p === 'auto', run: () => setTheme('auto') },
    '-',
    { icon: '🏷', label: '身分組', run: editRoles },
    { icon: '⚙', label: '設定', run: editSettings },
  ]);
};
$('#brand').onclick = () => window.office?.fit();

// ---------- team roster ----------
const ST_LABEL = { work: '工作中', call: '找你', idle: '在線', sleep: '休息', off: '不在' };
function renderRoster() {
  const ask = asks(), ps = people();
  $('#edgeL').classList.toggle('alert', ask.size > 0); // the hidden team list's edge lights up when someone is calling you
  const groups = { work: [], call: [], idle: [], sleep: [], off: [] };
  for (const a of ps) groups[stOf(a, ask)].push(a);
  const showOff = store.get('hub.showOff', '1') === '1';
  let html = '';
  for (const k of ['work', 'call', 'idle', 'sleep', 'off']) {
    const list = groups[k].sort((x, y) => (x.kind === 'human') - (y.kind === 'human') || x.name.localeCompare(y.name));
    if (!list.length) continue;
    html += `<div class="rsec">${ST_LABEL[k]} ${list.length}${k === 'off' && !showOff ? '（已收起）' : ''}</div>`;
    if (k === 'off' && !showOff) continue;
    html += list.map((a) => {
      const w = workerOf(a.name);
      const tags = `${a.label && a.label !== a.name ? `<span class="tag">${esc(a.label)}</span>` : ''}${a.name === me ? '<span class="tag">你</span>' : ''}${isTemp(a) ? '<span class="tag">臨時</span>' : ''}${a.worker ? '<span title="派工員：被 @ 時自動在背景開工">🤖</span>' : ''}`;
      const dim = hlFilter && hlFilter !== 'call' && (k !== hlFilter || (hlFilter === 'idle' && a.kind === 'human'));
      return `<div class="mem${cardName === a.name ? ' sel' : ''}${dim ? ' dim' : ''}" data-member="${esc(a.name)}" title="${esc(a.name)}${w && !w.enabled ? '（派工員停用中）' : ''}">${avatarHtml(a.name, '', { st: k, ic: k === 'sleep' ? '💤' : k === 'call' ? '📣' : '' })}<div><div class="nm"><span class="x">${esc(a.name)}</span>${tags}</div><div class="ac ${k}">${activityHtml(a, k, ask)}</div></div></div>`;
    }).join('');
  }
  $('#rlist').innerHTML = html || '<div class="nempty">還沒有成員</div>';
  $('#rcount').textContent = `${ps.length} 人 · ${ps.filter((a) => a.online).length} 在線`;
}
$('#rlist').onclick = (e) => { const m = e.target.closest('[data-member]'); if (m) openMember(m.dataset.member, { locate: true }); };
$('#rlist').onmouseover = (e) => { const n = e.target.closest('[data-member]')?.dataset.member || null; if (n !== hoverName) { hoverName = n; if (!hlFilter) applyHighlight(); } };
$('#rlist').onmouseleave = () => { hoverName = null; if (!hlFilter) applyHighlight(); };
function setRosterMini(on) {
  $('#roster').classList.toggle('mini', on);
  $('#rmini').textContent = on ? '»' : '«'; $('#rmini').title = on ? '展開團隊列表' : '收成頭像列';
  store.set('hub.rmini', on ? '1' : '0');
}
$('#rmini').onclick = () => setRosterMini(!$('#roster').classList.contains('mini'));
$('#rmenu').onclick = (e) => {
  const r = e.currentTarget.getBoundingClientRect(), off = store.get('hub.showOff', '1') === '1';
  openCtx(r.left, r.bottom + 6, '團隊', [
    { icon: '🏷', label: '身分組', hint: `${state.roles.length} 個`, run: editRoles },
    { icon: '🌙', label: '顯示不在的成員', chk: off, run: () => { store.set('hub.showOff', off ? '0' : '1'); renderRoster(); } },
    ahItems()[0],
    '-',
    { icon: '🪑', label: '調整座位', run: () => toggleSeats(true) },
  ]);
};

// ---------- member card ----------
let cardName = null, cardRecent = null;
function openMember(name, { locate = false } = {}) {
  if (!name) return;
  if (name.startsWith('npc:')) return window.office?.npcInfo?.(name.slice(4));
  if (!agentOf(name)) return;
  const fresh = cardName !== name || $('#card').hidden;
  cardName = name;
  $('#card').hidden = false;
  if (fresh) {
    cardRecent = null; renderCard(true);
    api('GET', `/api/search?author=${enc(name)}&limit=3`).then((l) => { if (cardName === name) { cardRecent = notShelved(l); renderCardRecent(); } }).catch(() => {});
  }
  if (locate) window.office?.locate?.(name, { zoom: false }); // a flash where they are (the 📍 button zooms in)
  renderRoster();
  setShowRoster(false);
}
function closeMember() { if (!cardName) return; cardName = null; $('#card').hidden = true; renderRoster(); }
function cardChannels(a) { // conversations this member can see (and post in)
  return state.channels.filter((c) => !c.archived && (a.kind === 'human' || !c.roles.length || c.roles.some((r) => a.roles.includes(r))));
}
function renderCard(full = false) {
  const a = agentOf(cardName);
  if (!a) return closeMember();
  const st = stOf(a), seat = window.office?.seatOf?.(a.name), w = workerOf(a.name);
  const kind = a.kind === 'human' ? '👤 人類' : a.worker ? `🤖 派工員${w ? ' · ' + (TYPE_TITLE[w.type] || w.type) : ''}` : `🧠 ${esc(a.base)} 對話`;
  const seatText = !seat ? '' : seat.boss ? ' · 🏢 角落辦公室' : seat.desk != null ? ` · 🪑 ${seat.desk + 1} 號工位${seat.temp ? '（臨時）' : ''}` : seat.temp ? ' · 🪑 沒有空位，在茶水區等' : '';
  const hd = `<div class="hd">${avatarHtml(a.name, 'l', { st })}<div style="min-width:0;flex:1"><div class="nm"><span style="overflow:hidden;text-overflow:ellipsis">${esc(a.name)}</span>${a.label && a.label !== a.name ? `<span class="tag">${esc(a.label)}</span>` : ''}${a.name === me ? '<span class="tag">你</span>' : ''}<span class="sp"></span><button class="ib" data-cact="close" title="關閉（Esc）">✕</button></div><div class="sub">${kind}${seatText}</div>${chips(a.roles)}</div></div>`;
  let box;
  if (st === 'work') box = `<div class="stbox work"><div style="flex:1"><div class="big">⌨ 正在處理 #${esc(a.working.channel)}</div><div class="small">已經 ${dur(a.working.started)}${a.working.queued ? ` · 後面還有 ${a.working.queued} 件排隊` : ''}</div></div>${a.worker ? '<button class="btn warn sm" data-cact="stop">⏹ 停止</button>' : ''}</div>`;
  else if (st === 'sleep') { const c = a.continues[0]; box = `<div class="stbox sleep"><div style="flex:1"><div class="big">💤 額度用完，在休息</div><div class="small">${whenAt(c.at)} 回 #${esc(c.channel)} 自動繼續</div></div><button class="btn sm ghost" data-cact="cancel" data-ch2="${esc(c.channel)}">取消</button></div>`; }
  else if (st === 'call') { const m = asks().get(a.name); box = `<div class="stbox call"><div style="flex:1"><div class="big">📣 在 #${esc(m.channel)} 找你</div><div class="small">${esc(plain(m.content).slice(0, 70))}</div></div><button class="btn sm" data-cact="goask">去看</button></div>`; }
  else if (st === 'idle') box = `<div class="stbox idle"><div class="big">${a.name === me ? '💻 這是你' : a.kind === 'human' ? '💻 在線' : a.worker ? '🚶 待命中，被 @ 就會開工' : '🚶 在線，現在沒有工作'}</div></div>`;
  else box = `<div class="stbox"><div class="big">🌙 不在${a.last_seen ? ` · ${ago(a.last_seen)}離開` : ''}</div></div>`;
  const say = a.status ? `<div class="say">💬 ${a.kind === 'human' ? '狀態' : '它說'}：${esc(a.status)}</div>` : '';
  const target = a.working?.channel || a.continues?.[0]?.channel;
  const acts = `${target ? `<button class="btn" data-cact="go" data-ch2="${esc(target)}">💬 到 #${esc(target)}</button>` : ''}<button class="btn" data-cact="locate">📍 在辦公室找出來</button><button class="btn" data-cact="more">⋯ 更多</button>`;
  if (full) {
    const chs = cardChannels(a);
    const def = [a.working?.channel, a.continues?.[0]?.channel, a.project, state.channel, 'general'].find((n) => n && chs.some((c) => c.name === n));
    const human = a.kind === 'human';
    const assign = a.name === me ? '' : `<div class="assign"><div class="lbl" style="margin:0">${human ? `留言給 ${esc(a.name)}` : '交代工作'}</div><textarea id="ctext" rows="2" placeholder="${human ? '想跟他說什麼…' : `例如：幫我看一下…（會在選的對話裡 @${esc(a.name)}）`}"></textarea><div class="row"><select id="cch" title="在哪個對話說">${chs.map((c) => `<option value="${esc(c.name)}" ${c.name === def ? 'selected' : ''}>在 #${esc(c.name)}</option>`).join('')}</select><span class="sp"></span><span class="done" id="cdone"></span><button class="btn pri sm" id="csend">@${esc(a.name)} 送出</button></div></div>`;
    $('#card').innerHTML = `<div id="chd">${hd}</div><div id="cst">${box}${say}</div>${assign}<div id="crecent"></div><div class="acts" id="cacts">${acts}</div>`;
    renderCardRecent();
  } else {
    $('#chd').innerHTML = hd; $('#cst').innerHTML = box + say; $('#cacts').innerHTML = acts;
  }
}
function renderCardRecent() {
  const el = $('#crecent'); if (!el) return;
  el.innerHTML = !cardRecent ? '' : cardRecent.length
    ? `<div class="lbl">最近說的話</div><div class="recent">${cardRecent.map((m) => `<div data-mjump="${m.id}" data-mch="${esc(m.channel)}" title="跳到這則訊息"><span>${agoShort(m.created_at)}</span><span><b>#${esc(m.channel)}</b>　${esc(plain(m.content).slice(0, 90) || (m.images?.length ? '[圖片]' : ''))}</span></div>`).join('')}</div>`
    : '<div class="faint" style="font-size:12px">還沒說過話</div>';
}
async function sendAssign() {
  const a = agentOf(cardName), t = $('#ctext'), ch = $('#cch')?.value, text = t?.value.trim();
  if (!a || !text || !ch) return t?.focus();
  $('#csend').disabled = true;
  try {
    await api('POST', '/api/messages', { channel: ch, author: me, content: `@${a.name} ${text}`, kind_of_author: 'human' });
    t.value = ''; $('#cdone').textContent = `✓ 已送到 #${ch}`;
    if (state.channel !== ch || !chatOpen()) loadChannel(ch, { quiet: true }).then(() => setChat(true));
  } catch (e) { alert('送出失敗：' + e.message); }
  $('#csend').disabled = false;
}
$('#card').addEventListener('click', (e) => {
  if (e.target.closest('#csend')) return sendAssign();
  const j = e.target.closest('[data-mjump]'); if (j) return jumpToMessage(j.dataset.mch, Number(j.dataset.mjump));
  const b = e.target.closest('[data-cact]'); if (!b) return;
  const a = agentOf(cardName); if (!a) return;
  const act = b.dataset.cact;
  if (act === 'close') closeMember();
  else if (act === 'stop') stopWork(a.name);
  else if (act === 'cancel') cancelContinue(a.name, b.dataset.ch2);
  else if (act === 'goask') { const m = asks().get(a.name); if (m) jumpToMessage(m.channel, m.id); }
  else if (act === 'go') loadChannel(b.dataset.ch2);
  else if (act === 'locate') window.office?.locate?.(a.name);
  else if (act === 'more') { const r = b.getBoundingClientRect(); openCtx(r.left, r.bottom + 6, a.name, memberMenu(a.name).filter((it) => !it || it === '-' || it.label !== '打開成員卡')); }
});
$('#card').addEventListener('keydown', (e) => { if (e.target.id === 'ctext' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendAssign(); } });
function stopWork(name) { if (confirm(`停止 ${name} 目前的工作？`)) api('POST', '/api/dispatch/stop', { name }).catch((err) => alert(err.message)); }
function cancelContinue(name, channel) {
  api('POST', '/api/dispatch/cancel', { name, channel }).then(() => api('GET', '/api/agents')).then((d) => { state.agents = d; renderPeople(); }).catch((err) => alert(err.message));
}
function kickMember(name) {
  const a = agentOf(name); if (!a) return;
  const ask = a.kind !== 'human'
    ? `把 ${name} 移出工作群？\n\n這個對話之後不能再使用 agent-hub 工具（AI 會收到「已被移除」的提示）。名字會空出來給新對話使用，訊息紀錄會保留。`
    : `把 ${name} 從成員列表移除？（如果那個人的網頁還開著，重新整理後會再出現）`;
  if (confirm(ask)) api('POST', '/api/agents/kick', { name, by: me }).then(() => { if (cardName === name) closeMember(); }).catch((err) => alert(err.message));
}

// ---------- the conversation panel ----------
const chatOpen = () => document.body.classList.contains('chat-open');
function setChat(open) {
  const was = chatOpen();
  if (open) setShowRoster(false);
  document.body.classList.toggle('chat-open', open);
  store.set('hub.chat', open ? '1' : '0');
  if (open && !was) { pushRecent(state.channel); markSeen(state.channel); renderMessages.done = false; renderMessages(); renderChatBits(); renderUnread(); setTimeout(() => $('#input').focus(), 0); }
  if (!open) closePicker();
  if (open !== was) { renderDock(); window.office?.render(); }
}
// quiet: switch the panel's conversation without opening it or moving the office camera (start-up, the desktop app)
let loadTok = 0;
async function loadChannel(name, { quiet = false } = {}) {
  if (!chan(name)) name = 'general';
  saveDraft();
  const tok = ++loadTok;
  if (!quiet) { setChat(true); window.office?.focus(name); closeSheet(); }
  if (state.channel !== name) setReply(null);
  state.channel = name;
  pushRecent(name);
  closePicker();
  renderChatBits(); restoreDraft();
  const msgs = await api('GET', `/api/messages?channel=${enc(name)}&limit=120`);
  if (tok !== loadTok) return;
  for (const m of msgs) state.messages.set(m.id, m);
  state.older[name] = msgs.length >= 120;
  if (chatOpen() || quiet) markSeen(name);
  store.set('hub.channel', name);
  renderMessages.done = false;
  renderMessages(); renderChatBits(); renderUnread(); // what was unread here is read now: badges, 📣, the team list
}
async function loadOlder(keep = true) {
  const ch = state.channel;
  let oldest = Infinity;
  for (const m of state.messages.values()) if (m.channel === ch && m.id < oldest) oldest = m.id;
  if (!isFinite(oldest)) return;
  const box = $('#messages'), h = box.scrollHeight, top = box.scrollTop;
  const msgs = await api('GET', `/api/messages?channel=${enc(ch)}&before=${oldest}&limit=150`);
  for (const m of msgs) state.messages.set(m.id, m);
  state.older[ch] = msgs.length >= 150;
  if (keep && ch === state.channel) { renderMessages(); box.scrollTop = box.scrollHeight - h + top; }
}
async function jumpToMessage(ch, id) {
  if (!chan(ch)) return;
  if (state.channel !== ch || !chatOpen()) await loadChannel(ch);
  for (let n = 0; !state.messages.has(id) && state.older[ch] && n < 20; n++) await loadOlder(false);
  renderMessages(); jumpTo(id);
}
function jumpTo(id) {
  const el = $('#m' + id); if (!el) return;
  el.scrollIntoView({ block: 'center' }); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}
function markSeen(ch) {
  let last = chan(ch)?.last_id || 0;
  for (const m of state.messages.values()) if (m.channel === ch && m.id > last) last = m.id;
  if (last > (state.lastSeen[ch] || 0)) { state.lastSeen[ch] = last; saveSeen(); }
  state.unread[ch] = 0;
}
function markRead(names) {
  for (const n of names) { state.unread[n] = 0; const last = chan(n)?.last_id; if (last) state.lastSeen[n] = Math.max(state.lastSeen[n] || 0, last); }
  saveSeen(); renderUnread();
}
function pushRecent(name) { // the row of tabs keeps its order; a new conversation goes in front
  if (state.recent.includes(name)) return;
  state.recent = [name, ...state.recent].slice(0, 8);
  store.set('hub.recent', JSON.stringify(state.recent));
}
function dropRecent(name) { state.recent = state.recent.filter((n) => n !== name); store.set('hub.recent', JSON.stringify(state.recent)); renderTabs(); }
function closeTab(name) { // closing the open conversation moves to the tab beside it; with no tab left the chat folds away
  if (name !== state.channel) return dropRecent(name);
  const tabs = state.recent.filter(liveCh), i = tabs.indexOf(name), next = tabs[i + 1] || tabs[i - 1];
  dropRecent(name);
  if (next) loadChannel(next); else setChat(false);
}
function renderChatBits() { renderChatHead(); renderTabs(); renderWorking(); renderComposer(); }
function renderChatHead() {
  const c = chan(state.channel);
  $('#chicon').textContent = chIcon(c);
  $('#chname').textContent = state.channel;
  $('#chproj').innerHTML = c?.project ? ptag(c.project, { btn: true }) + `<span class="crumb">${CHEV}</span>` : ''; // 📁 project › conversation
  $('#chtopic').hidden = !c?.topic; $('#chtopic').textContent = c?.topic || '';
  $('#chsw').title = c?.roles?.length ? `切換對話（這個對話限：${c.roles.map((r) => '@' + r).join(' ')}）` : '切換對話';
}
// a tab's name; a short ending such as "-成果" stays whole when the rest has to be cut to "…"
const tabName = (n) => { const m = n.match(/^(.+?)(-[^-]{1,4})$/); return `<span class="nm"><span class="n">${esc(m ? m[1] : n)}</span>${m ? `<span>${esc(m[2])}</span>` : ''}</span>`; };
function renderTabs() {
  const working = new Set(state.agents.map((a) => a.working?.channel).filter(Boolean));
  const tabs = state.recent.filter(liveCh);
  $('#chtabs').innerHTML = tabs.map((n) => {
    const c = chan(n), u = state.unread[n] || 0;
    return `<button class="ct${n === state.channel ? ' on' : ''}${u ? ' unread' : ''}" data-ch="${esc(n)}" title="${esc(c.topic || '#' + n)}">${working.has(n) ? '<span class="wdot" title="有人在做"></span>' : ''}${chIcon(c)}${tabName(n)}${u ? `<span class="cnt">${u > 99 ? '99+' : u}</span>` : ''}${n === state.channel ? '' : `<span class="cx" data-untab="${esc(n)}" title="從這排拿掉">✕</span>`}</button>`;
  }).join('');
  const r = $('#chtabs'), on = r.querySelector('.ct.on');
  r.classList.add('measure'); // tabs may shrink, but never below their full width or 104px, whichever is less
  for (const b of r.querySelectorAll('.ct:not(.on)')) b.style.minWidth = Math.min(b.offsetWidth, 104) + 'px';
  r.classList.remove('measure');
  // keep the open conversation's tab in view
  if (on) {
    if (on.offsetLeft < r.scrollLeft) r.scrollLeft = on.offsetLeft - 28;
    else if (on.offsetLeft + on.offsetWidth > r.scrollLeft + r.clientWidth) r.scrollLeft = on.offsetLeft + on.offsetWidth - r.clientWidth + 28;
  }
  syncTabEdges();
}
// when the tabs don't fit: fade the side that has more, show an arrow there, and let the mouse wheel scroll sideways
function syncTabEdges() {
  const r = $('#chtabs'), max = r.scrollWidth - r.clientWidth;
  r.parentElement.classList.toggle('ml', r.scrollLeft > 1);
  r.parentElement.classList.toggle('mr', r.scrollLeft < max - 1);
}
$('#chtabs').addEventListener('scroll', syncTabEdges, { passive: true });
new ResizeObserver(syncTabEdges).observe($('#chtabs'));
$('#chtabs').addEventListener('wheel', (e) => {
  const r = e.currentTarget; if (r.scrollWidth <= r.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  r.scrollLeft += e.deltaY; e.preventDefault();
}, { passive: false });
for (const [id, dir] of [['#tabl', -1], ['#tabr', 1]]) $(id).onclick = () => { const r = $('#chtabs'); r.scrollBy({ left: dir * r.clientWidth * 0.7, behavior: 'smooth' }); };
$('#tabplus').onclick = () => openPicker();
$('#chtabs').onclick = (e) => {
  const x = e.target.closest('[data-untab]'); if (x) { e.stopPropagation(); return closeTab(x.dataset.untab); }
  const t = e.target.closest('[data-ch]'); if (t) loadChannel(t.dataset.ch);
};
$('#chtabs').addEventListener('auxclick', (e) => { const t = e.target.closest('[data-ch]'); if (e.button === 1 && t) closeTab(t.dataset.ch); });
function renderMessages() {
  const box = $('#messages');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const list = [...state.messages.values()].filter((m) => m.channel === state.channel).sort((a, b) => a.id - b.id);
  let html = state.older[state.channel] ? '<button class="btn sm older" id="older">⬆ 載入更早的訊息</button>' : '';
  list.forEach((m, i) => {
    const prev = list[i - 1];
    if (!prev || !sameDay(prev.created_at, m.created_at)) html += `<div class="daysep">${dayLabel(m.created_at)}</div>`;
    html += msgHtml(m, prev && sameDay(prev.created_at, m.created_at) ? prev : null);
  });
  box.innerHTML = list.length ? html : `<div class="empty">#${esc(state.channel)} 還沒有訊息，打個招呼吧 👋</div>`;
  if (atBottom || !renderMessages.done) box.scrollTop = box.scrollHeight;
  renderMessages.done = true;
}
function msgHtml(m, prev) {
  if (m.kind === 'system') return `<div class="msg sys" id="m${m.id}"><div class="sysb">${m.author !== 'system' ? `<b>${esc(m.author)}</b>　` : ''}${md(m.content)}<span class="tm">${hm(m.created_at)}</span></div></div>`;
  const first = !prev || prev.author !== m.author || prev.kind === 'system' || m.created_at - prev.created_at > 5 * 60_000 || m.reply_to;
  const a = agentOf(m.author);
  const parent = m.reply_to && state.messages.get(m.reply_to);
  const reply = m.reply_to ? `<div class="replyref" data-jump="${m.reply_to}">↪ ${parent ? `<b>${esc(parent.author)}</b> ${esc(plain(parent.content).slice(0, 80) || (parent.images?.length ? '[圖片]' : ''))}` : `回覆 #${m.reply_to}`}</div>` : '';
  const tag = a && (a.label || a.kind !== 'human') ? `<span class="tag">${esc(labelOf(a))}</span>` : '';
  return `<div class="msg${first ? ' first' : ''}${reachesMe(m) ? ' ment' : ''}" id="m${m.id}">${reply}${avatarHtml(m.author)}<div style="min-width:0"><div class="mt"><span class="au" style="color:${color(m.author)}" data-member="${esc(m.author)}">${esc(m.author)}</span>${tag}<span class="tm">${fmtTime(m.created_at)}</span><span class="mid">#${m.id}</span></div>${m.content ? `<div class="mb">${md(m.content)}</div>` : ''}${m.images?.length ? `<div class="imgs">${m.images.map((id) => `<img src="/api/image?id=${id}" data-img="${id}" loading="lazy" alt="圖片 #${id}">`).join('')}</div>` : ''}</div>`
    + `<div class="mact"><button data-reply="${m.id}" title="回覆">↩</button>${m.author !== me && m.author !== 'system' ? `<button data-at="${esc(m.author)}" title="@${esc(m.author)}">@</button>` : ''}<button data-copy="${m.id}" title="複製編號 #${m.id}">#</button><button data-del="${m.id}" class="danger" title="刪除（按住 Shift 點可以不用確認）">🗑</button></div></div>`;
}
$('#messages').onclick = (e) => {
  if (e.target.closest('#older')) return loadOlder().catch((err) => alert(err.message));
  const im = e.target.closest('[data-img]'); if (im) return showImage(im.src);
  const del = e.target.closest('[data-del]');
  if (del) {
    const id = Number(del.dataset.del);
    if (e.shiftKey || confirm(`刪除訊息 #${id}？（無法復原。按住 Shift 點 🗑 可以不用確認）`)) api('POST', '/api/messages/delete', { id, by: me }).catch((err) => alert('刪除失敗：' + err.message));
    return;
  }
  const r = e.target.closest('[data-reply]'); if (r) return setReply(Number(r.dataset.reply));
  const at = e.target.closest('[data-at]'); if (at) return insertText(`@${at.dataset.at} `);
  const c = e.target.closest('[data-copy]'); if (c) return copy('#' + c.dataset.copy);
  const j = e.target.closest('[data-jump]'); if (j) return jumpTo(Number(j.dataset.jump));
  const pf = e.target.closest('[data-member]'); if (pf) return openMember(pf.dataset.member, { locate: true });
};
function renderWorking() {
  const list = state.agents.filter((a) => a.working?.channel === state.channel);
  const later = state.agents.flatMap((a) => (a.continues || []).filter((c) => c.channel === state.channel).map((c) => ({ name: a.name, at: c.at })));
  $('#working').innerHTML = list.map((a) => `<div class="w"><span class="wdot"></span><span><b>${esc(a.name)}</b> 正在處理 · ${dur(a.working.started)}${a.working.queued ? ` · 還有 ${a.working.queued} 件排隊` : ''}</span>${a.worker ? `<button data-stopw="${esc(a.name)}">停止</button>` : ''}</div>`).join('')
    + later.map((c) => `<div class="w later">💤 <span><b>${esc(c.name)}</b> ${whenAt(c.at)} 自動回來繼續</span><button data-cancelw="${esc(c.name)}">取消</button></div>`).join('');
}
$('#working').onclick = (e) => {
  const cw = e.target.closest('[data-cancelw]'); if (cw) return cancelContinue(cw.dataset.cancelw, state.channel);
  const s = e.target.closest('[data-stopw]'); if (s) stopWork(s.dataset.stopw);
};
function renderComposer() {
  const c = chan(state.channel), ro = !!c?.archived;
  $('#input').disabled = ro; $('#attach').disabled = ro; $('#send').disabled = ro;
  const narrow = $('#chat').clientWidth < 420; // one line only: the hint goes when there's no room for it
  $('#input').placeholder = ro ? `#${state.channel} 已封存（唯讀）${narrow ? '' : '。右鍵點對話可以取消封存'}` : `傳訊息到 #${state.channel}${narrow ? '' : '　（@ 叫人，可以貼圖）'}`;
}
addEventListener('resize', () => renderComposer());
$('#chsw').onclick = () => (isPickerOpen() ? closePicker() : openPicker());
$('#chsettings').onclick = () => editChannel(state.channel);
$('#chsearch').onclick = () => openPal(`#${state.channel} `);
$('#chclose').onclick = () => setChat(false);
$('#chwide').onclick = () => { document.body.classList.toggle('chat-wide'); store.set('hub.wide', document.body.classList.contains('chat-wide') ? '1' : '0'); };
$('#chproj').onclick = (e) => { const b = e.target.closest('[data-proj]'); if (!b) return; const r = b.getBoundingClientRect(); openCtx(r.left, r.bottom + 6, `📁 ${proj(b.dataset.proj)?.title || b.dataset.proj}`, projectMenu(b.dataset.proj)); };
// Drag the panel's left edge to set its width (remembered); double-click the edge for the default width.
const setChatWidth = (w) => {
  if (w) document.documentElement.style.setProperty('--chat-w', Math.round(w) + 'px'); else document.documentElement.style.removeProperty('--chat-w');
  store.set('hub.chatW', w ? String(Math.round(w)) : '');
};
if (+store.get('hub.chatW', '') > 0) setChatWidth(+store.get('hub.chatW', ''));
if (store.get('hub.wide', '0') === '1') document.body.classList.add('chat-wide');
$('#chatgrip').addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  const grip = e.currentTarget, right = innerWidth - $('#chat').getBoundingClientRect().right;
  grip.setPointerCapture(e.pointerId);
  document.body.classList.add('chat-resizing');
  document.body.classList.remove('chat-wide'); store.set('hub.wide', '0');
  const move = (ev) => { setChatWidth(Math.max(340, Math.min(innerWidth - 340, innerWidth - right - ev.clientX))); };
  const up = () => { document.body.classList.remove('chat-resizing'); grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up); };
  grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
});
$('#chatgrip').addEventListener('dblclick', () => { setChatWidth(0); document.body.classList.remove('chat-wide'); store.set('hub.wide', '0'); });

// the conversation picker: every conversation, newest activity first
let pickF = 'all', pickSel = 0;
const isPickerOpen = () => !$('#picker').hidden;
function openPicker() { closePal(); $('#picker').hidden = false; $('#chsw').classList.add('on'); $('#pq').value = ''; pickF = 'all'; pickSel = 0; renderPicker(); setTimeout(() => $('#pq').focus(), 0); }
function closePicker() { $('#picker').hidden = true; $('#chsw').classList.remove('on'); }
function pickList() {
  const q = $('#pq').value.trim().toLowerCase();
  const working = new Set(state.agents.map((a) => a.working?.channel).filter(Boolean));
  let list = state.channels.filter((c) => !shelved(c.project) && (pickF === 'arch' ? c.archived : !c.archived));
  if (pickF === 'unread') list = list.filter((c) => state.unread[c.name]);
  if (pickF === 'work') list = list.filter((c) => working.has(c.name));
  if (q) list = list.filter((c) => [c.name, c.topic, proj(c.project)?.title].some((s) => String(s || '').toLowerCase().includes(q)));
  return list.sort((a, b) => (b.last_id || 0) - (a.last_id || 0));
}
function convHtml(c, sel, w) {
  const u = state.unread[c.name] || 0;
  const pv = c.last_author ? `${c.last_author === 'system' ? '' : esc(c.last_author) + '：'}${esc(plain(c.last_text))}` : '還沒有訊息';
  return `<div class="conv${sel ? ' sel' : ''}${c.name === state.channel ? ' cur' : ''}${u ? ' unread' : ''}${c.archived ? ' arch' : ''}" data-ch="${esc(c.name)}"><div class="n">${chIcon(c)} <span class="x">${esc(c.name)}</span>${c.project ? ptag(c.project, { short: true }) : ''}${w ? '<span class="wdot" title="有人在做"></span>' : ''}</div><div class="t">${agoShort(c.last_at)}</div><div class="pv">${pv}</div>${u ? `<span class="cnt u">${u > 99 ? '99+' : u}</span>` : '<span></span>'}</div>`;
}
function renderPicker() {
  if (!isPickerOpen()) return;
  const working = new Set(state.agents.map((a) => a.working?.channel).filter(Boolean));
  const vis = state.channels.filter((c) => !shelved(c.project)), live = vis.filter((c) => !c.archived), na = vis.length - live.length;
  $('#pfil').innerHTML = [['all', '全部'], ['unread', `未讀 ${live.filter((c) => state.unread[c.name]).length}`], ['work', `有人在做 ${live.filter((c) => working.has(c.name)).length}`], na && ['arch', `📦 封存 ${na}`]]
    .filter(Boolean).map(([k, l]) => `<button data-pf="${k}" class="${pickF === k ? 'on' : ''}">${l}</button>`).join('');
  const list = pickList();
  pickSel = Math.max(0, Math.min(pickSel, list.length - 1));
  $('#plist').innerHTML = list.map((c, i) => convHtml(c, i === pickSel, working.has(c.name))).join('') || '<div class="nempty">找不到對話</div>';
  $('#plist .sel')?.scrollIntoView({ block: 'nearest' });
}
$('#pq').oninput = () => { pickSel = 0; renderPicker(); };
$('#pq').onkeydown = (e) => {
  const list = pickList();
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); pickSel = (pickSel + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % Math.max(1, list.length); renderPicker(); }
  else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (list[pickSel]) loadChannel(list[pickSel].name); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePicker(); }
};
$('#pfil').onclick = (e) => { const b = e.target.closest('[data-pf]'); if (b) { pickF = b.dataset.pf; pickSel = 0; renderPicker(); $('#pq').focus(); } };
$('#plist').onclick = (e) => { const c = e.target.closest('[data-ch]'); if (c) loadChannel(c.dataset.ch); };
$('#pnewch').onclick = () => { closePicker(); editChannel(null); };
$('#pnewproj').onclick = () => { closePicker(); editProject(null); };

// ---------- composer & @autocomplete ----------
const ac = { items: [], sel: 0, start: -1 };
function acCandidates(prefix) {
  const p = prefix.toLowerCase();
  const out = [];
  for (const r of state.roles) out.push({ v: r.name, label: '@' + r.name, sub: '身分組', color: r.color });
  const bases = new Set();
  for (const a of state.agents) {
    if (a.name === 'system' || a.name === me || isSlot(a)) continue;
    const family = !a.worker && state.agents.some((x) => x.base === a.name && x.name !== a.name && !isSlot(x));
    out.push({ v: a.name, label: '@' + a.name, sub: a.worker ? '🤖 派工員 · 被 @ 會自動開工' : (a.online ? '在線' : '離線') + (family ? ` · 也會通知所有 ${a.name} 對話` : ''), color: color(a.name) });
    if (a.base && a.base !== a.name) bases.add(a.base);
  }
  for (const b of bases) if (!out.some((o) => o.v === b)) out.push({ v: b, label: '@' + b, sub: `所有 ${b} 對話`, color: KNOWN[b] || hashColor(b) });
  out.push({ v: 'all', label: '@all', sub: '所有人', color: '#949ba4' });
  return out.filter((o) => o.v.startsWith(p)).slice(0, 12);
}
function updateAc() {
  const t = $('#input'); const before = t.value.slice(0, t.selectionStart);
  const m = before.match(/(^|\s)@([\p{L}\p{N}_.-]*)$/u);
  if (!m) return hideAc();
  ac.start = before.length - m[2].length - 1;
  ac.items = acCandidates(m[2]);
  if (!ac.items.length) return hideAc();
  ac.sel = Math.min(ac.sel, ac.items.length - 1);
  $('#ac').innerHTML = ac.items.map((o, i) => `<div class="it ${i === ac.sel ? 'sel' : ''}" data-i="${i}"><span class="sw" style="background:${o.color}"></span>${esc(o.label)}<small>${esc(o.sub)}</small></div>`).join('');
  $('#ac').classList.add('on');
}
function hideAc() { $('#ac').classList.remove('on'); ac.items = []; ac.sel = 0; }
function pickAc(i) {
  const t = $('#input'); const o = ac.items[i]; if (!o) return;
  const end = t.selectionStart;
  t.value = t.value.slice(0, ac.start) + '@' + o.v + ' ' + t.value.slice(end);
  const pos = ac.start + o.v.length + 2; t.setSelectionRange(pos, pos); hideAc(); t.focus(); saveDraft();
}
$('#ac').onmousedown = (e) => { const it = e.target.closest('[data-i]'); if (it) { e.preventDefault(); pickAc(Number(it.dataset.i)); } };
function setReply(id) {
  state.replyTo = id;
  const m = id && state.messages.get(id);
  $('#replying').classList.toggle('on', !!id);
  $('#replytext').innerHTML = m ? `↩ 回覆 <b>${esc(m.author)}</b>：${esc(plain(m.content).slice(0, 60))}` : '';
  if (id) { setChat(true); $('#input').focus(); }
}
const pending = []; // data URLs waiting to be sent
function renderPending() {
  $('#pending').classList.toggle('on', pending.length > 0);
  $('#pending').innerHTML = pending.map((d, i) => `<div class="pi"><img src="${d}" alt=""><button type="button" data-unpend="${i}" title="移除">✕</button></div>`).join('');
}
async function addImages(files) {
  for (const file of [...files].filter((x) => x.type.startsWith('image/'))) {
    if (pending.length >= 6) { alert('一則訊息最多 6 張圖片'); break; }
    try { pending.push(await prepImage(file)); } catch (e) { alert(e.message); }
  }
  renderPending(); $('#input').focus();
}
async function sendCurrent() {
  const input = $('#input'); const content = input.value.trim();
  if ((!content && !pending.length) || input.disabled) return;
  const images = pending.splice(0), ch = state.channel;
  input.value = ''; autosize(); renderPending(); delete state.drafts[ch]; saveDrafts();
  try { await api('POST', '/api/messages', { channel: ch, author: me, content, images, reply_to: state.replyTo, kind_of_author: 'human' }); setReply(null); }
  catch (e) { alert('送出失敗：' + e.message); input.value = content; pending.push(...images); renderPending(); saveDraft(); }
}
// what you were typing stays with each conversation (also across reloads)
let draftTimer = 0;
const saveDrafts = () => store.set('hub.drafts', JSON.stringify(state.drafts));
function saveDraft() {
  const v = $('#input').value;
  if (v.trim()) state.drafts[state.channel] = v; else delete state.drafts[state.channel];
  clearTimeout(draftTimer); draftTimer = setTimeout(saveDrafts, 400);
}
function restoreDraft() { $('#input').value = state.drafts[state.channel] || ''; autosize(); }
// A hidden conversation measures 0: leave the height to CSS then, or the box stays a thin line once it opens.
function autosize() { const t = $('#input'); t.style.height = 'auto'; t.style.height = t.scrollHeight ? t.scrollHeight + 'px' : ''; }
function insertText(t) { // put text into the message box (opening the panel) and focus it
  setChat(true);
  const el = $('#input');
  el.value += (el.value && !/\s$/.test(el.value) ? ' ' : '') + t;
  autosize(); el.focus(); el.setSelectionRange(el.value.length, el.value.length); saveDraft();
}
$('#attach').onclick = () => $('#file').click();
$('#send').onclick = sendCurrent;
$('#file').onchange = (e) => { addImages(e.target.files); e.target.value = ''; };
$('#pending').onclick = (e) => { const b = e.target.closest('[data-unpend]'); if (b) { pending.splice(Number(b.dataset.unpend), 1); renderPending(); } };
$('#input').addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.some((x) => x.type.startsWith('image/'))) { e.preventDefault(); addImages(files); }
});
for (const ev of ['dragenter', 'dragover']) $('#chat').addEventListener(ev, (e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); $('#composer').classList.add('drag'); } });
$('#chat').addEventListener('dragleave', (e) => { if (!e.relatedTarget || !$('#chat').contains(e.relatedTarget)) $('#composer').classList.remove('drag'); });
$('#chat').addEventListener('drop', (e) => { if (e.dataTransfer.files.length) { e.preventDefault(); $('#composer').classList.remove('drag'); addImages(e.dataTransfer.files); } });
$('#viewer').onclick = (e) => { if (e.target.tagName !== 'A') $('#viewer').classList.remove('on'); };
$('#input').addEventListener('keydown', (e) => {
  if (ac.items.length) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); ac.sel = (ac.sel + (e.key === 'ArrowDown' ? 1 : -1) + ac.items.length) % ac.items.length; return updateAc(); }
    if ((e.key === 'Enter' || e.key === 'Tab') && !e.isComposing) { e.preventDefault(); return pickAc(ac.sel); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return hideAc(); }
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendCurrent(); }
  if (e.key === 'Escape' && state.replyTo) { e.stopPropagation(); setReply(null); }
});
$('#input').addEventListener('input', () => { autosize(); updateAc(); saveDraft(); });
$('#input').addEventListener('blur', () => setTimeout(hideAc, 150));
$('#cancelreply').onclick = () => setReply(null);

// ---------- dock ----------
function setBadge(k, n, title) {
  const b = $(`.dk[data-dock="${k}"] .badge`); if (!b) return;
  b.hidden = !n; b.textContent = n > 99 ? '99+' : n;
  if (title !== undefined) b.parentElement.title = n ? `${b.parentElement.dataset.tip}（${title}）` : b.parentElement.dataset.tip;
}
// Conversations with unread messages that you can open, newest first: not archived, not in an archived project (those
// are out of sight, so they must not count), and the open one only while the chat is folded away.
const unreadConvs = () => state.channels.filter((c) => state.unread[c.name] > 0 && !c.archived && !shelved(c.project) && !(c.name === state.channel && chatOpen()))
  .sort((a, b) => (b.last_id || 0) - (a.last_id || 0));
const cntHtml = (u) => (u ? `<span class="cnt">${u > 99 ? '99+' : u}</span>` : '');
function renderDock() {
  const ur = unreadConvs(), unread = ur.reduce((n, c) => n + state.unread[c.name], 0);
  setBadge('chat', unread, ur.slice(0, 3).map((c) => '#' + c.name).join('、') + (ur.length > 3 ? ` 等 ${ur.length} 個對話` : ''));
  const review = state.tasks.filter((t) => t.status === 'review').length;
  setBadge('tasks', review, `${review} 件待審`);
  $('#edgeB').classList.toggle('alert', unread + review > 0);
  $$('.dk').forEach((b) => { const k = b.dataset.dock; b.classList.toggle('on', k === 'chat' ? chatOpen() && !sheet : k === 'seats' ? !!window.office?.editing : sheet?.name === k); });
}
$('#dock').onclick = (e) => {
  const b = e.target.closest('[data-dock]'); if (!b) return;
  const k = b.dataset.dock;
  if (k === 'chat') {
    if (unreadShut) unreadShut = false; // this press closed the list of unread conversations: leave it at that
    else if (unreadConvs().length) unreadMenu(b);
    else if (sheet) { closeSheet(); setChat(true); } else setChat(!chatOpen());
  }
  else if (k === 'fit') window.office?.fit();
  else if (k === 'seats') toggleSeats();
  else openSheet(k);
};
// 對話 while something is unread: the conversations with unread messages pop up over the button; pick one to open it
let unreadShut = false; // set by the mousedown that closes this list when it lands on 對話 itself
function unreadMenu(btn) {
  const list = unreadConvs(), showing = chatOpen() && !sheet, MAX = 12;
  const total = list.reduce((n, c) => n + state.unread[c.name], 0);
  openCtx(0, 0, `未讀：${list.length} 個對話，共 ${total} 則`, [
    ...list.slice(0, MAX).map((c) => ({ icon: chIcon(c), label: c.name, hint: `${state.unread[c.name] > 99 ? '99+' : state.unread[c.name]} 則${c.project ? ` · ${proj(c.project)?.title || c.project}` : ''}`, run: () => loadChannel(c.name) })),
    list.length > MAX && { icon: '…', label: `還有 ${list.length - MAX} 個`, hint: '在所有對話裡看', run: () => { closeSheet(); setChat(true); openPicker(); pickF = 'unread'; renderPicker(); } },
    '-',
    showing ? { icon: '✕', label: '收起對話', run: () => setChat(false) } : { icon: '💬', label: `打開 #${state.channel}`, run: () => { closeSheet(); setChat(true); } },
    { icon: '✓', label: '全部標為已讀', run: () => markRead(state.channels.map((x) => x.name)) },
  ]);
  ctx.dataset.for = 'chat';
  const b = btn.getBoundingClientRect(), r = ctx.getBoundingClientRect(); // above the button, centred on it
  ctx.style.left = Math.max(4, Math.min(b.left + b.width / 2 - r.width / 2, innerWidth - r.width - 6)) + 'px';
  ctx.style.top = Math.max(4, b.top - r.height - 8) + 'px';
}
function renderUnread() { renderTabs(); renderDock(); renderPicker(); renderHud(); renderRoster(); if (cardName) renderCard(); if (isNotifOpen()) renderNotif(); if (sheet?.name === 'projects') renderSheet(); }

// ---------- auto-hide (like the Windows taskbar): the team list, the dock and the search slide away; touching that edge brings them back ----------
const AH = { roster: { key: 'hub.ahRoster', zone: '#edgeL', panel: '#roster', also: '#card' }, dock: { key: 'hub.ahDock', zone: '#edgeB', panel: '#dock' },
  search: { key: 'hub.ahSearch', zone: '#edgeT', panel: '#hc' } };
const ahTimer = {};
const autoHide = (k) => document.body.classList.contains('ah-' + k);
const peeking = (k) => document.body.classList.contains('peek-' + k);
function setAutoHide(k, on) {
  store.set(AH[k].key, on ? '1' : '0');
  document.body.classList.toggle('ah-' + k, on);
  clearTimeout(ahTimer[k]); document.body.classList.remove('peek-' + k);
}
function peek(k, on, wait = on ? 60 : 450) { // out a moment after the edge is touched; away a moment after the mouse leaves
  clearTimeout(ahTimer[k]);
  ahTimer[k] = setTimeout(() => {
    // stay out while one of its menus is open or you are typing in it
    if (!on && (ctx.classList.contains('on') || $(AH[k].panel).contains(document.activeElement))) return peek(k, false);
    document.body.classList.toggle('peek-' + k, on);
  }, wait);
}
for (const [k, a] of Object.entries(AH)) {
  if (store.get(a.key, '0') === '1') document.body.classList.add('ah-' + k);
  const panel = $(a.panel), on = (f) => () => { if (autoHide(k)) f(); };
  $(a.zone).addEventListener('pointerenter', on(() => peek(k, true)));
  $(a.zone).addEventListener('pointerleave', on(() => peek(k, false)));
  panel.addEventListener('pointerenter', on(() => peek(k, true, 0)));
  panel.addEventListener('pointerleave', on(() => peek(k, false)));
  panel.addEventListener('focusin', on(() => peek(k, true, 0)));
  if (a.also) { // the member card sits beside the team list: moving onto it keeps the list out, but doesn't bring it out
    $(a.also).addEventListener('pointerenter', on(() => { if (peeking(k)) clearTimeout(ahTimer[k]); }));
    $(a.also).addEventListener('pointerleave', on(() => { if (peeking(k)) peek(k, false); }));
  }
}
// Each hidden panel comes out once the mouse is within AH_REACH of its edge (not only on the last few pixels:
// left edge for the team list, bottom middle for the dock, top middle for the search), and goes away when the
// mouse moves clear of it without ever touching it. Read from pointer moves, so nothing covers the office there.
const AH_REACH = 72;
const AH_ZONE = { // near: close enough to bring it out; clear: far enough to send it away. r = the panel's box.
  dock: { near: (x, y, r) => y >= innerHeight - AH_REACH && x >= r.left - 40 && x <= r.right + 40, clear: (x, y, r) => y < innerHeight - r.height - AH_REACH },
  roster: { near: (x, y) => x <= AH_REACH && y >= 60, clear: (x, y, r) => x > r.width + AH_REACH },
  search: { near: (x, y, r) => y <= AH_REACH && x >= r.left - 40 && x <= r.right + 40, clear: (x, y, r) => y > r.height + AH_REACH },
};
const ahWant = {};
document.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') return;
  for (const [k, z] of Object.entries(AH_ZONE)) {
    if (!autoHide(k)) continue;
    const panel = $(AH[k].panel), r = panel.getBoundingClientRect();
    const over = panel.contains(e.target) || (AH[k].also && $(AH[k].also).contains(e.target));
    if (z.near(e.clientX, e.clientY, r)) { ahWant[k] = 'out'; if (!peeking(k)) peek(k, true, 0); }
    // going away waits a moment: start that wait once, so a stream of moves doesn't keep restarting it
    else if (!over && z.clear(e.clientX, e.clientY, r) && peeking(k) && ahWant[k] !== 'away') { ahWant[k] = 'away'; peek(k, false); }
  }
}, { passive: true });
const ahItems = () => [
  { icon: '⇤', label: '自動隱藏團隊列表', chk: autoHide('roster'), hint: '移到左邊緣才滑出', run: () => setAutoHide('roster', !autoHide('roster')) },
  { icon: '⤓', label: '自動隱藏工具列', chk: autoHide('dock'), hint: '移到下緣才滑出', run: () => setAutoHide('dock', !autoHide('dock')) },
  { icon: '⤒', label: '自動隱藏搜尋列', chk: autoHide('search'), hint: '移到上緣中間才滑出；Ctrl K 照樣能搜尋', run: () => setAutoHide('search', !autoHide('search')) },
];

// ---------- seats ----------
let chatBeforeSeats = false;
function toggleSeats(on = !window.office?.editing) {
  if (!window.office || on === !!window.office.editing) return;
  window.office.setEditing(on);
  $('#editbar').hidden = !on;
  if (on) { closeSheet(); closeMember(); chatBeforeSeats = chatOpen(); setChat(false); }
  else if (chatBeforeSeats) setChat(true);
  renderDock();
}
$('#hedit').onclick = () => toggleSeats(false);
$('#hreset').onclick = () => window.office?.reset();

// ---------- big windows ----------
let sheet = null; // { name, ...that window's own state }
function openSheet(name, opts = {}) {
  if (sheet?.name === name && !opts.keep) return closeSheet();
  closePal(); closeNotif(); closePicker();
  sheet = { name, ...opts };
  document.body.classList.add('sheet-open');
  renderSheet(); renderDock();
}
function closeSheet() { if (!sheet) return; sheet = null; document.body.classList.remove('sheet-open'); $('#sheet').innerHTML = ''; renderDock(); }
function renderSheet() {
  if (!sheet) return;
  const sc = $('.sbody', $('#sheet'))?.scrollTop || 0;
  ({ tasks: sheetTasks, projects: sheetProjects, notes: sheetNotes, sched: sheetSched, workers: sheetWorkers })[sheet.name]?.();
  const b = $('.sbody', $('#sheet')); if (b) b.scrollTop = sc;
}
const closeBtn = '<button class="ib" data-close title="關閉（Esc）">✕</button>';
const selHtml = (id, opts, value) => `<select id="${id}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
$('#scrim').onclick = () => { if (!$('#pal').hidden) closePal(); else closeSheet(); };

// 📋 tasks: a board, drag a card to another column to change its status
const STATUS = { open: '待處理', in_progress: '進行中', blocked: '卡住', review: '待審', done: '完成' };
const SCOL = { open: 'var(--ink3)', in_progress: 'var(--work)', blocked: 'var(--call)', review: 'var(--sleep)', done: 'var(--idle)' };
function taskCard(t) {
  const a = t.assignee && agentOf(t.assignee);
  return `<div class="tk" draggable="true" data-task="${t.id}" title="點一下編輯"><div class="tt"><span>#${t.id}</span>${esc(t.title)}</div>${t.description ? `<div class="de">${esc(t.description)}</div>` : ''}<div class="row">${t.project ? ptag(t.project, { short: true }) : ''}<span class="who">${t.assignee ? `${avatarHtml(t.assignee, 'xs')}${esc(t.assignee)}${a?.working ? ' ⌨' : ''}` : '<span class="faint">未指派</span>'}</span></div></div>`;
}
function sheetTasks() {
  const s = sheet;
  s.proj ??= ''; s.who ??= '';
  const projOpts = [['', '📁 所有專案'], ['-', '不屬於專案'], ...state.projects.filter((p) => !p.archived || p.name === s.proj).map((p) => [p.name, p.title || p.name])];
  const whoOpts = [['', '👤 所有人'], [me, '我'], ['-', '未指派'], ...people().filter((a) => a.name !== me).map((a) => [a.name, a.name])];
  const match = (t) => (!s.proj || (s.proj === '-' ? !t.project : t.project === s.proj)) && (!s.who || (s.who === '-' ? !t.assignee : t.assignee === s.who))
    && (t.project === s.proj || !shelved(t.project));
  const tasks = state.tasks.filter(match);
  const col = (k) => {
    const all = tasks.filter((t) => t.status === k).sort((a, b) => b.updated_at - a.updated_at);
    const list = k === 'done' && !s.done ? all.slice(0, 3) : all;
    return `<div class="col ${k}" data-col="${k}"><h4><i style="background:${SCOL[k]}"></i>${STATUS[k]} <small>${all.length}</small></h4>${list.map(taskCard).join('')}${all.length > list.length ? `<div class="more">還有 ${all.length - list.length} 件，勾「顯示已完成」看全部</div>` : ''}${k === 'open' ? '<button class="addtk" data-addtask>＋ 新任務</button>' : ''}</div>`;
  };
  $('#sheet').innerHTML = `<div class="shead"><h2>📋 任務</h2>${selHtml('tproj', projOpts, s.proj)}${selHtml('twho', whoOpts, s.who)}<label><input type="checkbox" id="tdone" ${s.done ? 'checked' : ''}> 顯示已完成</label><span class="sp"></span><span class="faint" style="font-size:12px">拖曳卡片改狀態 · 點一下編輯</span><button class="btn pri" data-addtask>＋ 新任務</button>${closeBtn}</div>
    <div class="sbody"><div class="board${s.done ? ' alldone' : ''}">${Object.keys(STATUS).map(col).join('')}</div></div>`;
}
function editTask(id) {
  const t = state.tasks.find((x) => x.id === id); if (!t) return;
  openForm({
    title: `任務 #${t.id}`,
    fields: [
      { key: 'title', label: '標題', value: t.title },
      { key: 'description', label: '說明', type: 'textarea', rows: 4, value: t.description },
      { key: 'status', label: '狀態', type: 'select', value: t.status, options: Object.entries(STATUS).map(([value, label]) => ({ value, label })) },
      { key: 'assignee', label: '負責人', type: 'select', value: t.assignee || '', options: [{ value: '', label: '（未指派）' }, ...agentOptions()] },
      { key: 'project', label: '專案', type: 'select', value: t.project || '', options: projectOptions() },
      { key: 'info', type: 'html', html: `<small class="faint">${esc(t.created_by || '')} 在 ${esc(fmtTime(t.created_at))} 建立；改動會在 #${esc(t.channel || 'tasks')} 留一則通知</small>` },
    ],
    onSubmit: async (v) => {
      if (!v.title) throw new Error('請輸入標題');
      const changed = Object.fromEntries(['title', 'description', 'status', 'assignee', 'project'].filter((k) => (v[k] || '') !== (t[k] || '')).map((k) => [k, v[k]]));
      if (Object.keys(changed).length) await api('POST', '/api/tasks/update', { id: t.id, ...changed, by: me });
    },
  });
}
function setTaskStatus(id, status) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t || t.status === status) return;
  const was = t.status; t.status = status; t.updated_at = Date.now(); renderSheet(); renderDock();
  api('POST', '/api/tasks/update', { id, status, by: me }).catch((err) => { t.status = was; renderSheet(); renderDock(); alert(err.message); });
}

// 📁 projects
function projCard(p) {
  const chs = state.channels.filter((c) => c.project === p.name);
  const busy = state.agents.filter((a) => a.working && chan(a.working.channel)?.project === p.name);
  const open = state.tasks.filter((t) => t.project === p.name && t.status !== 'done').length;
  const n = state.lastNote[p.name];
  const res = chan(p.name + '-成果');
  // unread here: a count on each conversation's button; the project's other conversations get a button only while unread
  const ur = unreadConvs().filter((c) => c.project === p.name), un = (name) => (ur.some((c) => c.name === name) ? state.unread[name] : 0);
  const total = ur.reduce((k, c) => k + state.unread[c.name], 0);
  const others = ur.filter((c) => c.name !== p.name && c.name !== res?.name);
  return `<div class="ccard${p.archived ? ' arch' : ''}" data-proj="${esc(p.name)}"><h3>${ptag(p.name)}<span class="faint" style="font-size:12px;font-weight:600;white-space:nowrap">#${esc(p.name)}</span><span class="sp"></span><button class="ib" data-editproj="${esc(p.name)}" title="專案設定">⚙</button></h3>
    ${p.folders.length ? `<div class="fold">${p.folders.map(esc).join('<br>')}</div>` : '<div class="faint" style="font-size:12px">尚未設定資料夾</div>'}
    ${p.description ? `<div class="desc">${esc(p.description)}</div>` : ''}
    <div class="stats"><span><b>${busy.length}</b>人在做</span><span><b>${open}</b>件未完成</span><span><b>${chs.length}</b>個對話</span>${total ? `<span class="unr" title="${esc(ur.map((c) => `#${c.name} ${state.unread[c.name]} 則`).join('、'))}"><b>${total > 99 ? '99+' : total}</b>則未讀</span>` : ''}</div>
    ${busy.length ? `<div class="chips">${busy.map((a) => `<span class="chip">${avatarHtml(a.name, 'xs')}${esc(a.name)} · #${esc(a.working.channel)}</span>`).join('')}</div>` : ''}
    ${n ? `<div class="note"><b>最新交接</b>（${esc(n.author)}，${ago(n.created_at)}）\n${esc(n.content.slice(0, 260))}</div>` : n === null ? '<div class="note">還沒有交接筆記</div>' : ''}
    <div class="acts">${p.archived ? `<button class="btn sm" data-unarch="${esc(p.name)}">📤 取消封存</button>` : `${chan(p.name) ? `<button class="btn sm" data-goch="${esc(p.name)}">💬 工作頻道${cntHtml(un(p.name))}</button>` : ''}${res ? `<button class="btn sm" data-goch="${esc(res.name)}">🏁 成果${cntHtml(un(res.name))}</button>` : ''}${others.map((c) => `<button class="btn sm" data-goch="${esc(c.name)}">${chIcon(c)} ${esc(c.name)}${cntHtml(un(c.name))}</button>`).join('')}<button class="btn sm" data-ptasks="${esc(p.name)}">📋 任務</button>`}<button class="btn sm" data-pnotes="${esc(p.name)}">📚 筆記</button></div></div>`;
}
function sheetProjects() {
  const s = sheet;
  if (!s.loaded) {
    s.loaded = true;
    Promise.all(state.projects.map((p) => api('GET', `/api/notes?project=${enc(p.name)}&limit=1`).then((n) => { state.lastNote[p.name] = n[0] || null; }).catch(() => {})))
      .then(() => { if (sheet === s) renderSheet(); });
  }
  const act = state.projects.filter((p) => !p.archived), arch = state.projects.filter((p) => p.archived);
  const cats = categories().map((c) => { // projects sharing a category: together under one heading that folds
    const ps = act.filter((p) => p.category === c), folded = catFolded(c);
    return `<div class="secth cat${folded ? ' folded' : ''}" data-cat="${esc(c)}" title="大項目（點一下收合；右鍵：改名、放進專案、解散）">🗂️ ${esc(c)}<small>${ps.length}</small><i class="rule"></i><span class="chev">${CHEV}</span></div>${folded ? '' : `<div class="grid3">${ps.map(projCard).join('')}</div>`}`;
  }).join('');
  $('#sheet').innerHTML = `<div class="shead"><h2>📁 專案</h2><span class="faint" style="font-size:13px">每個專案有自己的資料夾、規則、工作頻道和成果頻道</span><span class="sp"></span><button class="btn pri" data-newproj>＋ 新專案</button>${closeBtn}</div>
    <div class="sbody"><div class="grid3">${act.filter((p) => !p.category).map(projCard).join('')}<button class="newcard" data-newproj>＋ 新專案</button></div>${cats}
    ${arch.length ? `<div class="secth">📦 封存（訊息、交接筆記、任務都保留，唯讀）</div><div class="grid3">${arch.map(projCard).join('')}</div>` : ''}</div>`;
}

// 📚 handoff notes: one tab per project; the newest five are what a worker reads when it starts there
function sheetNotes() {
  const s = sheet;
  const ps = state.projects.filter((p) => !p.archived || p.name === s.project); // an archived one only when opened from its card
  const head = `<div class="shead"><h2>📚 交接筆記</h2><span class="faint" style="font-size:13px">做了什麼、改了哪些檔案、還沒做完的；派工員在專案開新對話時會先讀最新 5 則</span><span class="sp"></span>${ps.length ? '<button class="btn pri" data-addnote>＋ 寫交接筆記</button>' : ''}${closeBtn}</div>`;
  if (!ps.length) { $('#sheet').innerHTML = head + `<div class="sbody"><div class="nempty">${state.projects.length ? '沒有進行中的專案。封存的專案的筆記在 📁 專案的封存區，從專案卡片的「📚 筆記」打開。' : '還沒有專案。交接筆記跟著專案走：先建立專案，AI 就會把交接寫在這裡。'}</div></div>`; return; }
  const has = (n) => ps.some((p) => p.name === n);
  if (!has(s.project)) s.project = [chan(state.channel)?.project, store.get('hub.arcTab')].find((n) => n && has(n)) || ps[0].name;
  s.limit ||= 20; s.q ??= '';
  const key = `${s.project}:${s.limit}`;
  if (s.key !== key) {
    s.key = key; s.list = null;
    store.set('hub.arcTab', s.project);
    api('GET', `/api/notes?project=${enc(s.project)}&limit=${s.limit}`).then((n) => { if (sheet === s && s.key === key) { s.list = n; state.notes[s.project] = n; renderSheet(); } }).catch((err) => alert(err.message));
  }
  const q = s.q.trim().toLowerCase();
  const list = (s.list || []).map((n, i) => ({ n, i })).filter(({ n }) => !q || n.content.toLowerCase().includes(q) || n.author.includes(q));
  const card = ({ n, i }) => `${i === 5 && !q ? '<div class="ncut">更早的筆記（新對話不會讀到）</div>' : ''}<div class="ncard${i >= 5 ? ' old' : ''}" data-note="${n.id}"><div class="nh">${avatarHtml(n.author, 'xs')}<b style="color:${color(n.author)}">${esc(n.author)}</b><span>${esc(fmtTime(n.created_at))}${n.edited_at ? '（已編輯）' : ''} · #${n.id}</span><span class="sp"></span><button class="ib" data-editnote="${n.id}" title="編輯">✏️</button><button class="ib" data-delnote="${n.id}" title="刪除">🗑</button></div><div class="nb" title="點一下展開／收起">${esc(n.content)}</div></div>`;
  $('#sheet').innerHTML = head + `<div class="sbody"><div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:14px"><div class="ntabs">${ps.map((p) => `<button data-ntab2="${esc(p.name)}" class="${p.name === s.project ? 'on' : ''}">${p.archived ? '📦 ' : ''}${esc(p.title || p.name)}</button>`).join('')}</div><span class="sp"></span><input id="nq" placeholder="在這個專案的筆記裡找…" value="${esc(s.q)}" style="width:220px"></div>
    <div class="nlist">${s.list === null ? '<div class="nempty">讀取中…</div>' : list.length ? list.map(card).join('') : `<div class="nempty">${q ? '找不到符合的筆記' : '這個專案還沒有交接筆記'}</div>`}
    ${s.list && s.list.length >= s.limit && s.limit < 50 ? '<button class="btn sm" data-nmore style="align-self:flex-start">顯示更早的筆記</button>' : ''}</div></div>`;
}
function addNote(project) {
  const p = project || sheet?.project || chan(state.channel)?.project;
  if (!proj(p)) return alert('交接筆記要寫在專案裡：先打開一個專案的對話，或在 📚 筆記選一個專案。');
  openForm({
    title: `交接筆記：${proj(p).title || p}`, okText: '寫入',
    fields: [{ key: 'content', label: '內容', type: 'textarea', rows: 8, placeholder: '目前進度、做了什麼、還沒完成的、注意事項…' }],
    onSubmit: async (v) => { if (!v.content) throw new Error('請輸入內容'); await api('POST', '/api/notes', { project: p, author: me, content: v.content }); },
  });
}
function editNote(id) {
  const n = [...(sheet?.list || []), ...Object.values(state.notes).flat()].find((x) => x.id === id); if (!n) return;
  openForm({
    title: `編輯交接筆記 #${n.id}`, deletable: true, deleteText: '刪除筆記', deleteConfirm: `刪除交接筆記 #${n.id}？無法復原。`,
    fields: [{ key: 'content', label: `內容（${n.author}，${fmtTime(n.created_at)}）`, type: 'textarea', rows: 12, value: n.content }],
    onSubmit: async (v) => {
      if (v.__delete) return api('POST', '/api/notes/delete', { id: n.id, by: me });
      if (!v.content) throw new Error('請輸入內容');
      await api('POST', '/api/notes/update', { id: n.id, content: v.content, by: me });
    },
  });
}

// ⏰ schedules
const WEEK = '日一二三四五六';
const schedWhen = (s) => (s.kind === 'daily' ? `${s.days.length ? '每週' + s.days.map((d) => WEEK[d]).join('、') : '每天'} ${s.time}` : s.kind === 'interval' ? `每 ${s.every >= 60 && s.every % 60 === 0 ? s.every / 60 + ' 小時' : s.every + ' 分鐘'}` : `一次：${fmtTime(s.at)}`);
const hostOf = (u) => { try { const x = new URL(u); return x.host + (x.pathname.length > 1 ? x.pathname.slice(0, 30) + (x.pathname.length > 30 ? '…' : '') : ''); } catch { return u; } };
// Starting points for the kinds of job people usually schedule; picking one fills the form.
const SCHED_TEMPLATES = [
  { key: 'news', label: '🔎 搜尋追蹤：每天找某個主題的新消息', name: '每日新聞追蹤', kind: 'daily', time: '09:00', days: [], prompt: '搜尋關於「（在這裡寫主題）」過去 24 小時的最新消息，挑 3～5 則重點，每則用一兩句說明並附上來源連結。跟之前已經報過的重複就不要再列。' },
  { key: 'digest', label: '📰 頻道摘要：每天傍晚整理今天的討論', name: '每日摘要', kind: 'daily', time: '18:00', days: [], prompt: '整理這個頻道今天的討論：做了哪些決定、完成了什麼、還有什麼待辦或卡住的事，寫成 5 行以內的摘要。不要 @ 其他成員。' },
  { key: 'progress', label: '📋 進度檢查：平日早上看任務和交接筆記', name: '每日進度檢查', kind: 'daily', time: '10:00', days: [1, 2, 3, 4, 5], prompt: '看這個專案未完成的任務（list_tasks）和最近的交接筆記，列出卡住、很久沒更新或還沒人負責的項目，並建議下一步。不要 @ 其他成員。' },
  { key: 'tidy', label: '🗂️ 資料整理：每週五整理專案資料夾', name: '每週資料夾整理', kind: 'daily', time: '20:00', days: [5], prompt: '檢查專案資料夾，列出這週新增或修改的檔案，以及可能可以清理的暫存檔或重複檔。只列出建議，不要刪除或搬移任何檔案。' },
  { key: 'web', label: '🌐 網頁監看：網頁有變化才叫派工員整理（沒變不用額度）', name: '網頁監看', kind: 'interval', every: 60, web: true, prompt: '看看這次網頁變了什麼（變化在上面），用幾句話整理重點。如果只是無關緊要的小變動（例如日期、瀏覽數、廣告），就只輸出 [不回覆]。' },
  { key: 'webping', label: '🔔 網頁有變化就提醒我（完全不用派工員）', name: '網頁變化提醒', kind: 'interval', every: 30, web: true, worker: '', prompt: '網頁有變化，變化在上面。' },
  { key: 'watch', label: '👀 定時檢查：每隔幾小時看某件事有沒有變化', name: '定時檢查', kind: 'interval', every: 180, prompt: '檢查「（在這裡寫要看的東西，例如某個檔案、某個程式的狀態）」，跟上次比有沒有變化。沒有變化就只輸出 [不回覆]；有變化才簡短說明變了什麼。（要看網頁的話，用「🌐 網頁監看」比較省額度）' },
  { key: 'remind', label: '⏰ 提醒我：到時間 @ 我一下', name: '提醒', kind: 'once', worker: '', prompt: '（在這裡寫要提醒的事）' },
];
// 批量刪除: sheet.pick holds the ticked ids (none = not picking); these buttons tick a whole group
const SCHED_PICKS = [
  { key: 'done', label: '執行過的一次性', is: (x) => x.kind === 'once' && !x.enabled && !!x.last_run },
  { key: 'off', label: '所有停用的', is: (x) => !x.enabled },
  { key: 'all', label: '全部', is: () => true },
];
function schedCard(x) {
  const next = x.enabled && x.next_run ? x.next_run : null, pick = sheet?.pick;
  return `<div class="scard${x.enabled ? '' : ' off'}${pick ? ' pick' : ''}${pick?.has(x.id) ? ' on' : ''}" data-sched="${x.id}">${pick ? `<input type="checkbox" ${pick.has(x.id) ? 'checked' : ''} aria-label="選取「${esc(x.name)}」">` : ''}<div class="when">${next ? `<b>${hm(next)}</b>${dayWord(next)}` : '<b>—</b>不會再執行'}</div>
    <div class="what"><b>${esc(x.name)}</b><div>${esc(schedWhen(x))} · ${x.worker ? '叫 @' + esc(x.worker) : '提醒 @' + esc(x.notify || x.created_by)} · #${esc(x.channel)}</div>
    ${x.watch_url ? `<div>🌐 ${esc(hostOf(x.watch_url))}${x.watch_match ? ` · 只看「${esc(x.watch_match)}」` : ''}${x.watch_checked ? ` · ${esc(ago(x.watch_checked))}看過 ${esc(x.watch_status || '')}` : ' · 還沒看過'}</div>` : ''}
    <div>${x.last_run ? `上次 ${esc(fmtTime(x.last_run))}` : '還沒執行過'}${x.last_msg ? ` · <a href="#" data-slast="${x.last_msg}" data-sch="${esc(x.channel)}">看結果</a>` : ''}</div></div>
    ${pick ? '' : `<div class="sa"><button class="btn sm" data-srun="${x.id}" ${x.enabled ? '' : 'disabled'}>${x.watch_url ? '▶ 看一次' : '▶ 執行'}</button><button class="switch${x.enabled ? ' on' : ''}" data-stoggle="${x.id}" title="${x.enabled ? '停用' : '啟用'}"></button><button class="ib" data-sedit="${x.id}" title="編輯">✏️</button></div>`}</div>`;
}
const schedDelLabel = (n) => (n ? `🗑 刪除 ${n} 個` : '🗑 刪除');
function schedPickSync() { // after ticking: update the cards in place, so the keyboard focus stays where it is
  $$('#sheet [data-sched]').forEach((c) => { const on = sheet.pick.has(Number(c.dataset.sched)); c.classList.toggle('on', on); $('input', c).checked = on; });
  const b = $('#sheet [data-sdel]'); b.disabled = !sheet.pick.size; b.textContent = schedDelLabel(sheet.pick.size);
}
async function deletePicked() {
  const s = sheet, gone = state.schedules.filter((x) => s.pick.has(x.id)), live = gone.filter((x) => x.enabled);
  const names = (l) => l.slice(0, 8).map((x) => `「${x.name}」`).join('、') + (l.length > 8 ? `…等 ${l.length} 個` : '');
  if (!gone.length || !confirm(`刪除這 ${gone.length} 個排程？無法復原。\n\n${names(gone)}\n\n${live.length ? `⚠ 其中 ${live.length} 個還在啟用，刪了就不會再執行：${names(live)}\n\n` : ''}對話裡的訊息和結果都會保留。`)) return;
  try {
    const ids = gone.map((x) => x.id);
    await api('POST', '/api/schedules/delete', { ids });
    state.schedules = state.schedules.filter((x) => !ids.includes(x.id)); s.pick = null;
  } catch (err) { alert(err.message); }
  if (sheet === s) renderSheet();
}
function sheetSched() {
  const s = sheet;
  if (!s.loaded) { s.loaded = true; Promise.all([api('GET', '/api/schedules').then((l) => { state.schedules = l; }), loadDispatch()]).catch(() => {}).then(() => { if (sheet === s) renderSheet(); }); }
  const list = state.schedules ? [...state.schedules].sort((a, b) => (b.enabled - a.enabled) || ((a.enabled ? a.next_run || Infinity : 0) - (b.enabled ? b.next_run || Infinity : 0)) || a.id - b.id) : null;
  if (s.pick && list) { // some may have been deleted elsewhere meanwhile
    s.pick = new Set(list.filter((x) => s.pick.has(x.id)).map((x) => x.id));
    if (!list.length) s.pick = null;
  }
  $('#sheet').innerHTML = `<div class="shead"><h2>⏰ 排程</h2><span class="faint" style="font-size:13px">時間到時在指定對話 @ 派工員去做事，或 @ 你提醒你</span><span class="sp"></span>${chan(SCHED_CH) ? `<button class="btn" data-goch="${SCHED_CH}">💬 #${SCHED_CH}</button>` : ''}${list?.length && !s.pick ? '<button class="btn" data-spick>🗑 批量刪除</button>' : ''}<button class="btn pri" data-snew>＋ 新排程</button>${closeBtn}</div>
    ${s.pick ? `<div class="spick"><span>勾選要刪除的排程，或一次選：</span><div class="ntabs">${SCHED_PICKS.map((p) => { const n = list.filter(p.is).length; return `<button data-spickall="${p.key}" ${n ? '' : 'disabled'}>${p.label} ${n}</button>`; }).join('')}</div><span class="sp"></span><button class="btn" data-spickend>取消</button><button class="btn warn" data-sdel ${s.pick.size ? '' : 'disabled'}>${schedDelLabel(s.pick.size)}</button></div>` : ''}
    <div class="sbody">${state.dispatch && !state.dispatch.enabled ? '<div class="banner">⚠ 派工員目前關閉：排程時間到只會貼出訊息，不會有人去做。到「🤖 派工員」打開。</div>' : ''}
    ${s.pick ? '' : `<label class="sopt"><input type="checkbox" data-sauto ${state.settings.schedule_autodelete === true ? 'checked' : ''}><span>一次性排程執行後自動刪除<small>只影響之後執行的；已經執行過的請用「🗑 批量刪除」。對話裡的訊息和結果都會保留。</small></span></label>`}
    <div class="slist">${list === null ? '<div class="nempty">讀取中…</div>' : list.length ? list.map(schedCard).join('') : '<div class="nempty">還沒有排程。按「＋ 新排程」，可以從範本開始。</div>'}</div></div>`;
}
function editSchedule(s) {
  const d = state.dispatch || { workers: [] };
  const workers = (d.workers || []).map((w) => ({ value: w.name, label: `@${w.name}（${TYPE_TITLE[w.type] || w.type}）${w.enabled && d.enabled ? '' : '（未啟用）'}` }));
  const curCh = chan(SCHED_CH) ? SCHED_CH : 'general'; // schedules live in #排程 unless the job needs a project's folder and notes
  const dt = (t) => { const x = new Date(t); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())} ${pad(x.getHours())}:${pad(x.getMinutes())}`; };
  openForm({
    title: s ? `排程：${s.name}` : '新增排程', deletable: !!s, deleteText: '刪除排程', deleteConfirm: s ? `刪除排程「${s.name}」？` : '',
    fields: [
      !s && { key: 'template', label: '從範本開始', type: 'select', value: '', options: [{ value: '', label: '（不用範本）' }, ...SCHED_TEMPLATES.map((t) => ({ value: t.key, label: t.label }))] },
      { key: 'name', label: '名稱', value: s?.name, placeholder: '例如 每日 BTC 新聞追蹤' },
      { key: 'worker', label: '叫誰去做', type: 'select', value: s ? (s.worker || '') : (workers[0]?.value || ''), options: [...workers, { value: '', label: '（不叫派工員，只是提醒）' }], hint: '它會在下面選的對話被 @，用那個對話的記憶和專案資料夾做事' },
      { key: 'notify', label: '提醒誰', type: 'select', value: s?.notify || me, options: agentOptions() },
      { key: 'channel', label: '在哪個對話', type: 'select', value: s?.channel || curCh, options: state.channels.filter((c) => !c.archived || c.name === s?.channel).map((c) => ({ value: c.name, label: `#${c.name}${c.project ? `（📁 ${proj(c.project)?.title || c.project}）` : ''}${c.archived ? '（📦 已封存）' : ''}` })), hint: '預設 #排程，結果都會在那裡；要用專案資料夾或交接筆記的工作，選專案的工作頻道（結果也會記一份到 #排程）' },
      { key: 'watch_url', label: '🌐 監看網頁（選填）', value: s?.watch_url || '', placeholder: 'https://…', hint: '填了網址：每次時間到，Hub 會先自己讀這個網頁，跟上次比，有變化才把「變了什麼」交給派工員（或提醒你）；沒變化就什麼都不做、不用額度。要登入或要執行 JavaScript 才有內容的網頁讀不到' },
      { key: 'watch_match', label: '只看含這些字的行', value: s?.watch_match || '', placeholder: '例如 價格, 庫存（用逗號分開；不填 = 整頁）', hint: '網頁上常常有一直在變的東西（時間、瀏覽數、廣告），只看你在意的部分可以少很多誤報' },
      { key: 'prompt', label: '要做什麼', type: 'textarea', rows: 5, value: s?.prompt, placeholder: '例如：搜尋關於 BTC ETF 過去 24 小時的新聞，挑 3～5 則重點並附連結。' },
      { key: 'kind', label: '什麼時候', type: 'select', value: s?.kind || 'daily', options: [{ value: 'daily', label: '每天固定時間（可以只選星期幾）' }, { value: 'interval', label: '每隔一段時間' }, { value: 'once', label: '只執行一次' }] },
      { key: 'time', label: '幾點', value: s?.time || '09:00', placeholder: '09:00' },
      { key: 'days', label: '只在星期幾', type: 'checks', value: (s?.days || []).map(String), options: [1, 2, 3, 4, 5, 6, 0].map((n) => ({ value: String(n), label: '星期' + WEEK[n] })), hint: '都不勾 = 每天' },
      { key: 'every', label: '每隔幾分鐘', value: String(s?.every || 60), placeholder: '60', hint: '最少 5 分鐘；180 = 每 3 小時。注意：每次執行都會用到派工員的額度' },
      { key: 'at', label: '日期時間', value: s?.at ? dt(s.at) : dt(Date.now() + 3600_000), placeholder: '2026-11-25 09:00' },
      s && { key: 'enabled', label: '啟用', type: 'checkbox', value: s.enabled },
    ],
    onSubmit: async (v) => {
      if (v.__delete) await api('POST', '/api/schedules/delete', { id: s.id });
      else await api('POST', '/api/schedules', { id: s?.id, name: v.name, worker: v.worker, notify: v.notify, channel: v.channel, prompt: v.prompt, watch_url: v.watch_url, watch_match: v.watch_match, kind: v.kind, time: v.time, days: v.days.map(Number), every: Number(v.every), at: v.at, enabled: s ? v.enabled : true, by: me });
    },
  });
  const field = (k) => $('#f_' + k)?.closest('.f');
  const sync = () => { // show only the fields that matter for this kind of schedule
    const k = $('#f_kind').value;
    field('time').style.display = k === 'daily' ? '' : 'none';
    field('days').style.display = k === 'daily' ? '' : 'none';
    field('every').style.display = k === 'interval' ? '' : 'none';
    field('at').style.display = k === 'once' ? '' : 'none';
    field('notify').style.display = $('#f_worker').value ? 'none' : '';
    field('watch_match').style.display = $('#f_watch_url').value.trim() ? '' : 'none';
  };
  $('#f_kind').onchange = sync; $('#f_worker').onchange = sync; $('#f_watch_url').oninput = sync;
  if (!s) $('#f_template').onchange = () => {
    const t = SCHED_TEMPLATES.find((x) => x.key === $('#f_template').value);
    if (!t) return;
    $('#f_name').value = t.name; $('#f_prompt').value = t.prompt; $('#f_kind').value = t.kind;
    if (t.time) $('#f_time').value = t.time;
    if (t.every) $('#f_every').value = String(t.every);
    $$('#f_days input').forEach((i) => { i.checked = (t.days || []).includes(Number(i.value)); });
    if (t.web) setTimeout(() => $('#f_watch_url').focus(), 0);
    else $('#f_watch_url').value = '';
    if (t.worker === '') $('#f_worker').value = '';
    else if (!$('#f_worker').value && workers[0]) $('#f_worker').value = workers[0].value; // a job template needs someone to do it
    sync();
  };
  sync();
}

// 🤖 workers
const PERMS = [
  { value: 'read', label: '唯讀：只能看檔案、回答問題' },
  { value: 'edit', label: '可改檔：能修改專案資料夾的檔案' },
  { value: 'auto', label: '自動判斷：安全的指令自動放行' },
  { value: 'full', label: '完全放行：不經確認執行任何指令（危險）' },
];
const PERM_SHORT = { read: '唯讀', edit: '可改檔', auto: '自動判斷', full: '完全放行' };
const tok = (n) => (n == null ? '?' : n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
const barColor = (p) => (p >= 90 ? 'var(--call)' : p >= 75 ? 'var(--work)' : 'var(--idle)');
async function loadDispatch() { try { state.dispatch = await api('GET', '/api/dispatch'); } catch { /* no dispatcher */ } return state.dispatch; }
async function loadMemory() { try { state.memory = await api('GET', '/api/dispatch/memory'); } catch {} return state.memory; }
function workerCard(w, d) {
  const a = agentOf(w.name), on = w.enabled && d.enabled;
  const mem = (state.memory || []).filter((m) => m.worker === w.name);
  let box;
  if (a?.working) box = `<div class="stbox work"><div style="flex:1;font-size:13px"><b>⌨ #${esc(a.working.channel)}</b> · ${dur(a.working.started)}${a.working.queued ? ` · 排隊 ${a.working.queued}` : ''}</div><button class="btn warn sm" data-wstop="${esc(w.name)}">⏹ 停止</button></div>`;
  else if (a?.continues?.length) box = `<div class="stbox sleep"><div style="flex:1;font-size:13px">💤 額度用完 · ${whenAt(a.continues[0].at)} 回 #${esc(a.continues[0].channel)} 繼續</div></div>`;
  else box = `<div class="say">${!d.enabled ? '⏸ 派工員整體關閉中' : w.enabled ? '🚶 待命中，被 @ 就會開工' : '停用中：被 @ 也不會開工'}</div>`;
  const memHtml = mem.length ? `<div class="memr"><div class="lbl" style="margin:0">記憶（每個對話各一份）</div>${mem.map((m) => `<div class="mrow2"><b>#${esc(m.channel)}</b>${m.pct != null ? ` ${m.pct}%` : ''}<span class="faint">${m.used == null ? '讀不到用量' : `${tok(m.used)} / ${tok(m.window)}`} · 壓縮 ${m.compactions}${d.clear_after ? `/${d.clear_after}` : ''} 次${m.busy ? ' · ⏳' : ''}</span><button class="ib" data-memmenu="${esc(w.name)}" data-mch="${esc(m.channel)}" title="整理或清除這份記憶">⋯</button></div><div class="bar"><i style="width:${Math.min(100, m.pct || 0)}%;background:${barColor(m.pct)}"></i></div>`).join('')}</div>`
    : '<div class="faint" style="font-size:12px">還沒有記憶：第一次在某個對話工作時才會建立</div>';
  return `<div class="ccard${on ? '' : ' off'}" data-wname="${esc(w.name)}"><h3>${avatarHtml(w.name, '', { st: on ? stOf(a) : 'off' })}<span style="overflow:hidden;text-overflow:ellipsis">${esc(w.name)}</span><span class="sp"></span><button class="switch${w.enabled ? ' on' : ''}" data-wtoggle="${esc(w.name)}" title="${w.enabled ? '停用這位派工員' : '啟用這位派工員'}"></button></h3>
    <div class="chips"><span class="chip">${esc(TYPE_TITLE[w.type] || w.type)}</span><span class="chip">${esc(w.model || '預設模型')}</span>${w.effort ? `<span class="chip">${esc(w.effort)}</span>` : ''}<span class="chip">${PERM_SHORT[w.permission] || esc(w.permission)}</span>${w.persona ? '<span class="chip" title="有角色設定">🎭 角色設定</span>' : ''}</div>
    ${box}${memHtml}<div class="acts"><button class="btn sm" data-wedit="${esc(w.name)}">✏️ 編輯</button></div></div>`;
}
function sheetWorkers() {
  const s = sheet;
  if (!s.loaded) { s.loaded = true; Promise.all([loadDispatch(), loadMemory()]).then(() => { if (sheet === s) renderSheet(); }); }
  const d = state.dispatch;
  if (!d) { $('#sheet').innerHTML = `<div class="shead"><h2>🤖 派工員</h2><span class="sp"></span>${closeBtn}</div><div class="sbody"><div class="nempty">讀取中…</div></div>`; return; }
  const mem = state.memory || [];
  $('#sheet').innerHTML = `<div class="shead"><h2>🤖 派工員</h2><button class="switch${d.enabled ? ' on' : ''}" data-wall title="${d.enabled ? '關閉所有派工員' : '啟用派工員'}"></button><b style="font-size:13px">${d.enabled ? '啟用中' : '關閉中'}</b><span class="faint" style="font-size:13px">被 @ 名字或它所在的身分組時，自動在背景開工（會用到你的 Claude / Codex 額度）</span><span class="sp"></span><button class="ib" data-wrefresh title="重新讀取記憶用量">🔄</button><button class="btn" data-wadv>⚙ 進階設定</button><button class="btn pri" data-wadd>＋ 新增派工員</button>${closeBtn}</div>
    <div class="sbody"><div class="gset"><span>AI 互相 @ 最多接力 ${d.max_depth} 次</span><span>${d.compact_pct ? `記憶用到 ${d.compact_pct}% 自動壓縮` : '記憶壓縮交給指令列自己決定'}</span>${d.clear_after ? `<span>壓縮 ${d.clear_after} 次後整理並清除</span>` : ''}<span>額度用完：${d.auto_continue !== false ? '重置後自動繼續' : '不自動繼續'}</span><span title="不屬於專案的對話用的工作資料夾">📂 ${esc(d.default_cwd || '（沒設定預設資料夾）')}</span></div>
    <div class="grid3">${d.workers.map((w) => workerCard(w, d)).join('')}<button class="newcard" data-wadd>＋ 新增派工員</button></div>
    ${mem.length ? `<div style="margin-top:16px"><button class="btn warn sm" data-memall title="一次全部清掉、不寫交接筆記（交接筆記和訊息本身不受影響）">🗑 清除全部 ${mem.length} 份記憶…</button></div>` : ''}</div>`;
}
function editDispatchSettings() {
  const d = state.dispatch; if (!d) return loadDispatch().then((x) => x && editDispatchSettings());
  openForm({
    title: '🤖 派工員：進階設定',
    fields: [
      { key: 'auto_continue', label: '額度用完時，等重置後自動繼續', type: 'checkbox', value: d.auto_continue !== false, hint: '派工員做到一半額度用完時，會讀出重置時間，時間到了自動接著做（會在你不在時使用額度）。你先手動 @ 它，排程就會取消。' },
      { key: 'max_depth', label: 'AI 互相 @ 的接力上限（次數）', value: String(d.max_depth), placeholder: '例如 5', hint: '你 @ 一次就從 0 開始算；AI 每回覆一次 +1，算到上限就不再自動叫醒下一位。0 = AI 不能叫醒其他 AI；上限 100。' },
      { key: 'compact_pct', label: '記憶壓縮門檻（%）', value: String(d.compact_pct ?? 0), placeholder: '例如 70', hint: '派工員的對話記憶用到這個 % 時，由它自己的指令列（Claude Code、Codex、agy）把較早的內容壓縮成摘要，繼續同一個對話。0 = 用指令列自己的時機（很晚才壓縮），並在用到 75%／90% 時提醒。範圍 10～95。' },
      { key: 'clear_after', label: '壓縮幾次後整理並清除', value: String(d.clear_after ?? 0), placeholder: '例如 3', hint: '同一個對話壓縮到這個次數時，自動「整理後清除」：先寫交接筆記，再清除記憶從頭開始。只對專案的對話有效，其他對話只提醒。0 = 只壓縮、不清除；上限 20。' },
      { key: 'default_cwd', label: '不屬於專案的對話用的工作資料夾', value: d.default_cwd },
    ],
    onSubmit: async (v) => {
      const int = (x, lo, hi, msg) => { const n = Number(x || 0); if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(msg); return n; };
      const compact = int(v.compact_pct, 0, 95, '記憶壓縮門檻請輸入 0 或 10～95 的整數');
      if (compact > 0 && compact < 10) throw new Error('記憶壓縮門檻請輸入 0 或 10～95 的整數');
      state.dispatch = await api('POST', '/api/dispatch', { auto_continue: v.auto_continue, max_depth: int(v.max_depth, 0, 100, '接力上限請輸入 0～100 的整數'), compact_pct: compact, clear_after: int(v.clear_after, 0, 20, '壓縮幾次後整理請輸入 0～20 的整數'), default_cwd: v.default_cwd });
      renderSheet();
    },
  });
}
// One worker (new when w is null).
function editWorker(w) {
  const d = state.dispatch; if (!d) return loadDispatch().then((x) => x && editWorker(w));
  const type = w?.type || 'claude';
  const effortOpts = (t) => [{ value: '', label: '預設' }, ...(t === 'codex' ? ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] : ['low', 'medium', 'high', 'xhigh', 'max']).map((e) => ({ value: e, label: e }))];
  // every model the CLI offers (from the hub; Codex's list comes from its own model cache), newest first
  const modelOpts = (t, cur) => {
    const list = (d.models?.[t] || []).map((m) => ({ value: m.id, label: m.label === m.id ? m.id : `${m.label}（${m.id}）` }));
    if (cur && !list.some((o) => o.value === cur)) list.unshift({ value: cur, label: `${cur}（目前設定）` });
    return [{ value: '', label: '預設：指令列的預設模型（不是 App 裡選的）' }, ...list];
  };
  const detected = (t) => d.detected?.[t] || d.workers.find((x) => x.type === t)?.detected;
  openForm({
    title: w ? `派工員：${w.name}` : '新增派工員',
    deletable: !!w, deleteText: '刪除派工員',
    deleteConfirm: w ? `刪除派工員 ${w.name}？\n\n它會停止工作並離線，在各對話的記憶也會清除。訊息紀錄會保留。` : '',
    fields: [
      { key: 'name', label: '名字', value: w?.name, readonly: !!w, placeholder: '例如 claude-art、codex-review', hint: w ? '' : '在群組裡用 @名字 叫它；也可以把它加進身分組，用 @身分組 一起叫' },
      { key: 'type', label: '類型', type: 'select', value: type, options: Object.entries(TYPE_TITLE).map(([value, label]) => ({ value, label })), hint: w ? '類型建立後不能改' : 'Gemini 透過 Antigravity 的指令列 agy 執行，用你在 agy 登入的 Gemini 帳號' },
      { key: 'enabled', label: '啟用', type: 'checkbox', value: w ? w.enabled : true },
      { key: 'permission', label: '權限', type: 'select', value: w?.permission || 'edit', options: PERMS, hint: '要跑 Godot 之類的指令，需要「自動判斷」或「完全放行」' },
      { key: 'model', label: '模型', type: 'select', value: w?.model || '', options: modelOpts(type, w?.model), hint: '派工員不會跟著你在 App 裡選的模型走，建議選清楚' },
      { key: 'effort', label: '推理強度', type: 'select', value: w?.effort || '', options: effortOpts(type), hint: '越高越聰明，但越慢、越耗用量' },
      { key: 'persona', label: '角色設定', type: 'textarea', rows: 4, value: w?.persona, placeholder: '例如：你是工作群裡的聊天助理 ChatGPT，負責討論點子、潤色文字、回答問題。不要寫程式或改檔案，回答口語、精簡。', hint: '每次叫它都會給它看，用來決定它是什麼角色、怎麼回話；留空 = 一般的工作成員' },
      { key: 'web_sites', label: '可以讀的網站', value: (w?.web_sites || []).join(', '), placeholder: '例如 make.fun, github.com（用逗號分開）', hint: '派工員在背景執行時沒有人能核准，平常讀網頁會被拒絕。列在這裡的網站可以直接讀（WebFetch），其他權限不變。權限是「完全放行」時不需要填' },
      { key: 'ctx_limit', label: '記憶上限（token）', value: w?.ctx_limit ? String(w.ctx_limit) : '', placeholder: '例如 1000000', hint: 'agy 不會告訴 Hub 模型能記多少，所以填在這裡（用模型的上下文上限，例如 100 萬），記憶才能顯示用了幾 %。留空 = 只顯示用量' },
      { key: 'timeout_min', label: '單次最長時間（分鐘）', value: String(w?.timeout_min || 30) },
      { key: 'command', label: '執行檔路徑', value: w?.command, placeholder: detected(type) ? `自動找到：${detected(type)}` : '留空 = 自動尋找', hint: '留空會自動尋找。Claude Code 第一次使用前，要在終端機用它的執行檔跑一次 auth login 登入' },
    ],
    onSubmit: async (v) => {
      if (v.__delete) state.dispatch = await api('POST', '/api/dispatch/worker/delete', { name: w.name });
      else {
        const limit = v.ctx_limit.replace(/[,\s_]/g, '');
        if (limit && !/^\d+$/.test(limit)) throw new Error('記憶上限請填數字，例如 1000000');
        state.dispatch = await api('POST', '/api/dispatch/worker', { ...v, ctx_limit: Number(limit || 0), name: w?.name || v.name, type: w?.type || v.type, timeout_min: Number(v.timeout_min) });
      }
      renderSheet(); renderRoster();
    },
  });
  const sel = $('#f_type');
  const byType = () => { // fields only one type of worker has
    $('#f_web_sites').closest('.f').style.display = sel.value === 'claude' ? '' : 'none';
    $('#f_ctx_limit').closest('.f').style.display = sel.value === 'gemini' ? '' : 'none';
  };
  byType();
  if (w) sel.disabled = true;
  else sel.onchange = () => { // switching type updates the type-specific choices
    byType();
    $('#f_effort').innerHTML = effortOpts(sel.value).map((o) => `<option value="${o.value}">${o.label}</option>`).join('');
    $('#f_model').innerHTML = modelOpts(sel.value).map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('');
    $('#f_command').placeholder = detected(sel.value) ? `自動找到：${detected(sel.value)}` : '留空 = 自動尋找';
  };
}
async function clearMemory(name, channel, handoff) {
  const ask = handoff ? `請 ${name} 先寫 #${channel} 的交接筆記，然後清除它在這個對話的記憶？\n\n（會用到一次額度；結果會貼在 #${channel}）` : `直接清除 ${name} 在 #${channel} 的記憶？\n\n不會寫交接筆記，它下次從頭開始時只看得到對話最近的訊息和既有的交接筆記。`;
  if (!confirm(ask)) return;
  try { await api('POST', '/api/dispatch/memory/clear', { name, channel, handoff: !!handoff }); await loadMemory(); renderSheet(); } catch (err) { alert(err.message); }
}

// one click handler for every big window
$('#sheet').addEventListener('click', async (e) => {
  const t = e.target, at = (sel) => t.closest(sel);
  let b;
  if (at('[data-close]')) return closeSheet();
  // tasks
  if (at('[data-addtask]')) return addTask();
  if ((b = at('[data-task]'))) return editTask(Number(b.dataset.task));
  // projects
  if (at('[data-newproj]')) return editProject(null);
  if ((b = at('[data-cat]'))) { setCatFolded(b.dataset.cat, !catFolded(b.dataset.cat)); return renderSheet(); }
  if ((b = at('[data-editproj]'))) return editProject(b.dataset.editproj);
  if ((b = at('[data-goch]'))) return loadChannel(b.dataset.goch);
  if ((b = at('[data-ptasks]'))) return openSheet('tasks', { proj: b.dataset.ptasks, keep: true });
  if ((b = at('[data-pnotes]'))) return openSheet('notes', { project: b.dataset.pnotes, keep: true });
  if ((b = at('[data-unarch]'))) return archiveProject(b.dataset.unarch, false);
  // notes
  if (at('[data-addnote]')) return addNote(sheet.project);
  if ((b = at('[data-ntab2]'))) { sheet.project = b.dataset.ntab2; sheet.limit = 20; sheet.q = ''; return renderSheet(); }
  if (at('[data-nmore]')) { sheet.limit = Math.min(50, sheet.limit + 15); return renderSheet(); }
  if ((b = at('[data-editnote]'))) return editNote(Number(b.dataset.editnote));
  if ((b = at('[data-delnote]'))) { if (confirm(`刪除交接筆記 #${b.dataset.delnote}？無法復原。`)) api('POST', '/api/notes/delete', { id: Number(b.dataset.delnote), by: me }).catch((err) => alert(err.message)); return; }
  if ((b = at('.nb'))) return b.parentElement.classList.toggle('open');
  // schedules
  if (at('[data-snew]')) { if (!state.dispatch) await loadDispatch(); return editSchedule(null); }
  if ((b = at('[data-sedit]'))) { if (!state.dispatch) await loadDispatch(); return editSchedule(state.schedules.find((x) => x.id === Number(b.dataset.sedit))); }
  if ((b = at('[data-slast]'))) { e.preventDefault(); return jumpToMessage(b.dataset.sch, Number(b.dataset.slast)); }
  if (at('[data-spick]')) { sheet.pick = new Set(); return renderSheet(); }
  if (at('[data-spickend]')) { sheet.pick = null; return renderSheet(); }
  if ((b = at('[data-spickall]'))) { const p = SCHED_PICKS.find((x) => x.key === b.dataset.spickall); sheet.pick = new Set(state.schedules.filter(p.is).map((x) => x.id)); return schedPickSync(); }
  if (at('[data-sdel]')) return deletePicked();
  if (sheet.pick && (b = at('[data-sched]'))) { const id = Number(b.dataset.sched); if (!sheet.pick.delete(id)) sheet.pick.add(id); return schedPickSync(); }
  if ((b = at('[data-sauto]'))) {
    try { state.settings = await api('POST', '/api/settings', { schedule_autodelete: b.checked }); } catch (err) { b.checked = !b.checked; alert(err.message); }
    return;
  }
  if ((b = at('[data-srun]'))) {
    const was = b.textContent; b.disabled = true; b.textContent = '…';
    try { const r = await api('POST', '/api/schedules/run', { id: Number(b.dataset.srun) }); b.textContent = r.watch ? (r.message ? '✓ 有變化' : r.watch.startsWith('讀不到') ? '✗ 讀不到' : '✓ 沒變化') : '✓ 已發出'; }
    catch (err) { b.textContent = was; alert(err.message); }
    setTimeout(() => { b.disabled = false; b.textContent = was; }, 2500); return;
  }
  if ((b = at('[data-stoggle]'))) { const x = state.schedules.find((y) => y.id === Number(b.dataset.stoggle)); if (x) api('POST', '/api/schedules', { id: x.id, enabled: !x.enabled, by: me }).catch((err) => alert(err.message)); return; }
  // workers
  if (at('[data-wall]')) { try { state.dispatch = await api('POST', '/api/dispatch', { enabled: !state.dispatch.enabled }); renderSheet(); } catch (err) { alert(err.message); } return; }
  if ((b = at('[data-wtoggle]'))) { const w = workerOf(b.dataset.wtoggle); if (w) { try { state.dispatch = await api('POST', '/api/dispatch/worker', { name: w.name, enabled: !w.enabled }); renderSheet(); renderRoster(); } catch (err) { alert(err.message); } } return; }
  if ((b = at('[data-wedit]'))) return editWorker(workerOf(b.dataset.wedit));
  if (at('[data-wadd]')) return editWorker(null);
  if (at('[data-wadv]')) return editDispatchSettings();
  if (at('[data-wrefresh]')) { await Promise.all([loadDispatch(), loadMemory()]); return renderSheet(); }
  if ((b = at('[data-wstop]'))) return stopWork(b.dataset.wstop);
  if ((b = at('[data-memmenu]'))) {
    const r = b.getBoundingClientRect(), { memmenu: name, mch: ch } = b.dataset;
    return openCtx(r.left - 180, r.bottom + 4, `${name} 在 #${ch} 的記憶`, [
      { icon: '🧹', label: '整理後清除', hint: '先寫交接筆記', run: () => clearMemory(name, ch, true) },
      { icon: '🗑', label: '直接清除', danger: true, run: () => clearMemory(name, ch, false) },
    ]);
  }
  if (at('[data-memall]')) {
    const n = (state.memory || []).length;
    if (!confirm(`清除所有派工員在所有對話的記憶（共 ${n} 份）？\n\n不會寫交接筆記，無法復原。交接筆記和訊息本身不受影響。`)) return;
    try { await api('POST', '/api/dispatch', { reset_memory: true }); await loadMemory(); renderSheet(); } catch (err) { alert(err.message); }
  }
});
$('#sheet').addEventListener('change', (e) => {
  if (!sheet) return;
  if (e.target.id === 'tproj') { sheet.proj = e.target.value; renderSheet(); }
  if (e.target.id === 'twho') { sheet.who = e.target.value; renderSheet(); }
  if (e.target.id === 'tdone') { sheet.done = e.target.checked; renderSheet(); }
});
$('#sheet').addEventListener('input', (e) => {
  if (e.target.id === 'nq') { sheet.q = e.target.value; const pos = e.target.selectionStart; renderSheet(); const q = $('#nq'); q.focus(); q.setSelectionRange(pos, pos); }
});
// dragging task cards between the board's columns
let dragTask = null;
$('#sheet').addEventListener('dragstart', (e) => { const c = e.target.closest?.('[data-task]'); if (!c) return; dragTask = Number(c.dataset.task); e.dataTransfer.setData('text/plain', '#' + dragTask); e.dataTransfer.effectAllowed = 'move'; setTimeout(() => c.classList.add('dragging'), 0); });
$('#sheet').addEventListener('dragend', () => { dragTask = null; $$('#sheet .dragging, #sheet .over').forEach((x) => x.classList.remove('dragging', 'over')); });
$('#sheet').addEventListener('dragover', (e) => {
  const col = dragTask != null && e.target.closest?.('[data-col]'); if (!col) return;
  e.preventDefault(); e.dataTransfer.dropEffect = 'move';
  $$('#sheet .col.over').forEach((x) => x !== col && x.classList.remove('over')); col.classList.add('over');
});
$('#sheet').addEventListener('drop', (e) => {
  const col = e.target.closest?.('[data-col]'); if (!col || dragTask == null) return;
  e.preventDefault(); const id = dragTask; dragTask = null; setTaskStatus(id, col.dataset.col);
});

// ---------- search & commands (Ctrl K) ----------
let palSel = 0, palItems = [], palTimer = 0, palTok = 0, palMsgs = { q: null, list: [] };
const isPalOpen = () => !$('#pal').hidden;
function openPal(q = '') {
  closePicker(); closeNotif();
  $('#pal').hidden = false; document.body.classList.add('pal-open');
  const i = $('#palq'); i.value = q; palSel = 0; palMsgs = { q: null, list: [] };
  renderPal(); i.focus(); i.setSelectionRange(q.length, q.length);
}
function closePal() { if (!isPalOpen()) return; $('#pal').hidden = true; document.body.classList.remove('pal-open'); }
function hlText(text, term) {
  const s = esc(text); if (!term) return s;
  const t = esc(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return s.replace(new RegExp(t, 'gi'), (x) => `<mark>${x}</mark>`);
}
function snippet(text, term, len = 90) {
  const s = plain(text), i = term ? s.toLowerCase().indexOf(term.toLowerCase()) : -1;
  const from = i > 25 ? i - 20 : 0;
  return (from ? '…' : '') + s.slice(from, from + len) + (s.length > from + len ? '…' : '');
}
const ACTIONS = () => [
  { ic: '＋', label: '新增任務', run: () => addTask() },
  { ic: '＋', label: '新增專案', run: () => editProject(null) },
  { ic: '＋', label: '新增對話（頻道）', run: () => editChannel(null) },
  { ic: '＋', label: '新增排程', run: async () => { if (!state.dispatch) await loadDispatch(); editSchedule(null); } },
  { ic: '📝', label: '寫交接筆記', run: () => addNote() },
  { ic: '📋', label: '任務看板', run: () => openSheet('tasks', { keep: true }) },
  { ic: '📁', label: '專案總覽', run: () => openSheet('projects', { keep: true }) },
  { ic: '📚', label: '交接筆記', run: () => openSheet('notes', { keep: true }) },
  { ic: '⏰', label: '排程', run: () => openSheet('sched', { keep: true }) },
  { ic: '🤖', label: '派工員', run: () => openSheet('workers', { keep: true }) },
  { ic: '⚙', label: '派工員進階設定', run: editDispatchSettings },
  { ic: '🏷', label: '身分組', run: editRoles },
  { ic: '⌂', label: '看整個辦公室', run: () => window.office?.fit() },
  { ic: '🪑', label: '調整座位', run: () => toggleSeats(true) },
  { ic: '🌗', label: '切換白天／夜晚', run: toggleTheme },
  { ic: '✓', label: '全部對話標為已讀', run: () => markRead(state.channels.map((c) => c.name)) },
  { ic: '✏️', label: '改我的名字', run: renameMe },
  { ic: '⚙', label: '設定', run: editSettings },
];
function palResults(raw) {
  const s = raw.trim(), mode = s[0] === '#' ? 'ch' : s[0] === '@' ? 'mem' : '';
  const t = (mode ? s.slice(1) : s).trim(), tl = t.toLowerCase();
  const hit = (...xs) => !tl || xs.some((x) => String(x || '').toLowerCase().includes(tl));
  const out = [];
  const push = (g, list, max) => list.slice(0, max).forEach((it) => out.push({ g, ...it }));
  // "#channel words": search inside one conversation
  const inCh = mode === 'ch' && chan(s.slice(1).split(/\s+/)[0]) && /\s/.test(s) ? s.slice(1).split(/\s+/)[0] : null;
  if (inCh) return { out, msgQ: s.slice(1 + inCh.length).trim(), msgCh: inCh };
  if (!s) {
    push('最近的對話', state.recent.filter(liveCh).map((n) => ({ ic: chIcon(chan(n)), html: esc(n), small: agoShort(chan(n).last_at), run: () => loadChannel(n) })), 5);
    push('動作', ACTIONS(), 8);
    return { out };
  }
  if (mode !== 'mem') push('對話', state.channels.filter((c) => !shelved(c.project) && hit(c.name, c.topic, proj(c.project)?.title)).sort((a, b) => a.archived - b.archived || (b.last_id || 0) - (a.last_id || 0))
    .map((c) => ({ ic: chIcon(c), html: `${hlText(c.name, t)}${c.project ? ' ' + ptag(c.project, { short: true }) : ''}`, small: c.archived ? '已封存' : agoShort(c.last_at), run: () => loadChannel(c.name) })), mode ? 12 : 5);
  if (mode !== 'ch') push('成員', people().filter((a) => hit(a.name, a.label)).map((a) => ({ ic: avatarHtml(a.name, 'xs'), html: `${hlText(a.name, t)}${a.label && a.label !== a.name ? ` <span class="tag">${esc(a.label)}</span>` : ''}`, small: plain(activityHtml(a, stOf(a), asks()).replace(/<[^>]+>/g, '')), run: () => openMember(a.name, { locate: true }) })), mode ? 12 : 5);
  if (!mode) {
    push('專案', state.projects.filter((p) => !p.archived && hit(p.name, p.title, p.description)).map((p) => ({ ic: '📁', html: hlText(p.title || p.name, t), small: `#${p.name}`, run: () => (chan(p.name) ? loadChannel(p.name) : openSheet('projects', { keep: true })) })), 4);
    const idm = /^#?(\d+)$/.exec(t);
    push('任務', state.tasks.filter((x) => !shelved(x.project) && (idm ? x.id === Number(idm[1]) : hit(x.title, x.description))).map((x) => ({ ic: '📋', html: `#${x.id} ${hlText(x.title, idm ? '' : t)}`, small: `${STATUS[x.status]}${x.assignee ? ' · @' + x.assignee : ''}`, run: () => editTask(x.id) })), 5);
    push('動作', ACTIONS().filter((a) => hit(a.label)).map((a) => ({ ...a, html: hlText(a.label, t) })), 5);
  }
  // making a task out of what you typed comes last, so Enter never picks it before a real match
  const tail = mode ? [] : [{ g: '用這段文字', ic: '＋', html: `新增任務「${esc(t)}」`, run: () => addTask({ title: t }) }];
  return { out, tail, msgQ: !mode && t.length >= 2 ? t : null };
}
function renderPal() {
  const raw = $('#palq').value, { out, tail = [], msgQ, msgCh } = palResults(raw);
  const key = msgQ ? `${msgCh || ''}|${msgQ}` : null;
  if (key && palMsgs.q !== key) {
    palMsgs = { q: key, list: null };
    clearTimeout(palTimer);
    const my = ++palTok;
    palTimer = setTimeout(() => api('GET', `/api/search?q=${enc(msgQ)}&limit=12${msgCh ? '&channel=' + enc(msgCh) : ''}`).then((l) => { if (my === palTok) { palMsgs = { q: key, list: l.filter((m) => !shelved(chan(m.channel)?.project)) }; renderPal(); } }).catch(() => {}), 220);
  }
  if (msgQ) {
    if (palMsgs.list === null) out.push({ g: msgCh ? `#${msgCh} 裡的訊息` : '訊息', ic: '…', html: '<span class="faint">搜尋中…</span>', run: () => {} });
    else palMsgs.list.forEach((m) => out.push({ g: msgCh ? `#${msgCh} 裡的訊息` : '訊息', ic: avatarHtml(m.author, 'xs'), html: `<b>${esc(m.author)}</b> · #${esc(m.channel)}　${hlText(snippet(m.content, msgQ), msgQ)}`, small: agoShort(m.created_at), run: () => jumpToMessage(m.channel, m.id) }));
  }
  out.push(...tail);
  palItems = out;
  palSel = Math.max(0, Math.min(palSel, out.length - 1));
  let g = null;
  $('#palres').innerHTML = out.map((it, i) => `${it.g !== g ? `<div class="g">${esc((g = it.g))}</div>` : ''}<div class="it${i === palSel ? ' sel' : ''}" data-pi="${i}"><span class="ic">${it.ic || ''}</span><span class="x">${it.html ?? esc(it.label)}</span>${it.small ? `<small>${esc(it.small)}</small>` : ''}</div>`).join('')
    || `<div class="none">${msgQ && palMsgs.list?.length === 0 ? '找不到符合的東西' : '找不到符合的東西'}</div>`;
  $('#palres .sel')?.scrollIntoView({ block: 'nearest' });
}
function runPal(i) { const it = palItems[i]; if (!it || it.ic === '…') return; closePal(); it.run(); }
$('#palq').oninput = () => { palSel = 0; renderPal(); };
$('#palq').onkeydown = (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); palSel = (palSel + (e.key === 'ArrowDown' ? 1 : -1) + palItems.length) % Math.max(1, palItems.length); renderPal(); }
  else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); runPal(palSel); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePal(); }
};
$('#palres').onclick = (e) => { const it = e.target.closest('[data-pi]'); if (it) runPal(Number(it.dataset.pi)); };
$('#palres').onmousemove = (e) => { const it = e.target.closest('[data-pi]'); if (it && Number(it.dataset.pi) !== palSel) { palSel = Number(it.dataset.pi); $$('#palres .it').forEach((x) => x.classList.toggle('sel', x === it)); } };

// ---------- notifications ----------
let ntab = 'me';
const isNotifOpen = () => !$('#notif').hidden;
function openNotif(tab) {
  closePal(); closePicker();
  if (tab) ntab = tab;
  $('#notif').hidden = false; $('#hbell').classList.add('on');
  if (ntab === 'all' && !state.feed) loadFeed();
  renderNotif();
}
function closeNotif() { if (!isNotifOpen()) return; $('#notif').hidden = true; $('#hbell').classList.remove('on'); }
const notShelved = (l) => l.filter((m) => !shelved(chan(m.channel)?.project));
function loadFeed() { api('GET', `/api/search?others=${enc(me)}&limit=40`).then((l) => { state.feed = notShelved(l); if (isNotifOpen()) renderNotif(); }).catch(() => {}); }
async function loadMentions() { if (!me) return; try { state.mentions = notShelved(await api('GET', `/api/search?mention=${enc(me)}&limit=50`)); } catch {} renderUnread(); }
function renderNotif() {
  if (!isNotifOpen()) return;
  const un = unreadMentions();
  $$('#notif [data-ntab]').forEach((b) => { b.classList.toggle('on', b.dataset.ntab === ntab); if (b.dataset.ntab === 'me') b.textContent = un.length ? `@我 ${un.length}` : '@我'; });
  $('#nread').hidden = ntab !== 'me' || !un.length;
  let html;
  if (ntab === 'me') {
    html = state.mentions.map((m) => {
      const isNew = m.id > (state.lastSeen[m.channel] || 0);
      const sys = m.kind === 'system' || m.author === 'system';
      return `<div class="nt${isNew ? ' new' : ''}" data-mjump="${m.id}" data-mch="${esc(m.channel)}"><span class="ni" style="background:${sys ? 'var(--accs)' : 'var(--calls)'}">${sys ? '📋' : '📣'}</span><div class="tx"><b>${esc(m.author)}</b> 在 #${esc(m.channel)} ${sys ? '通知你' : '提到你'}<div class="q">${esc(snippet(m.content, '', 80) || '[圖片]')}</div><div class="tm">${ago(m.created_at)}</div></div></div>`;
    }).join('') || '<div class="nempty">還沒有人 @ 你</div>';
  } else {
    const items = [...state.events.map((ev) => ({ at: ev.at, html: `<div class="nt" ${ev.ch ? `data-goch2="${esc(ev.ch)}"` : ''}><span class="ni">${ev.icon}</span><div class="tx">${ev.title}${ev.sub ? `<div class="q">${ev.sub}</div>` : ''}<div class="tm">${ago(ev.at)}</div></div></div>` })),
      ...(state.feed || []).map((m) => ({ at: m.created_at, html: `<div class="nt" data-mjump="${m.id}" data-mch="${esc(m.channel)}">${avatarHtml(m.author, '')}<div class="tx"><b>${esc(m.author)}</b> · #${esc(m.channel)}<div class="q">${esc(snippet(m.content, '', 80) || '[圖片]')}</div><div class="tm">${ago(m.created_at)}</div></div></div>` }))]
      .sort((a, b) => b.at - a.at).slice(0, 60);
    html = state.feed === null && !items.length ? '<div class="nempty">讀取中…</div>' : items.map((x) => x.html).join('') || '<div class="nempty">還沒有動態</div>';
  }
  $('#nlist').innerHTML = html;
}
$('#notif').onclick = (e) => {
  const tb = e.target.closest('[data-ntab]'); if (tb) { ntab = tb.dataset.ntab; if (ntab === 'all') loadFeed(); return renderNotif(); }
  if (e.target.closest('#nread')) return markRead([...new Set(unreadMentions().map((m) => m.channel))]);
  const j = e.target.closest('[data-mjump]'); if (j) { closeNotif(); return jumpToMessage(j.dataset.mch, Number(j.dataset.mjump)); }
  const g = e.target.closest('[data-goch2]'); if (g) { closeNotif(); return loadChannel(g.dataset.goch2); }
};
function logEvent(ev) { state.events.unshift({ at: Date.now(), ...ev }); state.events.length = Math.min(state.events.length, 30); if (isNotifOpen()) renderNotif(); }

// ---------- toasts ----------
function toast({ icon, title, sub, run, ms = 7000 }) {
  if (store.get('hub.toasts', '1') !== '1') return;
  const el = document.createElement('div'); el.className = 'toast glass';
  el.innerHTML = `<span class="ti">${icon}</span><div class="tx">${title}${sub ? `<div>${sub}</div>` : ''}</div>${run ? '<button class="btn sm">看看</button>' : ''}<button class="ib" data-tx title="關閉">✕</button>`;
  let timer;
  const close = () => { clearTimeout(timer); el.classList.add('out'); setTimeout(() => el.remove(), 200); };
  el.onclick = (e) => { close(); if (!e.target.closest('[data-tx]')) run?.(); };
  el.onmouseenter = () => clearTimeout(timer);
  el.onmouseleave = () => { timer = setTimeout(close, 2500); };
  $('#toasts').prepend(el);
  while ($('#toasts').children.length > 3) $('#toasts').lastElementChild.remove();
  timer = setTimeout(close, ms);
}
const watching = (ch) => chatOpen() && state.channel === ch && document.visibilityState === 'visible' && document.hasFocus();
function diffAgents(prev, next) { // work that finished, quota that ran out: toasts and the activity list
  for (const a of next) {
    const p = prev.find((x) => x.name === a.name);
    if (!p) continue;
    const pw = p.working, nw = a.working;
    if (pw && (!nw || nw.channel !== pw.channel || nw.started !== pw.started)) {
      const ev = { icon: '✅', ch: pw.channel, title: `<b>${esc(a.name)}</b> 在 #${esc(pw.channel)} 做完了`, sub: `花了 ${dur(pw.started)}` };
      logEvent(ev);
      if (!watching(pw.channel) && !a.continues?.length) toast({ ...ev, run: () => loadChannel(pw.channel) });
    }
    if (!p.continues?.length && a.continues?.length) {
      const c = a.continues[0], ev = { icon: '💤', ch: c.channel, title: `<b>${esc(a.name)}</b> 額度用完了`, sub: `${whenAt(c.at)} 自動回 #${esc(c.channel)} 繼續` };
      logEvent(ev); toast({ ...ev, run: () => openMember(a.name, { locate: true }) });
    }
  }
}

// ---------- dialogs ----------
const agentOptions = () => state.agents.filter((a) => a.name !== 'system' && !isSlot(a)).map((a) => ({ value: a.name, label: `${a.name}${a.kind === 'human' ? '（人類）' : ''}` }));
const roleOptions = () => state.roles.map((r) => ({ value: r.name, label: '@' + r.name, color: r.color }));
const projectOptions = () => [{ value: '', label: '（不屬於專案）' }, ...state.projects.filter((p) => !p.archived).map((p) => ({ value: p.name, label: p.title || p.name }))];
function editProject(name) {
  const p = name ? proj(name) : null;
  openForm({
    title: p ? `專案設定：${p.title || p.name}` : '新增專案', deletable: !!p, deleteText: '刪除專案',
    deleteConfirm: p ? `刪除專案「${p.title || p.name}」？\n\n會一起刪除：\n・對話 ${state.channels.filter((c) => c.project === p.name && c.name !== 'general').map((c) => '#' + c.name).join('、') || '（無）'} 和裡面所有訊息\n・這個專案的交接筆記和任務\n\n無法復原。只是暫時不用的話，可以改用「封存」。` : '',
    fields: [
      { key: 'name', label: '專案代號', hint: p ? '英數字，也是專案工作頻道的名稱' : '英數字。會建立兩個對話：#代號（主要工作）和 #代號-成果（階段完成時報告成果）', value: p?.name, readonly: !!p, placeholder: '例如 my-app' },
      { key: 'title', label: '顯示名稱', value: p?.title, placeholder: '例如 我的 App' },
      { key: 'folders', label: '允許修改的資料夾', hint: '一行一個；AI 會依工作資料夾自動加入專案', type: 'textarea', value: p?.folders.join('\n'), placeholder: 'D:\\Projects\\my-app' },
      { key: 'category', label: '🗂️ 大項目', hint: '同性質的專案填同一個名稱，📁 專案裡會把它們收在一起；留空 = 不歸類', value: p?.category, list: categories(), placeholder: '例如 賞金比賽' },
      { key: 'description', label: '說明', type: 'textarea', rows: 2, value: p?.description },
      { key: 'rules', label: '專案規則', hint: '會告訴每個加入的 AI', type: 'textarea', rows: 4, value: p?.rules, placeholder: '例如：只用 TypeScript；改動前先開任務；不要改 .env' },
      { key: 'self_schedule', label: '⏰ 讓派工員自己掛提醒', type: 'checkbox', value: p ? !!p.self_schedule : false, hint: '勾了之後，派工員需要等到某個時間再做事時（例如繪圖額度恢復、比賽截止前去查結果），可以自己建立一次性排程，時間到在這個專案的頻道叫自己繼續。掛好的排程都在 ⏰ 排程裡，可以停用或刪除' },
      { key: 'roles', label: '可以看到這個專案的身分組', hint: `會同步到 #${p?.name || '代號'} 和 #${p?.name || '代號'}-成果；之後在專案下新開的對話也會預設套用。都不勾 = 所有人；人類永遠看得到`, type: 'checks', options: roleOptions(), value: p?.roles || [], empty: '還沒有身分組（右上角你的選單 → 身分組）' },
    ],
    onSubmit: async (v) => {
      if (v.__delete) { await api('POST', '/api/projects/delete', { name: p.name }); return; }
      const saved = await api('POST', '/api/projects', { ...v, name: p?.name || v.name, folders: v.folders.split('\n'), author: me });
      if (!p) setTimeout(() => loadChannel(saved.name), 150);
    },
  });
}
function editChannel(name, projectDefault) {
  const c = name ? chan(name) : null;
  openForm({
    title: c ? `對話設定：#${c.name}` : '新增對話（頻道）',
    deletable: !!c && !FIXED_CH.has(c.name), deleteText: '刪除對話',
    deleteConfirm: c ? `刪除 #${c.name}？\n\n裡面所有訊息和圖片都會一起刪除，無法復原。只是暫時不用的話，可以改用「封存」。` : '',
    fields: [
      { key: 'name', label: '名稱', value: c?.name, readonly: !!c, placeholder: '例如 frontend' },
      { key: 'topic', label: '主題', value: c?.topic, hint: '顯示在對話名稱下面' },
      { key: 'project', label: '所屬專案', type: 'select', options: projectOptions(), value: c ? (c.project || '') : (projectDefault || '') },
      { key: 'roles', label: '可以看到這個對話的身分組', hint: '都不勾 = 所有人；人類永遠看得到', type: 'checks', options: roleOptions(), value: c ? c.roles : (proj(projectDefault)?.roles || []), empty: '還沒有身分組（右上角你的選單 → 身分組）' },
    ],
    onSubmit: async (v) => {
      if (v.__delete) return api('POST', '/api/channels/delete', { name: c.name });
      if (!c && !norm(v.name)) throw new Error('請輸入名稱');
      const saved = await api('POST', '/api/channels', { ...v, name: c?.name || v.name, author: me });
      if (!c) setTimeout(() => loadChannel(saved.name), 150);
    },
  });
}
function editRoles() {
  openForm({
    title: '🏷 身分組', okText: '關閉', cancelText: '',
    fields: [{ key: 'list', type: 'html', html: `<small class="faint">用 @身分組 一次通知整組；對話和專案也可以只開放給某些身分組看。</small><div class="wlist" style="margin-top:8px">${state.roles.map((r) => `<div class="wrow" data-role="${esc(r.name)}"><i style="width:12px;height:12px;border-radius:50%;background:${r.color}"></i><div class="wt">@${esc(r.name)}<small>${state.agents.filter((a) => a.roles.includes(r.name)).length} 人</small></div><span>›</span></div>`).join('') || '<span class="faint" style="padding:6px">還沒有身分組，例如 frontend、backend、reviewer。</span>'}<button type="button" class="wadd" data-addrole>＋ 新增身分組</button></div>` }],
    onSubmit: async () => {},
  });
  $('#dlgcancel').style.display = 'none';
  $('#dlgform .wlist').onclick = (e) => { const r = e.target.closest('[data-role]'); if (r) return editRole(r.dataset.role); if (e.target.closest('[data-addrole]')) editRole(null); };
}
function editRole(name) {
  const r = name ? state.roles.find((x) => x.name === name) : null;
  const known = agentOptions().map((o) => o.value);
  const patterns = (r?.members || []).filter((m) => !known.includes(m));
  openForm({
    title: r ? `身分組：@${r.name}` : '新增身分組', deletable: !!r,
    fields: [
      { key: 'name', label: '名稱', hint: '用 @名稱 就能通知整組', value: r?.name, placeholder: '例如 frontend' },
      { key: 'color', label: '顏色', type: 'color', value: r?.color || PALETTE[state.roles.length % PALETTE.length] },
      { key: 'members', label: '成員', type: 'checks', options: agentOptions(), value: r?.members || [], empty: '還沒有成員' },
      { key: 'patterns', label: '自動加入規則', hint: '一行一個，可以用 *，例如 claude* 代表所有 Claude 對話（包含之後新開的）', type: 'textarea', rows: 2, value: patterns.join('\n'), placeholder: 'codex*' },
    ],
    onSubmit: async (v) => {
      if (v.__delete) await api('POST', '/api/roles/delete', { name: r.name });
      else {
        if (!norm(v.name)) throw new Error('請輸入名稱');
        await api('POST', '/api/roles', { name: v.name, old_name: r?.name, color: v.color, members: [...v.members, ...v.patterns.split('\n')] });
      }
      setTimeout(editRoles, 60);
    },
  });
}
function addTask(prefill = {}) {
  const p = (sheet?.name === 'tasks' && sheet.proj && sheet.proj !== '-' ? sheet.proj : null) || chan(state.channel)?.project;
  openForm({
    title: '新增任務', okText: '建立',
    fields: [
      { key: 'title', label: '標題', value: prefill.title || '' },
      { key: 'description', label: '說明', type: 'textarea', rows: 3 },
      { key: 'assignee', label: '指派給', type: 'select', options: [{ value: '', label: '（未指派）' }, ...agentOptions()], value: '' },
      { key: 'project', label: '專案', type: 'select', options: projectOptions(), value: proj(p) && !proj(p).archived ? p : '' },
    ],
    onSubmit: async (v) => { if (!v.title) throw new Error('請輸入標題'); await api('POST', '/api/tasks', { ...v, created_by: me }); },
  });
}
function editSettings() {
  openForm({
    title: '設定',
    fields: [
      { key: 'theme', label: '外觀', type: 'select', value: themePref(), options: [{ value: 'light', label: '☀️ 白天（淺色）' }, { value: 'dark', label: '🌙 夜晚（深色）' }, { value: 'auto', label: '🖥 跟電腦設定一樣' }] },
      { key: 'toasts', label: '跳出小提示', type: 'checkbox', value: store.get('hub.toasts', '1') === '1', hint: '有人 @ 你、誰做完工作、誰額度用完時，左下角跳出提示（只在這個瀏覽器）' },
      { key: 'ahRoster', label: '自動隱藏團隊列表', type: 'checkbox', value: autoHide('roster'), hint: '平常收起來，滑鼠移到畫面左邊緣才滑出來（像 Windows 的工作列）' },
      { key: 'ahDock', label: '自動隱藏下方工具列', type: 'checkbox', value: autoHide('dock'), hint: '平常收起來，滑鼠移到畫面下緣才滑出來' },
      { key: 'ahSearch', label: '自動隱藏上方搜尋列', type: 'checkbox', value: autoHide('search'), hint: '平常收起來，滑鼠移到畫面上緣中間才滑出來；Ctrl K 照樣能搜尋' },
      { key: 'allow_rename', label: '允許 AI 自己改名', type: 'checkbox', value: state.settings.allow_rename !== false, hint: 'AI 會依職責改名，例如 claude-frontend' },
    ],
    onSubmit: async (v) => {
      setTheme(v.theme); store.set('hub.toasts', v.toasts ? '1' : '0');
      if (v.ahRoster !== autoHide('roster')) setAutoHide('roster', v.ahRoster);
      if (v.ahDock !== autoHide('dock')) setAutoHide('dock', v.ahDock);
      if (v.ahSearch !== autoHide('search')) setAutoHide('search', v.ahSearch);
      if (v.allow_rename !== (state.settings.allow_rename !== false)) state.settings = await api('POST', '/api/settings', { allow_rename: v.allow_rename });
    },
  });
}
async function editProfile(name) {
  const a = agentOf(name); if (!a) return;
  const prof = await api('GET', `/api/profiles?name=${enc(name)}`);
  const isAgent = a.kind !== 'human';
  const looks = window.office?.lookOptions?.() || [];
  const exprs = window.office?.exprOptions?.() || [];
  openForm({
    title: `成員：${name}`,
    fields: [
      { key: 'avatar', label: '頭貼', type: 'avatar', name, value: a.avatar },
      { key: 'label', label: '標籤', hint: `顯示在名字旁邊；留空 = ${isAgent ? a.base : '人類'}`, value: prof.member?.label || '', placeholder: prof.type?.label || (isAgent ? a.base : '人類') },
      isAgent && { key: 'scope', label: '頭貼和標籤套用到', type: 'select', value: 'member', options: [{ value: 'member', label: `只有 ${name}` }, { value: 'type', label: `所有 ${a.base} 對話（${a.base}、${a.base}-2…的預設）` }] },
      looks.length > 1 && { key: 'look', label: '辦公室小人形象', type: 'select', value: window.office.getLook(name) || '', options: [{ value: '', label: '自動（依成員類型）' }, ...looks] },
      exprs.length > 1 && { key: 'expr', label: '辦公室 3D 表情差分', type: 'select', value: window.office.getExpr(name) || 'auto', options: exprs },
      a.status && { key: 'status', label: '目前狀態（由 AI 自己回報）', value: a.status, readonly: true },
    ],
    onSubmit: async (v) => {
      if (v.look !== undefined) window.office?.setLook(name, v.look);
      if (v.expr !== undefined) window.office?.setExpr(name, v.expr);
      const body = { name, scope: v.scope || 'member', label: v.label };
      if (v.avatar.remove) body.avatar = null;
      else if (v.avatar.file) body.avatar = await resizeImage(v.avatar.file);
      await api('POST', '/api/profiles', body);
    },
  });
  // the label box always shows the value of the scope being edited, so saving never wipes the other one
  if (isAgent) $('#f_scope').onchange = (e) => { $('#f_label').value = (e.target.value === 'type' ? prof.type?.label : prof.member?.label) || ''; };
}
function renameMe() {
  openForm({
    title: '改名', fields: [{ key: 'name', label: '新名字', value: me }],
    onSubmit: async (v) => {
      const n = norm(v.name); if (!n) throw new Error('請輸入名字');
      if (n === me) return;
      if (state.agents.some((a) => a.name === me)) await api('POST', '/api/agents/rename', { name: me, new_name: n });
      me = n; store.set('hub.name', me); await heartbeat(); loadMentions(); renderPeople();
    },
  });
}
function deleteChannel(name) {
  if (confirm(`刪除 #${name}？\n\n裡面所有訊息和圖片都會一起刪除，無法復原。`)) api('POST', '/api/channels/delete', { name }).catch((err) => alert(err.message));
}
function archiveChannel(name, on) {
  if (on && !confirm(`封存 #${name}？\n\n・訊息和圖片都保留，可以隨時看（唯讀，不能再發訊息）\n・派工員在這個對話的記憶會清除（正在這裡做的工作會停止）\n・在這個對話執行的排程會停用\n\n之後可以右鍵取消封存。`)) return;
  api('POST', '/api/channels/archive', { name, archived: on, by: me }).catch((err) => alert(err.message));
}
function archiveProject(name, on) {
  const p = proj(name);
  const chs = state.channels.filter((c) => c.project === name && !FIXED_CH.has(c.name)).map((c) => '#' + c.name).join('、') || '（無）';
  if (on && !confirm(`封存專案「${p?.title || name}」？\n\n・保留：對話 ${chs} 的訊息、交接筆記、任務（唯讀）\n・派工員在這些對話的記憶會清除（正在做的工作會停止）\n・這些對話的排程會停用\n\n之後可以在 📁 專案 取消封存。`)) return;
  api('POST', '/api/projects/archive', { name, archived: on, by: me }).catch((err) => alert(err.message));
}

// ---------- right-click menus ----------
const copy = (t) => navigator.clipboard?.writeText(t).catch(() => {});
const ctx = $('#ctx');
const closeCtx = () => ctx.classList.remove('on');
// items: { icon, label, hint, run, danger, disabled, chk } | '-' (separator) | falsy (skipped)
function openCtx(x, y, title, items) {
  ctx.dataset.for = ''; // which button opened it, when one did (see unreadMenu)
  const list = items.filter(Boolean).filter((it, i, a) => it !== '-' || (i > 0 && a[i - 1] !== '-' && i < a.length - 1));
  ctx.innerHTML = (title ? `<div class="hd">${esc(title)}</div>` : '') + list.map((it, i) => (it === '-' ? '<hr>'
    : `<button type="button" data-i="${i}" class="${it.danger ? 'danger' : ''}${it.chk ? ' chk' : ''}" ${it.disabled ? 'disabled' : ''}><span>${it.icon || ''}</span>${esc(it.label)}${it.hint ? `<small>${esc(it.hint)}</small>` : ''}</button>`)).join('');
  ctx.onclick = (e) => { const b = e.target.closest('button[data-i]'); if (!b || b.disabled) return; closeCtx(); list[+b.dataset.i].run(); };
  ctx.classList.add('on');
  const r = ctx.getBoundingClientRect();
  ctx.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 6)) + 'px';
  ctx.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 6)) + 'px';
}
addEventListener('blur', closeCtx); addEventListener('resize', closeCtx);
document.addEventListener('wheel', closeCtx, { passive: true });
function channelMenu(name) {
  const c = chan(name), p = c?.project && proj(c.project);
  return [
    { icon: '💬', label: `開啟 #${name}`, run: () => loadChannel(name) },
    state.recent.includes(name) && liveCh(name) && { icon: '✕', label: '關閉對話', hint: '從分頁拿掉，訊息都還在', run: () => closeTab(name) },
    { icon: '✓', label: '標為已讀', disabled: !state.unread[name], run: () => markRead([name]) },
    { icon: '✓', label: '全部對話標為已讀', disabled: !Object.values(state.unread).some(Boolean), run: () => markRead(state.channels.map((x) => x.name)) },
    { icon: '#', label: '複製名稱', hint: `#${name}`, run: () => copy('#' + name) },
    '-',
    c && { icon: '⚙', label: '對話設定', run: () => editChannel(name) },
    p && { icon: '📁', label: '專案設定', hint: p.title || p.name, run: () => editProject(p.name) },
    p && { icon: '＋', label: '在這個專案新增對話', run: () => editChannel(null, p.name) },
    '-',
    c && !FIXED_CH.has(name) && (c.archived
      ? { icon: '📤', label: '取消封存', hint: p?.archived ? '專案也已封存' : '', disabled: !!p?.archived, run: () => archiveChannel(name, false) }
      : { icon: '📦', label: '封存對話', hint: '保留訊息，清除派工員記憶', run: () => archiveChannel(name, true) }),
    c && !FIXED_CH.has(name) && { icon: '🗑', label: '刪除對話', danger: true, run: () => deleteChannel(name) },
  ];
}
function projectMenu(name) {
  const p = proj(name);
  if (!p) return [];
  if (p.archived) return [
    { icon: '💬', label: `開啟 #${name}`, disabled: !chan(name), run: () => loadChannel(name) },
    { icon: '📚', label: '交接筆記', run: () => openSheet('notes', { project: name, keep: true }) },
    { icon: '⚙', label: '專案設定', run: () => editProject(name) },
    '-',
    { icon: '📤', label: '取消封存專案', hint: '對話一起恢復', run: () => archiveProject(name, false) },
  ];
  return [
    chan(name) && { icon: '💬', label: `開啟 #${name}`, run: () => loadChannel(name) },
    chan(name + '-成果') && { icon: '🏁', label: `開啟 #${name}-成果`, run: () => loadChannel(name + '-成果') },
    { icon: '📋', label: '這個專案的任務', run: () => openSheet('tasks', { proj: name, keep: true }) },
    { icon: '📚', label: '交接筆記', run: () => openSheet('notes', { project: name, keep: true }) },
    { icon: '📝', label: '寫交接筆記', run: () => addNote(name) },
    { icon: '✓', label: '專案對話全部標為已讀', run: () => markRead(state.channels.filter((c) => c.project === name).map((c) => c.name)) },
    '-',
    { icon: '⚙', label: '專案設定', run: () => editProject(name) },
    { icon: '＋', label: '新增對話', run: () => editChannel(null, name) },
    { icon: '🗂️', label: p.category ? '移到別的大項目…' : '放進大項目…', hint: p.category || '', run: () => moveToCategory(name) },
    '-',
    { icon: '📦', label: '封存專案', hint: '保留內容，清除派工員記憶', run: () => archiveProject(name, true) },
  ];
}
// 🗂️ 大項目 (category): projects of the same kind, listed together in 📁 專案 under a heading that folds
function categories() { return [...new Set(state.projects.filter((p) => !p.archived && p.category).map((p) => p.category))]; }
function catFolded(c) { try { return JSON.parse(store.get('hub.catFold', '[]')).includes(c); } catch { return false; } }
function setCatFolded(c, on) {
  let l = []; try { l = JSON.parse(store.get('hub.catFold', '[]')); } catch {}
  store.set('hub.catFold', JSON.stringify(on ? [...new Set([...l, c])] : l.filter((x) => x !== c)));
}
function moveToCategory(name) {
  const p = proj(name);
  openForm({
    title: `📁 ${p.title || p.name}：放進大項目`,
    fields: [{ key: 'category', label: '大項目名稱', hint: '選現有的或打一個新名稱；留空 = 不歸類', value: p.category, list: categories(), placeholder: '例如 賞金比賽' }],
    onSubmit: (v) => api('POST', '/api/projects/category', { name, category: v.category }),
  });
}
function categoryMenu(cat) {
  const others = state.projects.filter((p) => !p.archived && p.category !== cat);
  return [
    { icon: '✎', label: '重新命名', run: () => openForm({
      title: `重新命名大項目「${cat}」`,
      fields: [{ key: 'to', label: '新名稱', value: cat }],
      onSubmit: async (v) => {
        if (!v.to.trim()) throw new Error('名稱不能空白；要把專案拿出來，請用「解散大項目」');
        await api('POST', '/api/projects/category', { from: cat, to: v.to });
        if (catFolded(cat)) { setCatFolded(cat, false); setCatFolded(v.to.trim(), true); }
      },
    }) },
    others.length && { icon: '＋', label: '把其他專案放進來…', run: () => openForm({
      title: `放進大項目「${cat}」`,
      fields: [{ key: 'names', label: '要放進來的專案', type: 'checks', options: others.map((p) => ({ value: p.name, label: `${p.title || p.name}${p.category ? `（現在在 ${p.category}）` : ''}` })), value: [] }],
      onSubmit: async (v) => { for (const n of v.names) await api('POST', '/api/projects/category', { name: n, category: cat }); },
    }) },
    '-',
    { icon: '📤', label: '解散大項目', hint: '專案和對話都還在', run: () => { if (confirm(`解散大項目「${cat}」？\n裡面的專案會回到一般的位置，專案和對話都不會刪除。`)) api('POST', '/api/projects/category', { from: cat, to: '' }).catch((err) => alert(err.message)); } },
  ];
}
function messageMenu(m, img) {
  const person = m.author !== 'system';
  const firstLines = m.content.split('\n').slice(0, 3).map((l) => '> ' + l).join('\n');
  return [
    { icon: '↩', label: '回覆', run: () => setReply(m.id) },
    person && m.author !== me && { icon: '@', label: `提及 ${m.author}`, run: () => insertText(`@${m.author} `) },
    m.content && { icon: '❝', label: '引用', run: () => insertText(`${firstLines}\n`) },
    '-',
    m.content && { icon: '⧉', label: '複製文字', run: () => copy(m.content) },
    { icon: '#', label: '複製訊息編號', hint: `#${m.id}`, run: () => copy('#' + m.id) },
    img && { icon: '🖼', label: '開啟圖片', run: () => showImage(img.src) },
    m.reply_to && { icon: '↪', label: `跳到它回覆的 #${m.reply_to}`, run: () => jumpToMessage(m.channel, m.reply_to) },
    person && agentOf(m.author) && { icon: '👤', label: `${m.author} 的成員卡`, run: () => openMember(m.author, { locate: true }) },
    '-',
    { icon: '🗑', label: '刪除訊息', danger: true, run: () => { if (confirm(`刪除訊息 #${m.id}？（無法復原）`)) api('POST', '/api/messages/delete', { id: m.id, by: me }).catch((err) => alert('刪除失敗：' + err.message)); } },
  ];
}
function memberMenu(name) {
  const a = agentOf(name);
  if (!a) return [];
  const target = a.working?.channel || a.continues?.[0]?.channel;
  const w = workerOf(name);
  return [
    { icon: '👤', label: '打開成員卡', run: () => openMember(name) },
    name !== me && { icon: '@', label: `在對話裡 @${name}`, run: () => insertText(`@${name} `) },
    target && { icon: '💬', label: `前往 #${target}`, hint: a.working ? '正在處理' : '等額度', run: () => loadChannel(target) },
    { icon: '📍', label: '在辦公室找出來', run: () => window.office?.locate?.(name) },
    '-',
    { icon: '🖼', label: '頭貼、標籤和小人形象', run: () => editProfile(name) },
    w && { icon: '🤖', label: '派工員設定', run: () => editWorker(w) },
    { icon: '🪑', label: '調整座位', run: () => toggleSeats(true) },
    a.working && a.worker && '-',
    a.working && a.worker && { icon: '⏹', label: '停止目前的工作', danger: true, run: () => stopWork(name) },
    name !== me && '-',
    name !== me && { icon: '🚪', label: a.kind === 'human' ? '從成員列表移除' : '移出工作群', danger: true, run: () => kickMember(name) },
  ];
}
function taskMenu(id) {
  const t = state.tasks.find((x) => x.id === id); if (!t) return [];
  return [
    { icon: '✏️', label: '編輯任務', run: () => editTask(id) },
    '-',
    ...Object.entries(STATUS).map(([k, l]) => ({ icon: '', label: `改成「${l}」`, chk: t.status === k, disabled: t.status === k, run: () => setTaskStatus(id, k) })),
  ];
}
document.addEventListener('contextmenu', (e) => {
  const t = e.target;
  if (t.closest('input, textarea, #ctx, #dlg')) return; // keep the normal menu for typing
  let title = '', items = null, el;
  if ((el = t.closest('.msg[id^="m"]'))) { const m = state.messages.get(Number(el.id.slice(1))); if (m) { title = `${m.author} · #${m.id}`; items = messageMenu(m, t.closest('[data-img]')); } }
  else if ((el = t.closest('[data-task]'))) { title = `任務 #${el.dataset.task}`; items = taskMenu(Number(el.dataset.task)); }
  else if ((el = t.closest('[data-ch]'))) { title = '#' + el.dataset.ch; items = channelMenu(el.dataset.ch); }
  else if ((el = t.closest('[data-cat]'))) { title = '🗂️ ' + el.dataset.cat; items = categoryMenu(el.dataset.cat); }
  else if ((el = t.closest('[data-proj]'))) { const p = proj(el.dataset.proj); title = `📁 ${p?.title || el.dataset.proj}${p?.archived ? '（已封存）' : ''}`; items = projectMenu(el.dataset.proj); }
  else if ((el = t.closest('[data-member]') || t.closest('#office [data-char]'))) { const n = el.dataset.member || el.dataset.char; if (!n.startsWith('npc:')) { title = n; items = memberMenu(n); } }
  else if ((el = t.closest('#office [data-rid]'))) {
    const rid = el.dataset.rid;
    if (rid === 'lobby') { title = '大廳螢幕 · #general'; items = channelMenu('general'); }
    else if (rid === 'sched') { title = '排程板'; items = [{ icon: '⏰', label: '排程', run: () => openSheet('sched', { keep: true }) }, '-', ...(chan(SCHED_CH) ? channelMenu(SCHED_CH) : [])]; }
    else if (rid === 'arc') { title = '書櫃'; items = [{ icon: '📚', label: '交接筆記', run: () => openSheet('notes', { keep: true }) }]; }
    else if (rid === 'dorm') { title = '休息艙'; items = [{ icon: '😴', label: '誰在休息', run: () => window.office?.openRoom(rid) }]; }
    else if (rid === 'boss' || rid.startsWith('desk:')) {
      const n = window.office?.ownerOf(rid);
      if (n) { title = n; items = memberMenu(n); }
      else { title = '空的工位'; items = [{ icon: '🪑', label: '調整座位', run: () => toggleSeats(true) }]; }
    }
  } else if (t.closest('#hc')) {
    title = '搜尋';
    items = [ahItems()[2]];
  } else if (t.closest('#dock')) {
    title = '工具列';
    items = ahItems();
  } else if (t.closest('#office')) {
    title = '辦公室';
    items = [
      { icon: '⌂', label: '看整個辦公室', run: () => window.office?.fit() },
      { icon: '🪑', label: window.office?.editing ? '完成座位調整' : '調整座位', run: () => toggleSeats() },
      { icon: '🌗', label: '切換白天／夜晚', run: toggleTheme },
      ...(window.office?.hasPaint ? [{ icon: '🎨', label: '手繪布景', chk: window.office.painted, hint: '關掉改回程式畫的方塊', run: () => window.office.setPainted(!window.office.painted) }] : []),
    ];
  }
  if (!items?.filter((x) => x && x !== '-').length) return;
  e.preventDefault();
  openCtx(e.clientX, e.clientY, title, items);
});

// ---------- global keys & clicks outside ----------
addEventListener('mousedown', (e) => {
  if (!e.target.closest('#ctx')) {
    unreadShut = ctx.classList.contains('on') && ctx.dataset.for === 'chat' && !!e.target.closest('[data-dock="chat"]');
    closeCtx();
  }
  if (isPickerOpen() && !e.target.closest('#picker, #chsw, #tabplus')) closePicker();
  if (isNotifOpen() && !e.target.closest('#notif, #hbell, #hstats, #ctx')) closeNotif();
}, true);
const typing = (el) => el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); return isPalOpen() ? closePal() : openPal(); }
  if (e.key === '/' && !typing(e.target) && !$('#dlg').open) { e.preventDefault(); return openPal(); }
  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { // Alt+↑↓: the previous / next tab
    const tabs = state.recent.filter(liveCh), i = tabs.indexOf(state.channel);
    if (tabs.length > 1) { e.preventDefault(); loadChannel(tabs[(i + (e.key === 'ArrowDown' ? 1 : -1) + tabs.length) % tabs.length]); }
    return;
  }
  if (e.key !== 'Escape' || $('#dlg').open) return;
  if (ctx.classList.contains('on')) return closeCtx();
  if (isPalOpen()) return closePal();
  if (isNotifOpen()) return closeNotif();
  if (isPickerOpen()) return closePicker();
  if ($('#viewer').classList.contains('on')) return $('#viewer').classList.remove('on');
  if (window.office?.editing) return toggleSeats(false);
  if (sheet) return closeSheet();
  if (cardName) return closeMember();
  if (document.body.classList.contains('show-roster')) return setShowRoster(false);
});

// ---------- data ----------
function renderPeople() { renderHud(); renderRoster(); if (cardName) renderCard(); renderWorking(); renderTabs(); renderDock(); renderPicker(); applyHighlight(); }
function renderAll() { renderPeople(); renderChatBits(); renderMessages(); renderSheet(); }
async function countUnread() { // how many new messages each conversation has since this browser last looked
  const todo = [];
  for (const c of state.channels) {
    if (!c.last_id || shelved(c.project)) continue;
    if (state.lastSeen[c.name] == null) state.lastSeen[c.name] = c.last_id; // never opened here: start as read
    else if (c.last_id > state.lastSeen[c.name]) todo.push(c);
  }
  saveSeen();
  await Promise.all(todo.map(async (c) => {
    try { const l = await api('GET', `/api/messages?channel=${enc(c.name)}&after=${state.lastSeen[c.name]}&limit=100`); state.unread[c.name] = l.filter((m) => m.author !== me).length; } catch {}
  }));
}
async function loadAll() {
  [state.channels, state.agents, state.tasks, state.roles, state.projects, state.settings] = await Promise.all(
    ['/api/channels', '/api/agents', '/api/tasks', '/api/roles', '/api/projects', '/api/settings'].map((p) => api('GET', p)));
  await countUnread();
  loadDispatch().then(() => renderPeople());
  loadMentions();
  state.recent = state.recent.filter(chan);
  const saved = store.get('hub.channel', 'general');
  renderAll();
  await loadChannel(chan(saved) ? saved : 'general', { quiet: true });
}
function onMessage(m) {
  state.messages.set(m.id, m);
  const c = chan(m.channel);
  if (c) Object.assign(c, { last_id: m.id, last_author: m.author, last_text: m.content.slice(0, 160) || (m.images?.length ? '[圖片]' : ''), last_at: m.created_at });
  const here = m.channel === state.channel;
  if (here) renderMessages();
  if (here && chatOpen() && document.visibilityState === 'visible') markSeen(m.channel);
  else if (m.author !== me) state.unread[m.channel] = (state.unread[m.channel] || 0) + 1;
  if (reachesMe(m)) {
    state.mentions.unshift(m);
    if (!watching(m.channel)) toast({ icon: m.kind === 'system' ? '📋' : '📣', title: `<b>${esc(m.author)}</b> 在 #${esc(m.channel)} ${m.kind === 'system' ? '通知你' : '提到你'}`, sub: esc(snippet(m.content, '', 70) || '[圖片]'), run: () => jumpToMessage(m.channel, m.id) });
    if (document.hidden) document.title = '🔔 Agent Hub';
  }
  if (state.feed && m.author !== me) state.feed.unshift(m);
  if (cardName === m.author && cardRecent) { cardRecent.unshift(m); cardRecent.length = Math.min(cardRecent.length, 3); renderCardRecent(); }
  renderUnread();
}
function connect() {
  const es = new EventSource('/api/events');
  const conn = (ok) => { $('#brand .dot').classList.toggle('bad', !ok); $('#brand').title = ok ? '已連線（點一下看整個辦公室）' : '連線中斷，重新連線中…'; };
  es.onopen = () => conn(true);
  es.onerror = () => conn(false);
  const on = (ev, fn) => es.addEventListener(ev, (e) => { const d = JSON.parse(e.data); try { fn(d); } finally { window.office?.onEvent(ev, d); } });
  on('message', onMessage);
  on('message_deleted', ({ id }) => {
    const m = state.messages.get(id); state.messages.delete(id);
    state.mentions = state.mentions.filter((x) => x.id !== id);
    if (state.feed) state.feed = state.feed.filter((x) => x.id !== id);
    if (m?.channel === state.channel) renderMessages();
    renderUnread();
  });
  on('channels', (d) => {
    state.channels = d;
    if (!chan(state.channel)) return loadChannel('general', { quiet: !chatOpen() }); // the conversation we were in was deleted
    renderChatBits(); renderDock(); renderPicker(); if (['projects', 'sched'].includes(sheet?.name)) renderSheet();
  });
  on('agents', (d) => {
    const sig = (list) => list.map((a) => `${a.name}|${a.avatar}|${a.label}|${a.roles}`).join();
    const changed = sig(d) !== sig(state.agents); // avatars/labels/roles also appear in messages
    diffAgents(state.agents, d);
    state.agents = d; renderPeople();
    if (changed) renderMessages();
    if (['workers', 'projects', 'tasks'].includes(sheet?.name)) renderSheet();
  });
  on('roles', (d) => { state.roles = d; renderPeople(); renderMessages(); });
  on('projects', (d) => {
    state.projects = d;
    state.tasks = state.tasks.filter((t) => !t.project || d.some((p) => p.name === t.project)); // deleted with the project
    renderChatBits(); renderSheet();
  });
  on('settings', (d) => { state.settings = d; const b = $('#sheet [data-sauto]'); if (b) b.checked = d.schedule_autodelete === true; });
  on('schedules', (d) => { state.schedules = d; if (sheet?.name === 'sched') renderSheet(); });
  on('dispatch', (d) => { state.dispatch = d; renderRoster(); if (sheet?.name === 'workers') { loadMemory().then(() => sheet?.name === 'workers' && renderSheet()); renderSheet(); } });
  on('base_layout', () => {}); // the office keeps its own copy (forwarded by on())
  on('notes_changed', ({ project }) => { delete state.lastNote[project]; if (sheet?.name === 'notes' && sheet.project === project) { sheet.key = null; renderSheet(); } });
  on('note', (n) => { state.lastNote[n.project] = n; if (sheet?.name === 'notes' && sheet.project === n.project) { sheet.key = null; renderSheet(); } else if (sheet?.name === 'projects') renderSheet(); });
  on('task', (t) => {
    const old = state.tasks.find((x) => x.id === t.id);
    if (me && t.assignee === me && old?.assignee !== me && t.created_by !== me) { const ev = { icon: '📋', title: `任務 #${t.id} 指派給你`, sub: esc(t.title) }; logEvent(ev); toast({ ...ev, run: () => editTask(t.id) }); }
    if (me && t.status === 'review' && old && old.status !== 'review' && t.created_by === me) { const ev = { icon: '📋', title: `任務 #${t.id} 等你審`, sub: esc(t.title) }; logEvent(ev); toast({ ...ev, run: () => openSheet('tasks', { keep: true }) }); }
    if (old) Object.assign(old, t); else state.tasks.unshift(t);
    renderDock(); if (['tasks', 'projects'].includes(sheet?.name)) renderSheet();
  });
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  document.title = 'Agent Hub';
  if (chatOpen()) { markSeen(state.channel); renderUnread(); }
});

// ---------- identity ----------
function heartbeat() { return me && api('POST', '/api/agents/heartbeat', { name: me, kind: 'human' }).catch(() => {}); }
async function ensureName() {
  if (me) return heartbeat();
  await new Promise((resolve) => openForm({
    title: '歡迎！你在工作群的名字？', okText: '進入', required: true, fields: [{ key: 'name', label: '名字', placeholder: '例如 tata' }],
    onSubmit: async (v) => { if (!norm(v.name)) throw new Error('請輸入名字'); me = norm(v.name); store.set('hub.name', me); await heartbeat(); resolve(); },
  }));
}
setInterval(heartbeat, 30_000);
setInterval(() => { renderPeople(); if (['workers', 'tasks'].includes(sheet?.name)) renderSheet(); }, 30_000); // minutes on the labels

(async () => {
  if (store.get('hub.rmini', '0') === '1') { $('#roster').classList.add('mini'); $('#rmini').textContent = '»'; }
  await ensureName(); await loadAll(); connect();
  if (store.get('hub.chat', '1') === '1') setChat(true);
  await window.office?.init();
  renderPeople();
})();
