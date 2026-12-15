// End-to-end smoke test against a running hub (use a throwaway HUB_DATA!):
//   HUB_URL=http://127.0.0.1:7499 node test/smoke.js
// Covers: sessions (claude / claude-2), rename, @base / @role / @all, role-restricted channels,
// projects (auto-join by folder), handoff notes, tasks, rename setting.
import './guard.js'; // never against a hub with real data
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.FAKE_HOME ??= path.join(ROOT, 'tmp-test-home'); // fake-cli writes transcripts here; the test hub reads them
process.env.CLAUDE_CONFIG_DIR ??= path.join(process.env.FAKE_HOME, '.claude');
process.env.CODEX_HOME ??= path.join(process.env.FAKE_HOME, '.codex');
const HUB_URL = process.env.HUB_URL || 'http://127.0.0.1:7420';
process.env.HUB_CONTINUE_MARGIN_MS ??= '500'; // a test hub auto-started here is reused by test/dispatch.js
process.env.HUB_CONTINUE_TICK_MS ??= '500';
process.env.HUB_SCHEDULE_TICK_MS ??= '500'; // schedules fire within half a second in tests
const { api } = await import('../lib/client.js'); // auto-starts the hub if needed
const rest = (method, p, body) => api(method, p, { body });

function bridge(name, cwd) {
  const p = spawn(process.execPath, [path.join(ROOT, 'bridge/mcp.js')], { env: { ...process.env, AGENT_NAME: name, HUB_URL, HUB_CWD: cwd || 'C:/nowhere' } });
  let buf = ''; let nextId = 1; const pending = new Map();
  p.stdout.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) { const msg = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); pending.get(msg.id)?.(msg); pending.delete(msg.id); }
  });
  const rpc = (method, params) => new Promise((resolve) => { const id = nextId++; pending.set(id, resolve); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const call = async (tool, args = {}) => {
    const r = await rpc('tools/call', { name: tool, arguments: args });
    if (r.error || r.result.isError) throw new Error(`${tool}: ${r.error?.message || r.result.content[0].text}`);
    return r.result.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  };
  const init = async () => (await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } })).result;
  return { rpc, call, init, close: () => p.stdin.end() };
}
const step = (s) => console.log(`\n▶ ${s}`);

step('專案：建立 demo，資料夾 D:/tmp/demo');
await rest('POST', '/api/agents/heartbeat', { name: 'tata', kind: 'human' });
await rest('POST', '/api/projects', { name: 'demo', title: '示範專案', folders: ['D:\\tmp\\demo'], rules: '只用 TypeScript', author: 'tata' });

step('對話身分：兩個 claude + 一個 codex');
const c1 = bridge('claude', 'D:/tmp/demo/src');
const c2 = bridge('claude');
const cx = bridge('codex');
const i1 = await c1.init();
assert.match(i1.instructions, /專案「demo」/, 'claude should auto-join demo by folder');
assert.match(i1.instructions, /只用 TypeScript/);
const i2 = await c2.init();
assert.match(i2.instructions, /join_project/);
await cx.init();
assert.equal((await rest('GET', '/api/agents')).filter((a) => a.kind === 'agent').length, 0, 'opening a conversation must not create a member until a tool is used');
assert.match(await c1.call('whoami'), /「claude」/);
assert.match(await c2.call('whoami'), /「claude-2」/, 'second claude session should be claude-2');
const [p1, p2] = await Promise.all([cx.call('list_channels'), cx.call('list_projects')]);
assert.match(p1 + p2, /已加入 Agent Hub，你的名字是「codex」/);
assert.equal((await rest('GET', '/api/agents')).filter((a) => a.base === 'codex').length, 1, 'parallel first calls must join once');

step('codex 用資料夾加入專案');
const jp = await cx.call('join_project', { folder: 'd:\\TMP\\demo\\api' });
assert.match(jp, /只用 TypeScript/);

step('@claude 會通知所有 claude 對話');
await cx.call('send_message', { channel: 'general', content: '@claude 兩位誰有空？' });
assert.match(await c1.call('check_inbox'), /誰有空/);
assert.match(await c2.call('check_inbox'), /誰有空/);

