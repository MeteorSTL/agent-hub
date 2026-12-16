// Dispatcher (派工員) test with a fake CLI — no real Claude/Codex usage.
// Run: HUB_URL=http://127.0.0.1:7499 HUB_DATA=./tmp-test node test/dispatch.js
process.env.HUB_CONTINUE_MARGIN_MS ??= '500'; // the auto-started test hub inherits these: continue quickly
process.env.HUB_CONTINUE_TICK_MS ??= '500';
process.env.HUB_SCHEDULE_TICK_MS ??= '500';
import './guard.js'; // never against a hub with real data
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.FAKE_HOME ??= path.join(ROOT, 'tmp-test-home'); // fake-cli writes transcripts here; the test hub reads them
process.env.CLAUDE_CONFIG_DIR ??= path.join(process.env.FAKE_HOME, '.claude');
process.env.CODEX_HOME ??= path.join(process.env.FAKE_HOME, '.codex');
const { api } = await import('../lib/client.js'); // auto-starts the hub if needed
const rest = (method, p, body) => api(method, p, { body });
const FAKE = path.join(ROOT, 'test', process.platform === 'win32' ? 'fake-cli.cmd' : 'fake-cli.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (s) => console.log(`\n▶ ${s}`);

async function say(content, wait = 4000) {
  const m = await rest('POST', '/api/messages', { channel: 'general', author: 'boss', content, kind_of_author: 'human' });
  await sleep(wait);
  return (await rest('GET', `/api/messages?channel=general&after=${m.id}`)).filter((x) => x.kind !== 'system').map((x) => x.author).sort();
}

await rest('POST', '/api/agents/heartbeat', { name: 'boss', kind: 'human' });
await rest('POST', '/api/roles', { name: 'art', members: ['claude-art', 'codex'] });

step('預設有 claude / codex 兩個派工員');
let d = await rest('GET', '/api/dispatch');
assert.deepEqual(d.workers.map((w) => w.name), ['claude', 'codex']);

step('新增派工員 + 檢查名字');
await assert.rejects(rest('POST', '/api/dispatch/worker', { name: 'art', type: 'claude' }), /身分組/);
await assert.rejects(rest('POST', '/api/dispatch/worker', { name: 'boss', type: 'codex' }), /人類/);
await assert.rejects(rest('POST', '/api/dispatch/worker', { name: 'x1', type: 'llama' }), /類型/);
d = await rest('POST', '/api/dispatch/worker', { name: 'Claude-Art', type: 'claude', command: FAKE, model: 'sonnet', effort: 'high', permission: 'read' });
const art = d.workers.find((w) => w.name === 'claude-art');
assert.ok(art && art.model === 'sonnet' && art.effort === 'high' && art.permission === 'read');
for (const n of ['claude', 'codex']) await rest('POST', '/api/dispatch/worker', { name: n, command: FAKE });
await rest('POST', '/api/dispatch', { enabled: true, max_depth: 2 });
const agents = await rest('GET', '/api/agents');
assert.ok(['claude', 'codex', 'claude-art'].every((n) => agents.find((a) => a.name === n)?.worker && agents.find((a) => a.name === n).online), 'workers are online');

step('@claude 只叫醒名字就是 claude 的派工員');
assert.deepEqual(await say('@claude 你好'), ['claude']);

step('@claude-art 叫醒它自己');
assert.deepEqual(await say('@claude-art 畫一張圖'), ['claude-art']);

step('@身分組 叫醒組裡的派工員');
assert.deepEqual(await say('@art 一起來'), ['claude-art', 'codex']);

step('同一個頻道會延續對話');
const again = await rest('POST', '/api/messages', { channel: 'general', author: 'boss', content: '@codex 再一次' });
await sleep(4000);
assert.match((await rest('GET', `/api/messages?channel=general&after=${again.id}`)).find((m) => m.author === 'codex').content, /resumed/);

step('中途額度用完：保留對話，之後說「繼續」會接著做');
for (const n of ['claude', 'codex']) {
  const lim = await rest('POST', '/api/messages', { channel: 'limits', author: 'boss', content: `@${n} 做一件大事 SIMULATE_LIMIT` });
  await sleep(4000);
  const notice = (await rest('GET', `/api/messages?channel=limits&after=${lim.id}`)).find((m) => m.author === n);
  assert.match(notice.content, /額度用完/, `${n}: limit notice`);
  assert.match(notice.content, /繼續/, `${n}: tells how to continue`);
  const go = await rest('POST', '/api/messages', { channel: 'limits', author: 'boss', content: `@${n} 繼續` });
  await sleep(4000);
  const reply = (await rest('GET', `/api/messages?channel=limits&after=${go.id}`)).find((m) => m.author === n);
  assert.match(reply.content, /resumed/, `${n}: continued the interrupted session`);
}

step('額度重置後自動繼續');
const soon = await rest('POST', '/api/messages', { channel: 'auto', author: 'boss', content: '@claude 做大工程 SIMULATE_LIMIT_SOON' });
await sleep(1500);
assert.match((await rest('GET', `/api/messages?channel=auto&after=${soon.id}`)).find((m) => m.author === 'claude').content, /自動繼續/);
await sleep(5000);
const autoReply = (await rest('GET', `/api/messages?channel=auto&after=${soon.id}`)).find((m) => m.author === 'claude' && m.kind !== 'system');
assert.ok(autoReply, 'auto-continue ran');
assert.match(autoReply.content, /自動繼續[\s\S]*resumed/);

step('排程可以取消；手動 @ 會取代排程');
const far = await rest('POST', '/api/messages', { channel: 'auto2', author: 'boss', content: '@codex 做大工程 SIMULATE_LIMIT' });
await sleep(3000);
const pending = () => rest('GET', '/api/agents').then((l) => l.find((a) => a.name === 'codex').continues);
assert.equal((await pending()).length, 1, 'scheduled');
assert.ok((await pending())[0].at > Date.now() + 60_000, 'scheduled for the reset time');
await rest('POST', '/api/dispatch/cancel', { name: 'codex', channel: 'auto2' });
assert.equal((await pending()).length, 0, 'cancelled');
await rest('POST', '/api/messages', { channel: 'auto2', author: 'boss', content: '@codex 再來 SIMULATE_LIMIT' });
await sleep(3000);
assert.equal((await pending()).length, 1);
await rest('POST', '/api/messages', { channel: 'auto2', author: 'boss', content: '@codex 繼續' });
await sleep(500);
assert.equal((await pending()).length, 0, 'manual @ replaces the schedule');
await sleep(3000);

step('Codex 先回一段進度、之後才額度用完：算額度用完，讀得懂「Nov 27th, 2099 2:38 AM」，排好自動繼續');
const mid = await rest('POST', '/api/messages', { channel: 'auto4', author: 'boss', content: '@codex 做大工程 SIMULATE_LIMIT_MIDWAY' });
await sleep(3000);
const midMsgs = await rest('GET', `/api/messages?channel=auto4&after=${mid.id}`);
assert.ok(!midMsgs.some((m) => /MIDWAY_PROGRESS/.test(m.content)), 'the progress message is not posted as the answer');
assert.match(midMsgs.find((m) => m.author === 'codex').content, /額度用完/);
const midCont = (await pending()).find((c) => c.channel === 'auto4');
assert.ok(midCont, 'auto-continue scheduled');
const want = new Date(2099, 10, 27, 2, 38).getTime();
assert.ok(midCont.at >= want && midCont.at <= want + 10 * 60_000, `continues right after the reset (${new Date(midCont.at).toString()})`);
await rest('POST', '/api/dispatch/cancel', { name: 'codex', channel: 'auto4' });
const hiccup = await rest('POST', '/api/messages', { channel: 'auto4', author: 'boss', content: '@codex 小事 SIMULATE_RETRY_OK' });
await sleep(3000);
assert.match((await rest('GET', `/api/messages?channel=auto4&after=${hiccup.id}`)).find((m) => m.author === 'codex').content, /fake reply/, 'a retried connection in a finished turn is fine');
const { parseReset } = await import('../lib/dispatcher.js');
assert.equal(parseReset('try again at Nov 27th, 2026 2:38 AM.'), new Date(2026, 10, 27, 2, 38).getTime());
assert.equal(parseReset('resets Dec 3 at 2pm', new Date(2026, 10, 26).getTime()), new Date(2026, 11, 3, 14, 0).getTime());
assert.equal(parseReset('try again at 3:00 PM', new Date(2026, 10, 26, 10).getTime()), new Date(2026, 10, 26, 15, 0).getTime());
// Claude's 5-hour limit names its time zone: read in that zone, whatever zone the hub runs in
assert.equal(parseReset("You've hit your 5-hour limit · resets 6:30pm (UTC)", Date.UTC(2026, 11, 1, 9)), Date.UTC(2026, 11, 1, 18, 30));
assert.equal(parseReset("You've hit your 5-hour limit · resets 6:30pm (Asia/Taipei)", Date.UTC(2026, 11, 1, 9)), Date.UTC(2026, 11, 1, 10, 30));
assert.equal(parseReset('resets 1am (Asia/Taipei)', Date.UTC(2026, 11, 1, 9)), Date.UTC(2026, 11, 1, 17), 'the next 1am there');
assert.equal(parseReset('resets Dec 3 at 2pm (UTC)', Date.UTC(2026, 10, 26)), Date.UTC(2026, 11, 3, 14));

step('Claude 的「hit your 5-hour limit」也算額度用完，並排好自動繼續');
const h5 = await rest('POST', '/api/messages', { channel: 'auto5', author: 'boss', content: '@claude 做大工程 SIMULATE_LIMIT_5H' });
await sleep(3000);
assert.match((await rest('GET', `/api/messages?channel=auto5&after=${h5.id}`)).find((m) => m.author === 'claude').content, /額度用完[\s\S]*自動繼續/);
const claudeCont = (await rest('GET', '/api/agents').then((l) => l.find((a) => a.name === 'claude').continues)).find((c) => c.channel === 'auto5');
assert.ok(claudeCont && claudeCont.at > Date.now() + 60_000, 'scheduled for the reset time');
await rest('POST', '/api/dispatch/cancel', { name: 'claude', channel: 'auto5' });

step('關閉自動繼續就不排程');
await rest('POST', '/api/dispatch', { auto_continue: false });
await rest('POST', '/api/messages', { channel: 'auto3', author: 'boss', content: '@codex 做大工程 SIMULATE_LIMIT' });
await sleep(3000);
assert.equal((await pending()).length, 0);
await rest('POST', '/api/dispatch', { auto_continue: true });

step('設定錯誤（模型名稱錯）不會叫你說「繼續」，而是告訴你去改設定');
const bad = await rest('POST', '/api/messages', { channel: 'badmodel', author: 'boss', content: '@claude SIMULATE_BAD_MODEL' });
await sleep(3000);
const badMsg = (await rest('GET', `/api/messages?channel=badmodel&after=${bad.id}`)).find((m) => m.author === 'claude').content;
assert.match(badMsg, /模型改成正確名稱/);
assert.doesNotMatch(badMsg, /說「繼續」/);

step('Claude 登入過期：告訴你重新登入或改用長期權杖；放了 data/claude-token.txt 就交給派工員，不用重啟');
const claudeSays = async (channel, content) => {
  const q = await rest('POST', '/api/messages', { channel, author: 'boss', content: `@claude ${content}` });
  await sleep(3000);
  return (await rest('GET', `/api/messages?channel=${channel}&after=${q.id}`)).find((m) => m.author === 'claude')?.content;
};
const expired = await claudeSays('authch', 'SIMULATE_AUTH_EXPIRED');
assert.match(expired, /登入過期[\s\S]*auth login[\s\S]*setup-token[\s\S]*claude-token\.txt/, 'says both ways to fix it');
assert.doesNotMatch(expired, /說「繼續」|自動繼續/, 'nothing ran: nothing to continue');
if (process.env.HUB_DATA) { // only with a throwaway data folder: never write into the real one
  const fs = await import('node:fs');
  const tokenFile = path.resolve(process.env.HUB_DATA, 'claude-token.txt');
  if (!process.env.HUB_CLAUDE_OAUTH_TOKEN) assert.equal(await claudeSays('authch2', 'SHOW_TOKEN'), 'TOKEN:-', 'no token: the CLI uses its own login');
  fs.writeFileSync(tokenFile, 'fake-token-123\r\n# anything after the first line is ignored\n');
  assert.equal(await claudeSays('authch3', 'SHOW_TOKEN'), 'TOKEN:fake-token-123', 'handed to the worker, first line only, no restart');
  assert.match(await claudeSays('authch4', 'SIMULATE_AUTH_EXPIRED'), /長期權杖無效或過期[\s\S]*setup-token/, 'a bad token says so');
  fs.rmSync(tokenFile);
}

step('接力次數：你 @ 一次從 0 開始，AI 每回覆一次 +1，到上限就停');
await rest('POST', '/api/dispatch', { max_depth: 3 });
const ping = await rest('POST', '/api/messages', { channel: 'relay', author: 'boss', content: '@claude 開始 PING-PONG' });
await sleep(9000);
const chain = await rest('GET', `/api/messages?channel=relay&after=${ping.id}`);
assert.deepEqual(chain.filter((m) => m.kind !== 'system').map((m) => `${m.author}:${m.depth}`), ['claude:1', 'codex:2', 'claude:3']);
assert.ok(chain.some((m) => m.kind === 'system' && /接力 3 次/.test(m.content)), 'stopped at the limit');
const again2 = await rest('POST', '/api/messages', { channel: 'relay', author: 'boss', content: '@codex 再來一輪 PING-PONG' });
await sleep(9000);
assert.equal((await rest('GET', `/api/messages?channel=relay&after=${again2.id}`)).filter((m) => m.kind !== 'system').length, 3, 'your @ starts a new count');
await rest('POST', '/api/dispatch', { max_depth: 2 });
await assert.rejects(rest('POST', '/api/dispatch', { max_depth: 'x' }).then((r) => { if (r.max_depth !== 0) throw new Error('bad'); return Promise.reject(new Error('ok')); }), /ok/);
await rest('POST', '/api/dispatch', { max_depth: 2 });

step('沒話要說（[不回覆] 或空白）：只貼不叫醒人的系統訊息，不會互相叫醒');
for (const tag of ['SIMULATE_SILENT', 'SIMULATE_SILENT_EMPTY']) {
  const q = await rest('POST', '/api/messages', { channel: 'silent', author: 'boss', content: `@claude @codex 只是告知 ${tag}` });
  await sleep(4000);
  const after = await rest('GET', `/api/messages?channel=silent&after=${q.id}`);
  assert.equal(after.filter((m) => m.kind !== 'system').length, 0, `${tag}: no chat reply`);
  const notes = after.filter((m) => m.kind === 'system' && m.author !== 'system');
  assert.deepEqual(notes.map((m) => m.author).sort(), ['claude', 'codex'], `${tag}: one silent note each — got ${JSON.stringify(after.map((m) => [m.author, m.content]))}`);
  assert.ok(notes.every((m) => m.mentions.length === 0 && !m.reply_to && /沒有要回覆/.test(m.content)), `${tag}: notes wake nobody`);
}
assert.match(await (await import('node:fs')).promises.readFile(path.join(ROOT, 'lib', 'dispatcher.js'), 'utf8'), /\[不回覆\]/);

step('成果頻道只用來報告：派工員的指示裡有這條；在成果頻道被叫時另外提醒它前情在工作頻道；指派任務後要 @ 對方');
await rest('POST', '/api/projects', { name: 'rptproj', author: 'boss' });
const ruleOf = async (channel) => {
  const q = await rest('POST', '/api/messages', { channel, author: 'boss', content: '@codex SHOW_REPORT_RULE' });
  await sleep(3000);
  return (await rest('GET', `/api/messages?channel=${encodeURIComponent(channel)}&after=${q.id}`)).find((m) => m.author === 'codex' && m.kind !== 'system')?.content;
};
assert.equal(await ruleOf('rptproj'), 'RULES:report:-:task');
assert.equal(await ruleOf('rptproj-成果'), 'RULES:report:here:task');
assert.equal(await ruleOf('general'), 'RULES:-:-:task', 'no project: no report rule');
// the task notice itself wakes no one (the rule above is how the assignee hears of it)
const taskNotice = await rest('POST', '/api/tasks', { title: 'wake test', assignee: 'codex', project: 'rptproj', created_by: 'boss' });
await sleep(2500);
assert.ok(!(await rest('GET', `/api/messages?channel=rptproj&after=0`)).some((m) => m.author === 'codex' && m.kind !== 'system' && m.created_at >= taskNotice.created_at), 'assigning a task does not wake the assignee');

step('專案設定「讓派工員自己掛提醒」：預設關；打開後指示裡有這條，叫它回工作頻道');
const selfOf = async (channel) => {
  const q = await rest('POST', '/api/messages', { channel, author: 'boss', content: '@codex SHOW_SELF_SCHEDULE' });
  await sleep(3000);
  return (await rest('GET', `/api/messages?channel=${encodeURIComponent(channel)}&after=${q.id}`)).find((m) => m.author === 'codex' && m.kind !== 'system')?.content;
};
assert.equal((await rest('GET', '/api/projects')).find((p) => p.name === 'rptproj').self_schedule, 0, 'off by default');
assert.equal(await selfOf('rptproj'), 'SELF:-');
await rest('POST', '/api/projects', { name: 'rptproj', self_schedule: true, author: 'boss' });
assert.equal(await selfOf('rptproj'), 'SELF:rptproj', 'allowed, back in this channel');
assert.equal(await selfOf('rptproj-成果'), 'SELF:rptproj', 'from the report channel: back in the work channel');
await rest('POST', '/api/projects', { name: 'rptproj', title: '改名', author: 'boss' });
assert.equal((await rest('GET', '/api/projects')).find((p) => p.name === 'rptproj').self_schedule, 1, 'saving without the field keeps it');
await rest('POST', '/api/projects', { name: 'rptproj', self_schedule: false, author: 'boss' });
assert.equal(await selfOf('rptproj'), 'SELF:-', 'turned off again');

step('角色設定：每次叫派工員都帶上它的角色設定；清空就不帶');
const personaOf = async () => {
  const q = await rest('POST', '/api/messages', { channel: 'persona', author: 'boss', content: '@codex SHOW_PERSONA' });
  await sleep(3000);
  return (await rest('GET', `/api/messages?channel=persona&after=${q.id}`)).find((m) => m.author === 'codex' && m.kind !== 'system')?.content;
};
assert.equal((await rest('POST', '/api/dispatch/worker', { name: 'codex', persona: '你是聊天助理 PERSONA_MARK_42' })).workers.find((w) => w.name === 'codex').persona, '你是聊天助理 PERSONA_MARK_42');
assert.equal(await personaOf(), 'PERSONA:yes', 'fresh session gets the persona');
assert.equal(await personaOf(), 'PERSONA:yes', 'resumed session gets it too');
await rest('POST', '/api/dispatch/worker', { name: 'codex', persona: '' });
assert.equal(await personaOf(), 'PERSONA:no', 'cleared persona is not sent');

step('Gemini（agy）派工員：回覆、延續同一個對話、Hub 工具開放、派工員身分交給 Hub 工具、額度用完');
d = await rest('POST', '/api/dispatch/worker', { name: 'gem', type: 'gemini', command: FAKE });
assert.equal(d.workers.find((w) => w.name === 'gem').type, 'gemini');
assert.ok(d.models.gemini.length, 'gemini models listed');
const gemSay = async (content, ch = 'gemch') => {
  const q = await rest('POST', '/api/messages', { channel: ch, author: 'boss', content });
  await sleep(3000);
  return (await rest('GET', `/api/messages?channel=${ch}&after=${q.id}`)).find((m) => m.author === 'gem')?.content;
};
await rest('POST', '/api/channels', { name: 'gemch', author: 'boss' });
assert.match(await gemSay('@gem 你好'), /^fake reply from gem$/);
assert.match(await gemSay('@gem 再一次'), /resumed fake-gem-gemch/, 'the same conversation continues');
assert.equal(await gemSay('@gem SHOW_AGY'), 'AGY:accept-edits:hubtools:gem:1', 'edit permission, hub tools allowed, the bridge learns who it is');
const gl = await gemSay('@gem 大事 SIMULATE_LIMIT');
assert.match(gl, /額度用完/, 'quota errors count as a usage limit');
await rest('POST', '/api/dispatch/cancel', { name: 'gem', channel: 'gemch' });
// a limit before any conversation exists still schedules a continue, which starts over on the same message
await rest('POST', '/api/channels', { name: 'gemfresh', author: 'boss' });
const gf = await rest('POST', '/api/messages', { channel: 'gemfresh', author: 'boss', content: '@gem 大事 SIMULATE_LIMIT_ONCE SIMULATE_NO_SESSION SIMULATE_LIMIT_SOON' });
await sleep(5000);
const gfMsgs = await rest('GET', `/api/messages?channel=gemfresh&after=${gf.id}`);
assert.match(gfMsgs.find((m) => m.author === 'gem').content, /額度用完[\s\S]*自動繼續/, 'no conversation yet: still scheduled');
const gfReply = gfMsgs.find((m) => m.author === 'gem' && m.kind !== 'system');
assert.ok(gfReply, 'the continue ran');
assert.match(gfReply.content, /自動繼續[\s\S]*fake reply from gem$/, 'started over');
assert.equal(gfReply.reply_to, gf.id, 'answers the message it was stopped on');
// memory: agy reports tokens per run; the worker's ctx_limit is the size of its memory
await rest('POST', '/api/dispatch', { compact_pct: 70, clear_after: 2 });
await rest('POST', '/api/projects', { name: 'gemproj', author: 'boss' });
assert.equal((await rest('POST', '/api/dispatch/worker', { name: 'gem', ctx_limit: '1,000' })).workers.find((w) => w.name === 'gem').ctx_limit, 1000);
const gemMem = async () => (await rest('GET', '/api/dispatch/memory')).find((m) => m.worker === 'gem' && m.channel === 'gemproj');
assert.equal(await gemSay('@gem SHOW_COMPACT', 'gemproj'), 'COMPACT_AT:70%', 'agy is told where to compact');
await gemSay('@gem USE30 COMPACT', 'gemproj');
assert.deepEqual([(await gemMem()).used, (await gemMem()).window, (await gemMem()).pct, (await gemMem()).compactions], [300, 1000, 30, 1], 'usage against the limit (the compaction call itself not counted); one compaction');
const g2 = await rest('POST', '/api/messages', { channel: 'gemproj', author: 'boss', content: '@gem USE40 COMPACT' });
await sleep(6000);
const g2msgs = await rest('GET', `/api/messages?channel=gemproj&after=${g2.id}`);
assert.ok(g2msgs.some((m) => m.kind === 'system' && /gem[\s\S]*壓縮 2 次[\s\S]*壓縮 2 次後整理/.test(m.content)), 'second compaction: auto tidy-up announced');
assert.ok(g2msgs.some((m) => m.author === 'gem' && /🧹 已清除/.test(m.content)), 'handoff run happened');
assert.equal(await gemMem(), undefined, 'memory cleared');
await rest('POST', '/api/dispatch', { compact_pct: 0, clear_after: 0 });

step('對話太大（Gemini 一次能送的圖片超過上限）：自動從頭開始並說明；整理後清除也不會卡住');
await rest('POST', '/api/channels', { name: 'toobigch', author: 'boss' });
assert.equal(await gemSay('@gem SHOW_RESTART', 'toobigch'), 'RESTART:no', 'first run: a new conversation');
const tb = await rest('POST', '/api/messages', { channel: 'toobigch', author: 'boss', content: '@gem 再一次 SHOW_RESTART' });
await sleep(4000);
const tbMsgs = await rest('GET', `/api/messages?channel=toobigch&after=${tb.id}`);
assert.ok(tbMsgs.some((m) => m.author === 'system' && /🧹 gem[\s\S]*累積了太多圖片[\s\S]*從頭開始/.test(m.content)), 'the channel is told why it starts over');
assert.ok(!tbMsgs.some((m) => /執行失敗/.test(m.content)), 'no failure: it recovered by itself');
const tbReply = tbMsgs.find((m) => m.author === 'gem' && m.kind !== 'system');
assert.equal(tbReply?.content, 'RESTART:yes', 'answered in a new conversation, told that part of it may be done already');
assert.equal(tbReply.reply_to, tb.id);
// tidy-up (write a note, then clear) of a conversation that can't be opened: cleared without a note, not stuck
await rest('POST', '/api/projects', { name: 'toobigproj', author: 'boss' });
await gemSay('@gem 你好', 'toobigproj');
const tbClr = await rest('GET', '/api/messages?channel=toobigproj&limit=1');
await rest('POST', '/api/dispatch/memory/clear', { name: 'gem', channel: 'toobigproj', handoff: true });
await sleep(4000);
assert.ok((await rest('GET', `/api/messages?channel=toobigproj&after=${tbClr.at(-1).id}`)).some((m) => m.author === 'gem' && /太大[\s\S]*已直接清除記憶/.test(m.content)), 'cleared, and said so');
assert.ok(!(await rest('GET', '/api/dispatch/memory')).some((m) => m.worker === 'gem' && m.channel === 'toobigproj'), 'memory is gone');
await rest('POST', '/api/dispatch/worker/delete', { name: 'gem' });

step('可以讀的網站：只開放列出的網域給 WebFetch，並告訴派工員');
const allowedOf = async () => {
  const q = await rest('POST', '/api/messages', { channel: 'persona', author: 'boss', content: '@claude SHOW_ALLOWED' });
  await sleep(3000);
  return (await rest('GET', `/api/messages?channel=persona&after=${q.id}`)).find((m) => m.author === 'claude' && m.kind !== 'system')?.content;
};
assert.equal(await allowedOf(), 'ALLOWED:-:-', 'nothing allowed by default');
const ws = (await rest('POST', '/api/dispatch/worker', { name: 'claude', web_sites: 'https://www.Make.fun/bounty/x, github.com，make.fun' })).workers.find((w) => w.name === 'claude').web_sites;
assert.deepEqual(ws, ['make.fun', 'github.com'], 'urls become domains, duplicates dropped');
assert.equal(await allowedOf(), 'ALLOWED:WebFetch(domain:make.fun),WebFetch(domain:github.com):told');
await assert.rejects(rest('POST', '/api/dispatch/worker', { name: 'claude', web_sites: 'not a site' }), /網域/);
assert.deepEqual((await rest('POST', '/api/dispatch/worker', { name: 'codex', web_sites: 'make.fun' })).workers.find((w) => w.name === 'codex').web_sites, [], 'Codex workers have no such setting');
await rest('POST', '/api/dispatch/worker', { name: 'claude', web_sites: '' });
assert.equal(await allowedOf(), 'ALLOWED:-:-', 'cleared');

step('排程：立即執行、到時間自動執行（一次性跑完就停用）、只提醒不叫派工員、每天的下次時間、檢查輸入');
await rest('POST', '/api/channels', { name: 'sched', author: 'boss' });
const replyTo = async (id, ms = 3000) => { await sleep(ms); return (await rest('GET', `/api/messages?channel=sched&after=${id}`)).find((m) => m.author === 'codex' && m.reply_to === id); };
const s1 = await rest('POST', '/api/schedules', { name: '測試追蹤', worker: 'codex', channel: 'sched', prompt: '搜尋測試主題', kind: 'interval', every: 60, by: 'boss' });
assert.ok(s1.next_run > Date.now() + 59 * 60_000, 'interval: first run one step later');
const r1 = await rest('POST', '/api/schedules/run', { id: s1.id });
assert.match(r1.message.content, /^@codex ⏰ 排程「測試追蹤」/); assert.equal(r1.message.kind, 'schedule');
assert.ok(await replyTo(r1.message.id), 'run now: the worker answers');
const once = await rest('POST', '/api/schedules', { name: '一次', worker: 'codex', channel: 'sched', prompt: '做一次', kind: 'once', at: Date.now() - 1000, by: 'boss' });
await sleep(1500);
const onceAfter = (await rest('GET', '/api/schedules')).find((s) => s.id === once.id);
assert.ok(onceAfter.last_msg && !onceAfter.enabled && !onceAfter.next_run, 'once: fired by the timer, then switched off');
assert.ok(await replyTo(onceAfter.last_msg), 'once: the worker answers');
const rem = await rest('POST', '/api/schedules', { name: '喝水', channel: 'sched', notify: 'boss', prompt: '起來喝水', kind: 'once', at: Date.now() - 1000, by: 'boss' });
await sleep(1500);
const remLast = (await rest('GET', '/api/schedules')).find((s) => s.id === rem.id).last_msg;
const remMsg = (await rest('GET', '/api/messages?channel=sched')).find((m) => m.id === remLast);
assert.match(remMsg.content, /^@boss ⏰ 提醒「喝水」/); assert.deepEqual(remMsg.mentions, ['boss']);
assert.equal(await replyTo(remMsg.id, 1500), undefined, 'a reminder wakes no worker');
const at2 = new Date(Date.now() + 2 * 60_000); const hm = `${String(at2.getHours()).padStart(2, '0')}:${String(at2.getMinutes()).padStart(2, '0')}`;
const daily = await rest('POST', '/api/schedules', { name: '每天', worker: 'codex', channel: 'sched', prompt: 'x', kind: 'daily', time: hm, by: 'boss' });
assert.ok(daily.next_run > Date.now() && daily.next_run - Date.now() <= 2 * 60_000, `daily: next run is today at ${hm}`);
const notToday = await rest('POST', '/api/schedules', { name: '不是今天', worker: 'codex', channel: 'sched', prompt: 'x', kind: 'daily', time: hm, days: [(at2.getDay() + 1) % 7], by: 'boss' });
assert.ok(notToday.next_run - Date.now() > 23 * 3600_000, 'daily on another weekday: not today');
await assert.rejects(rest('POST', '/api/schedules', { name: 'x', worker: 'codex', channel: 'sched', prompt: 'x', kind: 'daily', time: '25:00' }), /時間/);
await assert.rejects(rest('POST', '/api/schedules', { name: 'x', channel: 'nope', prompt: 'x', kind: 'interval', every: 60 }), /找不到頻道/);
await assert.rejects(rest('POST', '/api/schedules', { name: 'x', channel: 'sched', prompt: 'x', kind: 'interval', every: 1 }), /間隔/);
// #排程: always there, can't be deleted, and logs runs and results of schedules that ran in other channels
assert.ok((await rest('GET', '/api/channels')).some((c) => c.name === '排程'), '#排程 exists');
await assert.rejects(rest('POST', '/api/channels/delete', { name: '排程' }), /預設頻道/);
const log = (await rest('GET', `/api/messages?channel=${encodeURIComponent('排程')}`)).map((m) => m.content);
assert.ok(log.some((c) => c.startsWith('⏰ 「測試追蹤」已發給 @codex（在 #sched')), 'a run in another channel is logged');
assert.ok(log.some((c) => /^📬 codex 回報了「測試追蹤」（在 #sched，訊息 #\d+）/.test(c)), 'its result is copied in');
assert.ok(log.some((c) => c.startsWith('⏰ 已提醒「喝水」')), 'reminders are logged too');
const inHome = await rest('POST', '/api/schedules', { name: '在排程頻道', worker: 'codex', channel: '排程', prompt: '做事', kind: 'interval', every: 60, by: 'boss' });
const before = (await rest('GET', `/api/messages?channel=${encodeURIComponent('排程')}`)).length;
const homeRun = await rest('POST', '/api/schedules/run', { id: inHome.id });
await sleep(3000);
const homeMsgs = (await rest('GET', `/api/messages?channel=${encodeURIComponent('排程')}`)).slice(before);
assert.ok(homeMsgs.some((m) => m.author === 'codex' && m.reply_to === homeRun.message.id), 'runs in #排程 itself: the answer is right there');
assert.ok(!homeMsgs.some((m) => /已發給|📬/.test(m.content)), 'and no extra log lines');
const ids = (await rest('GET', '/api/schedules')).map((s) => s.id);
assert.equal((await rest('POST', '/api/schedules/delete', { id: ids[0] })).deleted, 1, 'delete one');
assert.deepEqual(await rest('POST', '/api/schedules/delete', { ids: [...ids, 99999] }), { ok: true, deleted: ids.length - 1 }, 'delete several at once; ones already gone are skipped');
assert.equal((await rest('GET', '/api/schedules')).length, 0);
assert.equal((await rest('POST', '/api/schedules/delete', {})).deleted, 0, 'nothing picked: nothing deleted');

step('一次性排程執行後自動刪除：預設不刪；打開後只刪到時間執行完的，提前執行、週期性、沒發出去的都留著');
{
  const reminder = (name, extra) => rest('POST', '/api/schedules', { name, channel: 'sched', notify: 'boss', prompt: 'x', by: 'boss', ...extra });
  const left = async () => (await rest('GET', '/api/schedules')).map((s) => s.name);
  const past = () => ({ kind: 'once', at: Date.now() - 1000 }), later = { kind: 'once', at: Date.now() + 3600_000 };
  assert.notEqual((await rest('GET', '/api/settings')).schedule_autodelete, true, 'off by default');
  await reminder('留著', past()); await sleep(1500);
  assert.deepEqual(await left(), ['留著'], 'off: it stays in the list');
  assert.equal((await rest('POST', '/api/settings', { schedule_autodelete: true })).schedule_autodelete, true);
  await reminder('用完就刪', past());
  const early = await reminder('提前執行', later);
  await rest('POST', '/api/schedules/run', { id: early.id });
  await rest('POST', '/api/schedules/run', { id: (await reminder('週期', { kind: 'interval', every: 60 })).id });
  await rest('POST', '/api/channels', { name: 'schedgone', author: 'boss' });
  const stuck = await reminder('沒發出去', { ...later, channel: 'schedgone' });
  await rest('POST', '/api/channels/archive', { name: 'schedgone', archived: true });
  await sleep(1500);
  assert.deepEqual(await left(), ['留著', '提前執行', '週期', '沒發出去'], 'on: only the one that just ran on time is gone, not the ones that ran before');
  assert.ok((await rest('GET', '/api/messages?channel=sched')).some((m) => m.content.startsWith('@boss ⏰ 提醒「用完就刪」')), 'what it posted is still there');
  assert.equal((await rest('GET', '/api/schedules')).find((s) => s.id === stuck.id).enabled, false, 'its channel is archived: switched off, kept');
  await rest('POST', '/api/settings', { schedule_autodelete: false });
  await rest('POST', '/api/schedules/delete', { ids: (await rest('GET', '/api/schedules')).map((s) => s.id) });
  assert.deepEqual(await left(), []);
}

step('網頁監看：Hub 自己讀網頁，第一次記下、沒變不吵、有變才發（附變化）、只看關鍵字、讀不到會說');
const http = await import('node:http');
let page = '<html><head><title>商品</title><script>var t = Date.now()</script></head><body><h1>咖啡豆</h1><p>價格：300 元</p><p>庫存：有</p><p>瀏覽數 1</p></body></html>';
let pageStatus = 200;
const web = http.createServer((req, res) => { res.writeHead(pageStatus, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page); });
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const pageUrl = `http://127.0.0.1:${web.address().port}/item`;
const schedLog = async (after) => (await rest('GET', `/api/messages?channel=${encodeURIComponent('排程')}&after=${after}`)).map((m) => m.content);
const sinceId = async () => (await rest('GET', '/api/messages?channel=sched')).at(-1)?.id || 0;
await assert.rejects(rest('POST', '/api/schedules', { name: 'x', channel: 'sched', notify: 'boss', kind: 'interval', every: 60, watch_url: 'ftp://x' }), /http/);
await assert.rejects(rest('POST', '/api/schedules', { name: 'x', channel: 'sched', notify: 'boss', kind: 'once', at: Date.now() + 60_000, watch_url: pageUrl }), /網頁監看/);
const w = await rest('POST', '/api/schedules', { name: '咖啡豆', channel: 'sched', notify: 'boss', kind: 'interval', every: 60, watch_url: pageUrl, by: 'boss' });
assert.ok(w.prompt, 'a web watch needs no prompt');
assert.equal(w.watch_text, undefined, 'the page text is not sent around');
let mark = await sinceId(); let logMark = (await rest('GET', `/api/messages?channel=${encodeURIComponent('排程')}`)).at(-1).id;
let wr = await rest('POST', '/api/schedules/run', { id: w.id });
assert.equal(wr.message, null); assert.match(wr.watch, /已記下目前內容（\d 行）/);
assert.ok((await schedLog(logMark)).some((c) => c.startsWith('👀 「咖啡豆」開始監看')), 'first look is noted in #排程');
wr = await rest('POST', '/api/schedules/run', { id: w.id });
assert.equal(wr.message, null); assert.equal(wr.watch, '沒有變化');
assert.equal((await rest('GET', `/api/messages?channel=sched&after=${mark}`)).length, 0, 'nothing posted while the page is the same');
page = page.replace('300 元', '280 元').replace('Date.now()', 'Date.now() + 1');
wr = await rest('POST', '/api/schedules/run', { id: w.id });
assert.match(wr.watch, /有變化（＋1 －1 行）/);
assert.match(wr.message.content, /^@boss ⏰ 提醒「咖啡豆」：網頁有變化\n網址：http/);
assert.match(wr.message.content, /＋ 價格：280 元/); assert.match(wr.message.content, /－ 價格：300 元/);
assert.doesNotMatch(wr.message.content, /Date\.now/, 'scripts are not page text');
assert.equal((await rest('GET', '/api/schedules')).find((s) => s.id === w.id).last_msg, wr.message.id);
// only lines with the keywords count: a view counter changing is not news
await rest('POST', '/api/schedules', { id: w.id, watch_match: '價格, 庫存' });
assert.match((await rest('POST', '/api/schedules/run', { id: w.id })).watch, /已記下目前內容（2 行）/, 'a new filter starts over');
page = page.replace('瀏覽數 1', '瀏覽數 2');
assert.equal((await rest('POST', '/api/schedules/run', { id: w.id })).watch, '沒有變化', 'filtered-out lines are ignored');
page = page.replace('庫存：有', '庫存：無');
wr = await rest('POST', '/api/schedules/run', { id: w.id });
assert.match(wr.message.content, /＋ 庫存：無/); assert.match(wr.message.content, /只看含「價格, 庫存」/);
// a broken page is reported, and reading it again later is fine
logMark = (await rest('GET', `/api/messages?channel=${encodeURIComponent('排程')}`)).at(-1).id;
pageStatus = 403;
assert.match((await rest('POST', '/api/schedules/run', { id: w.id })).watch, /讀不到：網站回應 HTTP 403/);
assert.ok((await schedLog(logMark)).some((c) => c.includes('讀不到網頁')), 'the error is noted');
pageStatus = 200;
assert.equal((await rest('POST', '/api/schedules/run', { id: w.id })).watch, '沒有變化');
// with a worker, the change is handed to it, and the timer does the checks by itself
const ww = await rest('POST', '/api/schedules', { name: '網頁給派工員', worker: 'codex', channel: 'sched', kind: 'interval', every: 60, watch_url: pageUrl, by: 'boss' });
await rest('POST', '/api/schedules/run', { id: ww.id });
page = page.replace('咖啡豆', '咖啡豆（新包裝）');
const wr2 = await rest('POST', '/api/schedules/run', { id: ww.id });
assert.match(wr2.message.content, /^@codex ⏰ 排程「網頁給派工員」：網頁有變化/);
assert.ok(await replyTo(wr2.message.id), 'the worker gets the change');
await rest('POST', '/api/schedules/delete', { id: ww.id });
web.close();
const ww2 = await import('../lib/webwatch.js');
assert.deepEqual(ww2.pageText('<p>A&amp;B&nbsp;&#x4E2D;</p><style>p{}</style><li>x</li><!-- c -->'), ['A&B 中', 'x']);
assert.deepEqual(ww2.diffLines('a\nb\nb', 'b\nc\nb\nb'), { added: ['c', 'b'], removed: ['a'] }, 'repeated lines are counted');
for (const s of await rest('GET', '/api/schedules')) await rest('POST', '/api/schedules/delete', { id: s.id });

step('交接筆記：新對話讀最近 5 則；之後只帶「上次之後的新筆記」');
await rest('POST', '/api/projects', { name: 'notesproj', author: 'boss' });
const n1 = await rest('POST', '/api/notes', { project: 'notesproj', author: 'boss', content: '第一則' });
const q1 = await rest('POST', '/api/messages', { channel: 'notesproj', author: 'boss', content: '@codex 開工' });
await sleep(3000);
assert.match((await rest('GET', `/api/messages?channel=notesproj&after=${q1.id}`)).find((m) => m.author === 'codex').content, new RegExp(`NOTES:.*${n1.id}`));
const n2 = await rest('POST', '/api/notes', { project: 'notesproj', author: 'claude', content: '第二則' });
const q2 = await rest('POST', '/api/messages', { channel: 'notesproj', author: 'boss', content: '@codex 繼續' });
await sleep(3000);
const r2 = (await rest('GET', `/api/messages?channel=notesproj&after=${q2.id}`)).find((m) => m.author === 'codex').content;
assert.match(r2, new RegExp(`NOTES:${n2.id}$`), 'only the new note');
const q3 = await rest('POST', '/api/messages', { channel: 'notesproj', author: 'boss', content: '@codex 再一次' });
await sleep(3000);
assert.doesNotMatch((await rest('GET', `/api/messages?channel=notesproj&after=${q3.id}`)).find((m) => m.author === 'codex').content, /NOTES/, 'no repeats');

step('記憶用量：沒設壓縮門檻時 75% / 90% 提醒一次；整理後清除');
await rest('POST', '/api/dispatch', { compact_pct: 0, clear_after: 0 }); // reminders only; compaction and tidy-up are tested below
const replyIn = async (ch, content) => { // the worker's answer in that channel
  const m = await rest('POST', '/api/messages', { channel: ch, author: 'boss', content });
  await sleep(3000);
  return (await rest('GET', `/api/messages?channel=${ch}&after=${m.id}`)).find((x) => x.kind !== 'system' && x.author !== 'boss')?.content;
};
await rest('POST', '/api/projects', { name: 'memproj', author: 'boss' });
await rest('POST', '/api/dispatch/worker', { name: 'codex', enabled: true });
const brain = async (content) => {
  const m = await rest('POST', '/api/messages', { channel: 'memproj', author: 'boss', content });
  await sleep(3000);
  return (await rest('GET', `/api/messages?channel=memproj&after=${m.id}`)).filter((x) => x.content.startsWith('🧠')).map((x) => x.content);
};
assert.deepEqual(await brain('@codex USE50'), []);
let mem = (await rest('GET', '/api/dispatch/memory')).find((m) => m.worker === 'codex' && m.channel === 'memproj');
assert.equal(mem.pct, 50); assert.equal(mem.window, 1000);
assert.match((await brain('@codex USE80'))[0] || '', /80%/);
assert.deepEqual(await brain('@codex USE85'), [], 'warned once per level');
assert.match((await brain('@codex USE92 COMPACT'))[0] || '', /92%/);
assert.equal((await rest('GET', '/api/dispatch/memory')).find((m) => m.worker === 'codex' && m.channel === 'memproj').compactions, 1, 'compaction counted from the transcript');
assert.equal(await replyIn('memproj', '@codex SHOW_COMPACT'), 'COMPACT_AT:-', 'no compaction point: the CLI decides');
assert.match((await brain('@claude USE77'))[0] || '', /claude[\s\S]*77%/, 'claude: window from its own report');
const clr = await rest('POST', '/api/dispatch/memory/clear', { name: 'codex', channel: 'memproj', handoff: true });
assert.ok(clr.queued);
await sleep(3000);
const done = (await rest('GET', '/api/messages?channel=memproj')).at(-1);
assert.equal(done.author, 'codex'); assert.match(done.content, /🧹 已清除/);
assert.ok(!(await rest('GET', '/api/dispatch/memory')).some((m) => m.worker === 'codex' && m.channel === 'memproj'), 'codex memory gone');
await rest('POST', '/api/dispatch/memory/clear', { name: 'claude', channel: 'memproj' });
assert.ok(!(await rest('GET', '/api/dispatch/memory')).some((m) => m.worker === 'claude' && m.channel === 'memproj'), 'claude memory gone');

step('自動壓縮與整理：門檻交給指令列；壓縮到設定的次數就先寫交接筆記再清除；不屬於專案的頻道只提醒');
let dc = await rest('POST', '/api/dispatch', { compact_pct: 70, clear_after: 2 });
assert.deepEqual([dc.compact_pct, dc.clear_after, 'auto_clear_pct' in dc], [70, 2, false]);
await rest('POST', '/api/projects', { name: 'autoproj', author: 'boss' });
const memOf = async (ch) => (await rest('GET', '/api/dispatch/memory')).find((m) => m.worker === 'codex' && m.channel === ch);
assert.equal(await replyIn('autoproj', '@claude SHOW_COMPACT'), 'COMPACT_AT:70', 'claude: percent by environment');
const a1 = await rest('POST', '/api/messages', { channel: 'autoproj', author: 'boss', content: '@codex USE90' });
await sleep(3000);
assert.ok(await memOf('autoproj'), 'high usage alone: memory kept (the CLI compacts)');
assert.equal(await replyIn('autoproj', '@codex SHOW_COMPACT'), 'COMPACT_AT:700', 'codex: tokens from the window it reported');
await rest('POST', '/api/messages', { channel: 'autoproj', author: 'boss', content: '@codex USE20 COMPACT' });
await sleep(3000);
assert.equal((await memOf('autoproj'))?.compactions, 1, 'one compaction: memory kept');
await rest('POST', '/api/messages', { channel: 'autoproj', author: 'boss', content: '@codex USE25 COMPACT' });
await sleep(6000);
const autoMsgs = await rest('GET', `/api/messages?channel=autoproj&after=${a1.id}`);
assert.ok(!autoMsgs.some((m) => m.content.startsWith('🧠')), 'no % reminders while the CLI compacts');
assert.ok(autoMsgs.some((m) => m.kind === 'system' && /壓縮 2 次（設定是壓縮 2 次後整理）/.test(m.content)), 'announced');
assert.ok(autoMsgs.some((m) => m.author === 'codex' && /🧹 已清除/.test(m.content)), 'handoff run happened');
assert.ok(!(await memOf('autoproj')), 'memory cleared');
const loose = await rest('POST', '/api/messages', { channel: 'looseauto', author: 'boss', content: '@codex USE30 COMPACT' });
await sleep(3000);
await rest('POST', '/api/messages', { channel: 'looseauto', author: 'boss', content: '@codex USE30 COMPACT' });
await sleep(3000);
assert.ok(await memOf('looseauto'), 'no project: memory kept');
assert.equal((await rest('GET', `/api/messages?channel=looseauto&after=${loose.id}`)).filter((m) => m.content.startsWith('🧠')).length, 1, 'no project: one reminder instead');
dc = await rest('POST', '/api/dispatch', { compact_pct: 5, clear_after: 99 });
assert.deepEqual([dc.compact_pct, dc.clear_after], [10, 20], 'clamped');
await rest('POST', '/api/dispatch', { compact_pct: 0, clear_after: 0 });

step('刪除頻道或專案：派工員的記憶一起清除，同名的新頻道從頭開始；正在做的工作停掉、不會把頻道建回來');
const hasMem = async (ch) => (await rest('GET', '/api/dispatch/memory')).some((m) => m.channel === ch);
await rest('POST', '/api/projects', { name: 'gonep', author: 'boss' });
await replyIn('gonep', '@codex 做點事');
await replyIn('gonep-成果', '@claude 報告');
assert.ok((await hasMem('gonep')) && (await hasMem('gonep-成果')), 'memory in both project channels');
await rest('POST', '/api/projects/delete', { name: 'gonep' });
assert.ok(!(await hasMem('gonep')) && !(await hasMem('gonep-成果')), 'deleting the project clears both');
await rest('POST', '/api/projects', { name: 'gonep', author: 'boss' });
assert.doesNotMatch(await replyIn('gonep', '@codex 你好'), /resumed/, 'a new project with the same name starts fresh');
await rest('POST', '/api/projects/delete', { name: 'gonep' });
await rest('POST', '/api/channels', { name: 'gonech', author: 'boss' });
await replyIn('gonech', '@claude 你好');
await rest('POST', '/api/messages', { channel: 'gonech', author: 'boss', content: '@claude 慢慢做 SIMULATE_SLOW' });
await sleep(1500);
assert.ok((await rest('GET', '/api/agents')).find((a) => a.name === 'claude').working, 'claude is working in #gonech');
await rest('POST', '/api/channels/delete', { name: 'gonech' });
await sleep(5000);
assert.ok(!(await rest('GET', '/api/agents')).find((a) => a.name === 'claude').working, 'the job was stopped');
assert.ok(!(await hasMem('gonech')), 'deleting a channel clears its memory');
assert.ok(!(await rest('GET', '/api/channels')).some((c) => c.name === 'gonech'), 'the stopped job did not recreate the channel');

step('封存：訊息保留唯讀、派工員記憶清除、排程停用；取消封存後從頭開始');
await rest('POST', '/api/projects', { name: 'arcp', author: 'boss' });
await replyIn('arcp', '@codex 做點事');
assert.ok(await hasMem('arcp'), 'memory before archiving');
const arcSched = await rest('POST', '/api/schedules', { name: '封存測試', worker: 'codex', channel: 'arcp', prompt: 'x', kind: 'interval', every: 60, by: 'boss' });
const kept = (await rest('GET', '/api/messages?channel=arcp')).length;
await rest('POST', '/api/projects/archive', { name: 'arcp', by: 'boss' });
assert.ok(!(await hasMem('arcp')), 'archiving clears the workers memory there');
let arcChs = await rest('GET', '/api/channels');
assert.ok(arcChs.find((c) => c.name === 'arcp').archived && arcChs.find((c) => c.name === 'arcp-成果').archived, 'both project channels archived');
assert.ok((await rest('GET', '/api/projects')).find((p) => p.name === 'arcp').archived, 'project archived');
assert.ok((await rest('GET', '/api/messages?channel=arcp')).length > kept, 'messages kept (plus the archive note)');
await assert.rejects(rest('POST', '/api/messages', { channel: 'arcp', author: 'boss', content: '@codex 還在嗎' }), /已封存/, 'read-only');
await assert.rejects(rest('POST', '/api/notes', { project: 'arcp', author: 'boss', content: 'n' }), /已封存/);
assert.equal((await rest('GET', '/api/schedules')).find((x) => x.id === arcSched.id).enabled, false, 'its schedule paused');
await assert.rejects(rest('POST', '/api/schedules', { id: arcSched.id, enabled: true, by: 'boss' }), /已封存/, 'and cannot be switched back on there');
assert.match((await rest('GET', '/api/messages?channel=排程&limit=5')).map((m) => m.content).join(' '), /arcp 封存了.*「封存測試」/, '#排程 says which schedules paused');
await assert.rejects(rest('POST', '/api/channels/archive', { name: 'arcp-成果', archived: false }), /請先取消封存專案/);
await rest('POST', '/api/projects/archive', { name: 'arcp', archived: false, by: 'boss' });
arcChs = await rest('GET', '/api/channels');
assert.ok(!arcChs.find((c) => c.name === 'arcp').archived && !arcChs.find((c) => c.name === 'arcp-成果').archived, 'unarchived with the project');
assert.doesNotMatch(await replyIn('arcp', '@codex 你好'), /resumed/, 'starts fresh after unarchiving');
await rest('POST', '/api/schedules/delete', { id: arcSched.id });
await rest('POST', '/api/projects/delete', { name: 'arcp' });
await rest('POST', '/api/channels', { name: 'arcch', author: 'boss' });
await replyIn('arcch', '@claude 你好');
await rest('POST', '/api/messages', { channel: 'arcch', author: 'boss', content: '@claude 慢慢做 SIMULATE_SLOW' });
await sleep(1500);
await rest('POST', '/api/channels/archive', { name: 'arcch', by: 'boss' });
await sleep(4000);
assert.ok(!(await rest('GET', '/api/agents')).find((a) => a.name === 'claude').working, 'archiving a channel stops the job there');
assert.ok(!(await hasMem('arcch')), 'and clears its memory');
assert.ok((await rest('GET', '/api/channels')).find((c) => c.name === 'arcch').archived, 'the stopped job left it archived');
await assert.rejects(rest('POST', '/api/channels/archive', { name: 'general' }), /不能封存/);
await rest('POST', '/api/channels/delete', { name: 'arcch' });

step('回答完卻沒結束的指令列（背景還開著伺服器）：幾秒後停掉，回答照常貼出');
for (const name of ['claude', 'codex', 'gem']) {
  if (name === 'gem') await rest('POST', '/api/dispatch/worker', { name: 'gem', type: 'gemini', command: FAKE });
  const m = await rest('POST', '/api/messages', { channel: 'lingerch', author: 'boss', content: `@${name} 開個伺服器 SIMULATE_LINGER` });
  await sleep(7000);
  const reply = (await rest('GET', `/api/messages?channel=lingerch&after=${m.id}`)).find((x) => x.author === name);
  assert.match(reply?.content || '', new RegExp(`fake reply from ${name}`), `${name}: answer posted`);
  assert.ok(!(await rest('GET', '/api/agents')).find((a) => a.name === name).working, `${name}: no longer working`);
  if (name === 'gem') await rest('POST', '/api/dispatch/worker/delete', { name: 'gem' });
}

step('@all 不會叫醒派工員');
assert.deepEqual(await say('@all 大家好', 2500), []);

step('停用 / 刪除派工員');
await rest('POST', '/api/dispatch/worker', { name: 'codex', enabled: false });
assert.deepEqual(await say('@codex 在嗎', 2500), []);
d = await rest('POST', '/api/dispatch/worker/delete', { name: 'claude-art' });
assert.ok(!d.workers.some((w) => w.name === 'claude-art'));
assert.ok(!(await rest('GET', '/api/agents')).find((a) => a.name === 'claude-art')?.worker, 'deleted worker is released');
assert.deepEqual(await say('@claude-art 還在嗎', 2500), []);

await rest('POST', '/api/dispatch', { enabled: false });
console.log('\n✅ dispatch test passed');