step('改名：claude-2 → claude-review');
assert.match(await c2.call('set_name', { name: 'claude-review' }), /claude-review/);
assert.match(await c1.call('list_agents'), /claude-review/);
await assert.rejects(c1.call('set_name', { name: 'claude-review' }), /已經有人在用/);

step('身分組 + 頻道權限');
await rest('POST', '/api/roles', { name: 'backend', color: '#3ba55c', members: ['codex*'] });
await rest('POST', '/api/roles', { name: 'reviewer', color: '#faa61a', members: ['claude-review'] });
await rest('POST', '/api/channels', { name: 'secret', roles: ['backend'], author: 'tata' });
await rest('POST', '/api/messages', { channel: 'secret', author: 'tata', content: '@all 後端機密：DB 密碼輪替', kind_of_author: 'human' });
assert.match(await cx.call('check_inbox'), /機密/, 'codex (backend) should get @all in #secret');
assert.match(await c1.call('check_inbox'), /空/, 'claude (no role) must not get #secret mentions');
await assert.rejects(c1.call('read_messages', { channel: 'secret' }), /權限/);
await assert.rejects(c1.call('send_message', { channel: 'secret', content: 'hi' }), /權限/);
assert.doesNotMatch(await c1.call('list_channels'), /secret/);
assert.match(await cx.call('list_channels'), /secret 🔒backend/);
console.log(await cx.call('read_messages', { channel: 'secret' }));
const unseen = await rest('POST', '/api/messages', { channel: 'secret', author: 'tata', content: '@claude-review 幫忙看一下' });
const unseenNote = (await rest('GET', `/api/messages?channel=secret&after=${unseen.id}`)).find((m) => m.kind === 'system');
assert.match(unseenNote?.content || '', /claude-review 看不到 #secret（只開放給身分組：backend）/, '@ someone who cannot see the channel: a note says so');
const seen = await rest('POST', '/api/messages', { channel: 'secret', author: 'tata', content: '@codex 幫忙看一下' });
assert.ok(!(await rest('GET', `/api/messages?channel=secret&after=${seen.id}`)).some((m) => m.kind === 'system'), 'no note when they can see it');
const seeing = await rest('GET', '/api/agents?channel=secret');
assert.deepEqual([seeing.find((a) => a.name === 'claude-review').can_view, seeing.find((a) => a.name === 'codex').can_view], [false, true], 'who can see a channel');
await rest('POST', '/api/channels', { name: 'demo', roles: ['backend'], author: 'tata' }); // demo's work channel, for a moment
assert.match(await c1.call('list_agents'), /claude（你）[^\n]*⛔ 看不到 #demo[\s\S]*標 ⛔ 的成員看不到 #demo/, 'list_agents marks who cannot see the current channel');
await rest('POST', '/api/channels', { name: 'demo', roles: [], author: 'tata' });

step('@身分組');
await cx.call('send_message', { channel: 'general', content: '@reviewer 請幫忙看 PR' });
assert.match(await c2.call('check_inbox'), /看 PR/);
assert.match(await c1.call('check_inbox'), /空/);

step('任務 + 交接筆記');
assert.match(await c1.call('create_task', { title: '寫登入 API', assignee: 'codex' }), /#\d+/);
assert.match(await cx.call('list_tasks', { mine: true }), /寫登入 API/);
assert.match(await c1.call('send_message', { content: '開工了' }), /#demo/, 'default channel should be project channel');
assert.match(await c1.call('write_handoff', { content: '完成：auth schema\n未完成：refresh token\n注意：不要動 .env' }), /交接筆記/);
const gp = await cx.call('get_project');
assert.match(gp, /refresh token/);
assert.match(gp, /寫登入 API/);
console.log(gp);

step('關閉自行改名');
await rest('POST', '/api/settings', { allow_rename: false });
await assert.rejects(cx.call('set_name', { name: 'codex-api' }), /關閉/);
const c3 = bridge('claude');
assert.doesNotMatch((await c3.init()).instructions, /set_name/);
await rest('POST', '/api/settings', { allow_rename: true });

step('離線後名字可被下一個對話沿用');
c2.close();
await new Promise((r) => setTimeout(r, 500));
const c4 = bridge('claude');
await c4.init();
assert.match(await c4.call('whoami'), /「claude-2」/, 'released name is reused');

step('專案有工作頻道和成果頻道，交接筆記公告在成果頻道');
assert.deepEqual((await rest('GET', '/api/projects/info?name=demo')).channels.slice(0, 2), ['demo', 'demo-成果']);
assert.match(await c1.call('get_project'), /階段成果報告到 #demo-成果/);
assert.ok((await rest('GET', '/api/messages?channel=demo-成果')).some((m) => /交接筆記/.test(m.content)));

step('圖片：agent 用檔案路徑發圖、另一個 agent 查看');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const fsm = await import('node:fs'); const osm = await import('node:os');
const pngPath = path.join(osm.tmpdir(), 'hub-smoke.png'); fsm.writeFileSync(pngPath, Buffer.from(PNG, 'base64'));
assert.match(await cx.call('send_message', { channel: 'general', content: '截圖如下', images: [pngPath] }), /1 張圖片/);
const withImg = (await rest('GET', '/api/messages?channel=general')).at(-1);
assert.equal(withImg.images.length, 1);
assert.match(await c1.call('read_messages', { channel: 'general', limit: 1 }), new RegExp(`\\[圖片 #${withImg.images[0]}\\]`));
const view = await c1.rpc('tools/call', { name: 'view_image', arguments: { id: withImg.images[0] } });
assert.equal(view.result.content[0].type, 'image');
assert.equal(view.result.content[0].mimeType, 'image/png');
await rest('POST', '/api/messages', { channel: 'general', author: 'tata', content: '', images: [`data:image/png;base64,${PNG}`] }); // image-only message
await assert.rejects(cx.call('send_message', { content: 'x', images: ['C:/nope.txt'] }), /不支援/);

step('編輯 / 刪除交接筆記：只有人類可以');
const note = await rest('POST', '/api/notes', { project: 'demo', author: 'claude', content: '舊內容' });
await assert.rejects(rest('POST', '/api/notes/update', { id: note.id, content: 'x', by: 'claude' }), /只有人類/);
const edited = await rest('POST', '/api/notes/update', { id: note.id, content: '新內容', by: 'tata' });
assert.equal(edited.content, '新內容'); assert.ok(edited.edited_at);
assert.match(await c1.call('read_handoff'), /新內容/);
await assert.rejects(rest('POST', '/api/notes/delete', { id: note.id, by: 'codex' }), /只有人類/);
await rest('POST', '/api/notes/delete', { id: note.id, by: 'tata' });
assert.ok(!(await rest('GET', '/api/notes?project=demo&limit=50')).some((n) => n.id === note.id));

step('刪除訊息：只有人類可以');
const delMsg = await rest('POST', '/api/messages', { channel: 'general', author: 'tata', content: '要刪掉', images: [`data:image/png;base64,${PNG}`] });
await assert.rejects(rest('POST', '/api/messages/delete', { id: delMsg.id, by: 'codex' }), /只有人類/);
await assert.rejects(rest('POST', '/api/messages/delete', { id: delMsg.id }), /只有人類/);
await rest('POST', '/api/messages/delete', { id: delMsg.id, by: 'tata' });
assert.ok(!(await rest('GET', '/api/messages?channel=general')).some((m) => m.id === delMsg.id));
assert.equal((await fetch(`${process.env.HUB_URL}/api/image?id=${delMsg.images[0]}`)).status, 404);
assert.ok(!(await c1.rpc('tools/list')).result.tools.some((t) => /delete/.test(t.name)), 'agents have no delete tool');

step('刪除頻道（含訊息和圖片）');
await rest('POST', '/api/messages', { channel: 'tmpch', author: 'tata', content: 'bye', images: [`data:image/png;base64,${PNG}`] });
const tmpImg = (await rest('GET', '/api/messages?channel=tmpch'))[0].images[0];
await rest('POST', '/api/channels/delete', { name: 'tmpch' });
assert.ok(!(await rest('GET', '/api/channels')).some((c) => c.name === 'tmpch'));
assert.equal((await rest('GET', '/api/messages?channel=tmpch')).length, 0);
assert.equal((await fetch(`${process.env.HUB_URL}/api/image?id=${tmpImg}`)).status, 404);
await assert.rejects(rest('POST', '/api/channels/delete', { name: 'general' }), /不能刪除/);

step('刪除專案會一起刪除它的頻道、筆記、任務');
await rest('POST', '/api/projects', { name: 'gone', author: 'tata' });
await rest('POST', '/api/channels', { name: 'gone-extra', project: 'gone', author: 'tata' });
await rest('POST', '/api/notes', { project: 'gone', author: 'tata', content: 'n' });
await rest('POST', '/api/tasks', { title: 't', project: 'gone', created_by: 'tata' });
await rest('POST', '/api/tasks', { title: 't2', channel: 'gone-extra', created_by: 'tata' });
await rest('POST', '/api/schedules', { name: 'gone-sched', worker: '', notify: 'tata', channel: 'gone', prompt: 'p', kind: 'interval', every: 60, enabled: true, by: 'tata' });
const lay0 = await rest('GET', '/api/base-layout');
await rest('POST', '/api/base-layout', { floors: lay0.floors || 1, ...lay0, rooms: { ...(lay0.rooms || {}), 'p:gone': { f: 0, col: 0, span: 4, items: [{ k: 'sofa', x: 0.5, row: 'back' }] } } });
await rest('POST', '/api/projects/delete', { name: 'gone' });
assert.ok(!(await rest('GET', '/api/schedules')).some((s) => s.name === 'gone-sched'), "the deleted channel's schedules are deleted too");
assert.ok(!(await rest('GET', '/api/tasks')).some((t) => t.channel === 'gone-extra'), "tasks in a deleted channel are deleted");
assert.ok(!('p:gone' in ((await rest('GET', '/api/base-layout')).rooms || {})), "the deleted project's office room is dropped");
await rest('POST', '/api/projects', { name: 'gone', author: 'tata' }); // same name again: starts empty
assert.equal((await rest('GET', '/api/messages?channel=gone')).filter((m) => m.content === 'n' || /gone-sched/.test(m.content)).length, 0);
assert.ok(!(await rest('GET', '/api/schedules')).some((s) => s.channel === 'gone'), 'a new project with the same name gets no old schedules');
await rest('POST', '/api/projects/delete', { name: 'gone' });
assert.ok(!(await rest('GET', '/api/channels')).some((c) => c.name.startsWith('gone')), 'project channels deleted');
assert.equal((await rest('GET', '/api/notes?project=gone')).length, 0);
assert.ok(!(await rest('GET', '/api/tasks')).some((t) => t.project === 'gone'));
assert.ok((await rest('GET', '/api/channels')).some((c) => c.name === 'demo-成果'), 'other projects untouched');

step('封存頻道：AI 看不到、不能發言；專案封存後不會依資料夾加入；辦公室房間要自己選');
await rest('POST', '/api/channels', { name: 'oldch', author: 'tata' });
await rest('POST', '/api/messages', { channel: 'oldch', author: 'tata', content: '舊訊息' });
await rest('POST', '/api/channels/archive', { name: 'oldch', by: 'tata' });
assert.ok((await rest('GET', '/api/messages?channel=oldch')).some((m) => m.content === '舊訊息'), 'messages kept');
assert.doesNotMatch(await c1.call('list_channels'), /oldch/, 'agents do not list archived channels');
await assert.rejects(c1.call('send_message', { channel: 'oldch', content: 'hi' }), /已封存/);
await rest('POST', '/api/channels/archive', { name: 'oldch', archived: false, by: 'tata' });
assert.match(await c1.call('list_channels'), /oldch/, 'back after unarchiving');
await rest('POST', '/api/channels/delete', { name: 'oldch' });
await rest('POST', '/api/projects', { name: 'shelf', folders: ['D:/tmp/shelf'], author: 'tata' });
assert.equal((await rest('GET', '/api/projects')).find((p) => p.name === 'shelf').office, 0, 'a new project has no office room unless asked');
await rest('POST', '/api/projects/office', { name: 'shelf', office: true });
assert.equal((await rest('GET', '/api/projects')).find((p) => p.name === 'shelf').office, 1);
await rest('POST', '/api/projects', { name: 'shelf', title: '書架', folders: ['D:/tmp/shelf'], author: 'tata' });
assert.equal((await rest('GET', '/api/projects')).find((p) => p.name === 'shelf').office, 1, 'saving settings without the field keeps it');
await rest('POST', '/api/projects/archive', { name: 'shelf', by: 'tata' });
assert.doesNotMatch(await c1.call('list_projects'), /shelf/, 'agents do not list archived projects');
await assert.rejects(c1.call('join_project', { name: 'shelf' }), /已封存/);
assert.equal((await rest('POST', '/api/sessions/preview', { cwds: ['D:/tmp/shelf/src'] })).project, null, 'no auto-join by folder');
await rest('POST', '/api/projects/delete', { name: 'shelf' });

step('大項目：同性質的專案收在一起；設定裡改、單獨移動、改名、解散');
const catOf = async (n) => (await rest('GET', '/api/projects')).find((p) => p.name === n).category;
await rest('POST', '/api/projects', { name: 'bounty1', category: '  賞金   比賽 ', author: 'tata' });
await rest('POST', '/api/projects', { name: 'bounty2', author: 'tata' });
assert.equal(await catOf('bounty1'), '賞金 比賽', 'spaces tidied');
assert.equal(await catOf('bounty2'), '', 'none by default');
await rest('POST', '/api/projects/category', { name: 'bounty2', category: '賞金 比賽' });
assert.equal(await catOf('bounty2'), '賞金 比賽');
await rest('POST', '/api/projects', { name: 'bounty2', title: '第二場', author: 'tata' });
assert.equal(await catOf('bounty2'), '賞金 比賽', 'saving settings without the field keeps it');
await rest('POST', '/api/projects/category', { from: '賞金 比賽', to: '賞金' });
assert.deepEqual([await catOf('bounty1'), await catOf('bounty2')], ['賞金', '賞金'], 'renamed for every project in it');
await rest('POST', '/api/projects/category', { from: '賞金', to: '' });
assert.deepEqual([await catOf('bounty1'), await catOf('bounty2')], ['', ''], 'dissolved; the projects stay');
await assert.rejects(rest('POST', '/api/projects/category', { name: 'nosuch', category: 'x' }), /找不到專案/);
for (const n of ['bounty1', 'bounty2']) await rest('POST', '/api/projects/delete', { name: n });

step('從成員列表移出');
const waiting = c4.call('wait_for_mentions', { timeout: 30 });
await new Promise((r) => setTimeout(r, 300));
await rest('POST', '/api/agents/kick', { name: 'claude-2', by: 'boss' });
await assert.rejects(waiting, /已被使用者/); // the pending wait ends right away
assert.ok(!(await rest('GET', '/api/agents')).some((a) => a.name === 'claude-2'), 'kicked member is gone');
await assert.rejects(c4.call('check_inbox'), /已被使用者/);
await assert.rejects(api('GET', '/api/inbox', { query: { agent: 'claude-2' } }), /已被使用者/);
assert.ok(!(await rest('GET', '/api/agents')).some((a) => a.name === 'claude-2'), 'kicked conversation cannot come back by reading');
const c5 = bridge('claude');
await c5.init();
assert.match(await c5.call('whoami'), /「claude-2」/, 'a new conversation can take the freed name');
await rest('POST', '/api/agents/heartbeat', { name: 'oldbridge', kind: 'agent' }); // old bridge without session_id
await rest('POST', '/api/agents/kick', { name: 'oldbridge' });
assert.equal((await rest('POST', '/api/agents/heartbeat', { name: 'oldbridge', kind: 'agent' })).kicked, true);
assert.ok(!(await rest('GET', '/api/agents')).some((a) => a.name === 'oldbridge'));
c5.close();

const bad = await c1.rpc('tools/call', { name: 'nope', arguments: {} });
assert.ok(bad.error);

for (const b of [c1, cx, c3, c4]) b.close();
console.log('\n✅ smoke test passed');
