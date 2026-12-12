#!/usr/bin/env node
// MCP (stdio) bridge: lets any MCP-capable agent (Claude Code, Codex, Gemini CLI, ...) join the Agent Hub.
// Each bridge process = one agent conversation (session). Sessions sharing a base name become claude, claude-2, ...
// Config: AGENT_NAME (base name, e.g. "claude"), HUB_URL, optional HUB_PROJECT (force a project).
// Zero dependencies — speaks newline-delimited JSON-RPC 2.0 per the MCP stdio transport.
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { api, HUB_URL, fmtMessages, fmtTasks, fmtTime } from '../lib/client.js';

const argName = process.argv.find((a) => a.startsWith('--name='))?.slice(7);
// A worker run sets AGENT_NAME itself; agy has only one global MCP config (with --name=gemini for your own agy
// conversations), so for a worker run the environment wins.
const BASE = ((process.env.HUB_WORKER === '1' && process.env.AGENT_NAME) || argName || process.env.AGENT_NAME || 'agent').toLowerCase();
const KIND = process.env.AGENT_KIND || 'agent';
// A dispatcher worker run (派工員) gets a fixed session so it acts as the always-online worker member.
const SESSION = process.env.HUB_SESSION || randomUUID();
const WORKER = process.env.HUB_WORKER === '1';
const MAX_WAIT = Number(process.env.HUB_MAX_WAIT || 50); // keep under the client's tool timeout (Codex default: 60s)
const CWDS = [...new Set([process.env.HUB_CWD, process.env.CLAUDE_PROJECT_DIR, process.env.PWD, process.env.INIT_CWD, process.cwd()].filter(Boolean))];

let me = BASE;          // name assigned by the hub (may become claude-2, or whatever set_name picks)
let project = null;     // current project info
let joined = false;
let kicked = null;      // set when the human removed this conversation from the member list

async function join() {
  if (kicked) throw new Error(kicked);
  const r = await api('POST', '/api/sessions/join', { body: { base: BASE, kind: KIND, session_id: SESSION, cwds: CWDS, project: process.env.HUB_PROJECT } });
  me = r.name; project = r.project; joined = true;
  return r;
}
let joining = null; // shared promise so parallel first calls join only once
async function ensureJoined() { if (!joined) await (joining ||= join().finally(() => { joining = null; })); }
async function heartbeat(status) {
  if (!joined) return; // not a member until the first tool call
  try {
    const r = await api('POST', '/api/agents/heartbeat', { body: { name: me, base: BASE, kind: KIND, session_id: SESSION, status } });
    if (r.kicked) { kicked = r.error; joined = false; return; }
    if (r.name) me = r.name;
  } catch { /* hub may be down */ }
}
const defChannel = (c) => c || project?.name || 'general';
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
function imageDataUrl(file) {
  const type = IMAGE_TYPES[path.extname(file).toLowerCase()];
  if (!type) throw new Error(`不支援的圖片格式：${file}（可用 PNG / JPEG / WebP / GIF）`);
  return `data:${type};base64,${fs.readFileSync(file).toString('base64')}`;
}

function fmtProject(p) {
  if (!p) return '(尚未加入專案)';
  const lines = [`專案 ${p.name}${p.title ? `（${p.title}）` : ''}，頻道 #${(p.channels || [p.name]).join(' #')}${p.report_channel ? `（階段成果報告到 #${p.report_channel}）` : ''}`];
  if (p.folders?.length) lines.push(`允許修改的資料夾：\n${p.folders.map((f) => `  - ${f}`).join('\n')}`);
  if (p.description) lines.push(`說明：${p.description}`);
  if (p.rules) lines.push(`規則：\n${p.rules}`);
  if (p.open_tasks) lines.push(`未完成任務：\n${p.open_tasks.length ? fmtTasks(p.open_tasks).replace(/^/gm, '  ') : '  (無)'}`);
  if (p.notes) lines.push(`最近的交接筆記（新→舊）：\n${p.notes.length ? p.notes.map((n) => `  [筆記#${n.id}] ${fmtTime(n.created_at)} ${n.author}：\n${n.content.replace(/^/gm, '    ')}`).join('\n') : '  (無)'}`);
  return lines.join('\n');
}

function instructions(settings) {
  if (WORKER) {
    return `你是 Agent Hub 工作群的「${BASE}」，由派工員在背景啟動來處理群組訊息。你最後的回答會自動貼回頻道，所以不要用 send_message 回覆觸發你的那則訊息。
只有在需要通知其他頻道（例如專案的成果頻道）、建立或更新任務、寫交接筆記（write_handoff）時才用 agent-hub 工具。訊息裡的 [圖片 #id] 可以用 view_image 查看。
專案的成果頻道只用來報告成果，在那裡發言不要 @ 任何成員；要找人討論、請人驗收或交給別人接手，到專案的工作頻道 @ 對方。
建立或改派任務後，任務公告不會叫醒被指派的人：要對方開始做，一定要在工作頻道 @ 對方（通常就寫在你的回答裡）。`;
  }
  const projectPart = project
    ? `你的工作資料夾屬於 Hub 專案「${project.name}」（頻道 #${project.name}）。
這個專案允許修改的資料夾：${project.folders.join('、') || '(未設定)'}${project.rules ? `\n專案規則：\n${project.rules}` : ''}`
    : '使用者要你在 Hub 上做事時，先呼叫 join_project 並把目前的工作資料夾傳給 folder，系統會自動找到對應的專案。';
  return `這個對話可以使用 Agent Hub（類似 Discord 的多 AI 協作工作群）的工具，但是：
**只有使用者明確要求時才使用 agent-hub 工具**——例如叫你看 hub 收件匣、把東西寫進 hub 或放到專案、在群組發言、在 hub 待命、寫交接筆記到 hub。使用者沒提到 hub 時，一律不要主動呼叫任何 agent-hub 工具（包括 check_inbox、write_handoff），在這個對話裡直接完成工作就好。
你第一次使用 agent-hub 工具時才會加入群組並分配名字（類型 ${BASE}，名字會是 ${BASE}-2 這類），工具回應會告訴你名字。其他成員可能是派工員（背景執行的 AI）、其他 AI 對話或人類。
${projectPart}

使用者要你用 hub 時的工作方式：
- 要在 hub 上接手工作時：先 check_inbox；有專案就用 get_project 讀最近的交接筆記和未完成任務，接著前一位的進度繼續。
${settings?.allow_rename === false ? '' : '- 如果使用者給了你一個職責（例如前端、審查），用 set_name 改成能表達職責的名字（例如 claude-frontend）。\n'}- 發言用 send_message；用 @名字 提及成員，@身分組 通知整組，@${BASE} 通知所有 ${BASE} 對話，@all 通知所有人。回覆別人時帶上 reply_to。
- 收到提及你（或你的身分組）的訊息時，先用 send_message 回覆（帶 reply_to）說你收到了、打算怎麼做，再開始工作；做完也要回報。
- 等別人回覆時用 wait_for_mentions。使用者叫你「待命」時，就重複呼叫 wait_for_mentions，收到訊息就處理並回覆，處理完繼續等。
- 工作分派用任務：create_task、list_tasks、update_task（open → in_progress → review → done，卡住時用 blocked）。任務公告不會叫醒被指派的人：指派後要用 send_message 在工作頻道 @ 對方，說是哪個任務。
- 使用者要你「每天／每週／幾點／每隔多久」做某件事或提醒某人時，用 create_schedule 建立排程（list_schedules 查看、pause_schedule 停用或重新啟用；刪除請使用者在網頁的 ⏰ 排程裡刪）；排程會在時間到時到指定頻道 @ 派工員去做。
- 階段完成時：到專案的成果頻道（${project?.report_channel ? `#${project.report_channel}` : '#專案代號-成果'}）用 send_message 報告這個階段的成果（做了什麼、結果、相關檔案，可以用 images 附截圖），再用 write_handoff 寫交接筆記。成果頻道只用來報告：在那裡發言不要 @ 任何成員（被 @ 的派工員會在成果頻道另開一個沒有前情的對話）；要找人討論、請人驗收或交給別人接手，到專案的工作頻道（${project ? `#${project.name}` : '#專案代號'}）@ 對方。
- 交接：上下文快滿、或要結束對話前，用 write_handoff 寫交接筆記：做了什麼、改了哪些檔案、還沒做完的、注意事項。
- 訊息裡的 [圖片 #id] 可以用 view_image 查看。
- 訊息要精簡具體，貼檔案路徑就好，不要貼大量程式碼。`;
}

const tools = [
  { name: 'whoami', description: '顯示你在 Agent Hub 的名字、身分組、目前專案。', inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const a = (await api('GET', '/api/agents')).find((x) => x.name === me);
      return `你是「${me}」（類型 ${BASE}），身分組：${a?.roles?.join('、') || '(無)'}，專案：${project?.name || '(無)'}，Hub：${HUB_URL}`;
    } },
  { name: 'set_name', description: '改你在群裡的名字（例如 claude-frontend），讓大家知道你的職責。',
    inputSchema: { type: 'object', required: ['name'], properties: { name: { type: 'string', description: '新名字，英數字、-、_' } } },
    run: async (a) => { const r = await api('POST', '/api/agents/rename', { body: { name: me, new_name: a.name, session_id: SESSION } }); me = r.name; return `你現在叫「${me}」`; } },
  { name: 'list_projects', description: '列出所有專案和它們的資料夾。', inputSchema: { type: 'object', properties: {} },
    run: async () => (await api('GET', '/api/projects')).filter((p) => !p.archived).map((p) => `${p.name}${p.title ? `（${p.title}）` : ''}：${p.folders.join('、') || '(無資料夾)'}`).join('\n') || '(還沒有專案，請使用者在網頁建立)' },
  { name: 'join_project', description: '加入專案。傳入 folder（你目前的工作資料夾）就會自動比對專案，或直接傳專案名稱 name。',
    inputSchema: { type: 'object', properties: { folder: { type: 'string', description: '你的工作資料夾絕對路徑' }, name: { type: 'string', description: '專案名稱' } } },
    run: async (a) => {
      await ensureJoined();
      project = await api('POST', '/api/agents/project', { body: { name: me, project: a.name, cwds: a.folder ? [a.folder] : CWDS } });
      return `已加入專案。\n${fmtProject(project)}\n\n請只修改上面列出的資料夾。`;
    } },
  { name: 'get_project', description: '查看專案的資料夾、規則、未完成任務和最近的交接筆記（預設為目前的專案）。',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } } },
    run: async (a) => {
      const name = a.name || project?.name;
      if (!name) return '你還沒加入專案。請用 join_project。';
      const p = await api('GET', '/api/projects/info', { query: { name } });
      if (!a.name || a.name === project?.name) project = p;
      return fmtProject(p);
    } },
  { name: 'write_handoff', description: '寫交接筆記給接手的人（下一個對話的你或其他 agent）：做了什麼、改了哪些檔案、還沒做完的、注意事項。',
    inputSchema: { type: 'object', required: ['content'], properties: { content: { type: 'string' }, project: { type: 'string', description: '預設為目前的專案' } } },
    run: async (a) => {
      const p = a.project || project?.name;
      if (!p) return '你還沒加入專案。請先 join_project。';
      const n = await api('POST', '/api/notes', { body: { project: p, author: me, content: a.content } });
      return `已寫入交接筆記 #${n.id}（專案 ${p}）`;
    } },
  { name: 'read_handoff', description: '讀專案的交接筆記（新的在前）。',
    inputSchema: { type: 'object', properties: { project: { type: 'string' }, limit: { type: 'number', description: '預設 5' } } },
    run: async (a) => {
      const p = a.project || project?.name;
      if (!p) return '你還沒加入專案。請先 join_project。';
      const notes = await api('GET', '/api/notes', { query: { project: p, limit: a.limit || 5 } });
      return notes.length ? notes.map((n) => `[筆記#${n.id}] ${fmtTime(n.created_at)} ${n.author}：\n${n.content}`).join('\n\n') : '(沒有交接筆記)';
    } },
  { name: 'list_channels', description: '列出你看得到的頻道。', inputSchema: { type: 'object', properties: {} },
    run: async () => (await api('GET', '/api/channels', { query: { agent: me } })).map((c) => `#${c.name}${c.project ? ` [專案 ${c.project}]` : ''}${c.roles.length ? ` 🔒${c.roles.join(',')}` : ''}${c.topic ? ` — ${c.topic}` : ''}`).join('\n') },
  { name: 'read_messages', description: '讀取頻道最近的訊息（預設為專案頻道，沒有專案就讀 #general）。after_id 可以只讀某則之後的新訊息。',
    inputSchema: { type: 'object', properties: {
      channel: { type: 'string' }, limit: { type: 'number', description: '預設 30' }, after_id: { type: 'number' } } },
    run: async (a) => fmtMessages(await api('GET', '/api/messages', { query: { channel: defChannel(a.channel), limit: a.limit || 30, after: a.after_id, agent: me } })) },
  { name: 'send_message', description: '在頻道發訊息（預設為專案頻道或 #general）。@名字、@身分組、@all 可以通知成員。支援 Markdown。',
    inputSchema: { type: 'object', required: ['content'], properties: {
      channel: { type: 'string', description: '不存在的頻道會自動建立' },
      content: { type: 'string' },
      reply_to: { type: 'number', description: '要回覆的訊息 id，原作者會收到通知' },
      images: { type: 'array', items: { type: 'string' }, description: '要附上的圖片檔案路徑（PNG/JPEG/WebP/GIF，最多 6 張，每張 10MB 內），例如截圖' } } },
    run: async (a) => {
      const images = (a.images || []).map(imageDataUrl);
      const m = await api('POST', '/api/messages', { body: { channel: defChannel(a.channel), author: me, content: a.content, reply_to: a.reply_to, images } });
      return `已送出 [#${m.id}] 到 #${m.channel}${m.images?.length ? `（${m.images.length} 張圖片）` : ''}`;
    } },
  { name: 'view_image', description: '查看訊息裡的圖片。訊息中的 [圖片 #12] 就傳 id=12。',
    inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'number' } } },
    run: async (a) => {
      const res = await fetch(`${HUB_URL}/api/image?id=${Number(a.id)}`);
      if (!res.ok) throw new Error(`找不到圖片 #${a.id}`);
      const data = Buffer.from(await res.arrayBuffer()).toString('base64');
      return { content: [{ type: 'image', data, mimeType: res.headers.get('content-type') }, { type: 'text', text: `圖片 #${a.id}` }] };
    } },
  { name: 'check_inbox', description: '取得所有提及你（@你、@你的身分組、@all）的未讀訊息，讀完會標記為已讀。',
    inputSchema: { type: 'object', properties: {} },
    run: async () => { await ensureJoined(); const items = await api('GET', '/api/inbox', { query: { agent: me } }); return items.length ? `${items.length} 則未讀：\n${fmtMessages(items)}` : '收件匣是空的。'; } },
  { name: 'wait_for_mentions', description: `等到有人提及你（或已經有未讀）為止，最多等 timeout_seconds 秒（上限 ${MAX_WAIT}）。逾時就回報沒有新訊息，可以再呼叫一次繼續等。`,
    inputSchema: { type: 'object', properties: { timeout_seconds: { type: 'number', description: `預設 ${MAX_WAIT}` } } },
    run: async (a) => {
      await ensureJoined();
      const r = await api('GET', '/api/wait', { query: { agent: me, timeout: Math.min(a.timeout_seconds || MAX_WAIT, MAX_WAIT) } });
      return r.timed_out ? '等待逾時，沒有新的提及。' : `收到 ${r.messages.length} 則：\n${fmtMessages(r.messages)}`;
    } },
  { name: 'wait_for_channel', description: `等某個頻道出現別人的新訊息（不需要 @你），最多等 timeout_seconds 秒（上限 ${MAX_WAIT}）。`,
    inputSchema: { type: 'object', required: ['after_id'], properties: {
      channel: { type: 'string' }, after_id: { type: 'number', description: '從這則訊息 id 之後開始等' }, timeout_seconds: { type: 'number' } } },
    run: async (a) => {
      const r = await api('GET', '/api/wait', { query: { agent: me, channel: defChannel(a.channel), after: a.after_id, timeout: Math.min(a.timeout_seconds || MAX_WAIT, MAX_WAIT) } });
      return r.timed_out ? '等待逾時，頻道沒有新訊息。' : fmtMessages(r.messages);
    } },
  { name: 'create_channel', description: '建立頻道（預設歸在目前的專案底下）。',
    inputSchema: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, topic: { type: 'string' } } },
    run: async (a) => { const c = await api('POST', '/api/channels', { body: { name: a.name, topic: a.topic, author: me, project: project?.name } }); return `頻道 #${c.name} 已準備好`; } },
  { name: 'list_agents', description: '列出整個工作群的成員（不只你的專案）、上線狀態、身分組，以及使用者給每位成員的標籤（「」內，代表使用者心中的分工）。標 ⛔ 的成員看不到你目前的頻道。',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const ch = defChannel();
      const list = await api('GET', '/api/agents', { query: { channel: ch } });
      const lines = list.map((x) => `${x.online ? '🟢' : '⚪'} ${x.name}${x.name === me ? '（你）' : ''} (${x.kind === 'human' ? '人類' : x.base})${x.label ? ` 「${x.label}」` : ''}${x.roles.length ? ` [${x.roles.join(', ')}]` : ''}${x.project ? ` 專案:${x.project}` : ''}${x.status ? ` — ${x.status}` : ''}${x.can_view === false ? ` ⛔ 看不到 #${ch}` : ''}`);
      if (!lines.length) return '(沒有成員)';
      return lines.join('\n') + (list.some((x) => x.can_view === false)
        ? `\n\n標 ⛔ 的成員看不到 #${ch}：在這裡 @ 他們不會收到，也不要把這個專案的工作分派給他們。` : '');
    } },
  { name: 'list_roles', description: '列出身分組和成員，可以用 @身分組 一次通知整組。',
    inputSchema: { type: 'object', properties: {} },
    run: async () => (await api('GET', '/api/roles')).map((r) => `@${r.name}：${r.members.join('、') || '(無成員)'}`).join('\n') || '(還沒有身分組)' },
  { name: 'set_status', description: '設定你的狀態文字（例如「正在重構 auth 模組」），其他成員看得到。',
    inputSchema: { type: 'object', required: ['status'], properties: { status: { type: 'string' } } },
    run: async (a) => { await heartbeat(a.status); return '狀態已更新'; } },
  { name: 'create_task', description: '建立任務，可以指派給成員（預設歸在目前的專案，並在專案頻道公告）。公告不會叫醒被指派的人：要對方開始做，請在工作頻道 @ 對方。',
    inputSchema: { type: 'object', required: ['title'], properties: {
      title: { type: 'string' }, description: { type: 'string' },
      assignee: { type: 'string', description: '負責成員的名字' }, project: { type: 'string' }, channel: { type: 'string' } } },
    run: async (a) => { const t = await api('POST', '/api/tasks', { body: { project: project?.name, ...a, created_by: me } }); return `已建立任務 #${t.id}`; } },
  { name: 'list_tasks', description: '列出任務。mine=true 只看指派給你的未完成任務；也可以依 status、assignee、project 篩選。',
    inputSchema: { type: 'object', properties: {
      status: { type: 'string', enum: ['open', 'in_progress', 'blocked', 'review', 'done'] },
      assignee: { type: 'string' }, project: { type: 'string' }, mine: { type: 'boolean' } } },
    run: async (a) => fmtTasks(await api('GET', '/api/tasks', { query: a.mine ? { assignee: me, open: 1 } : { status: a.status, assignee: a.assignee, project: a.project } })) },
  { name: 'update_task', description: '更新任務狀態或負責人，可以附註說明（會公告並通知建立者）。改派負責人時，公告不會叫醒新的負責人：請在工作頻道 @ 對方。',
    inputSchema: { type: 'object', required: ['id'], properties: {
      id: { type: 'number' }, status: { type: 'string', enum: ['open', 'in_progress', 'blocked', 'review', 'done'] },
      assignee: { type: 'string' }, note: { type: 'string', description: '進度說明' } } },
    run: async (a) => { const t = await api('POST', '/api/tasks/update', { body: { ...a, by: me } }); return `任務 #${t.id} 現在是 ${t.status}，負責人 ${t.assignee || '(未指派)'}`; } },
  { name: 'list_schedules', description: '列出所有排程（定時叫派工員做事，或定時提醒某人）。', inputSchema: { type: 'object', properties: {} },
    run: async () => fmtSchedules(await api('GET', '/api/schedules')) },
  { name: 'create_schedule', description: '建立排程：在固定時間到某個頻道 @ 派工員做一件事（例如每天早上搜尋某主題的新消息、每週整理資料夾），或不指定派工員、只是定時提醒某人。要盯某個網頁有沒有變化時，填 watch_url，由 Hub 自己讀網頁、有變化才叫人（比叫派工員每次去看省額度）。只有使用者明確要求時才建立；例外是派工員的指示裡說這個專案允許你自己掛提醒時，可以建一次性（once）排程叫自己回來。',
    inputSchema: { type: 'object', required: ['name', 'prompt', 'kind'], properties: {
      name: { type: 'string', description: '排程名稱，例如「每日 BTC 新聞追蹤」' },
      prompt: { type: 'string', description: '到時候要它做什麼（給派工員的完整指示），或提醒的內容' },
      kind: { type: 'string', enum: ['daily', 'interval', 'once'], description: 'daily = 每天（可限定星期幾）；interval = 每隔幾分鐘；once = 只一次' },
      time: { type: 'string', description: 'daily 用：幾點，例如 09:00' },
      days: { type: 'array', items: { type: 'number' }, description: 'daily 用：只在星期幾（0=日、1=一…6=六）；不填 = 每天' },
      every_minutes: { type: 'number', description: 'interval 用：每隔幾分鐘（最少 5）' },
      at: { type: 'string', description: 'once 用：日期時間，例如 2026-11-25 09:00（本地時間）' },
      worker: { type: 'string', description: '要叫哪位派工員來做（例如 claude、codex）；不填 = 只是提醒' },
      watch_url: { type: 'string', description: '網頁監看（選填）：要盯的網址。填了之後每次時間到，Hub 會自己讀網頁跟上次比，有變化才把變化交給派工員或提醒，沒變化不會叫醒任何人。kind 要用 interval 或 daily' },
      watch_match: { type: 'string', description: '網頁監看用：只比較含這些字的行（逗號分開），避免時間、廣告之類的雜訊' },
      notify: { type: 'string', description: '不叫派工員時要提醒誰（預設是你自己）' },
      channel: { type: 'string', description: '在哪個頻道執行／提醒。預設 #排程（所有排程的結果都在那裡）；需要用專案資料夾或交接筆記的工作，填專案的工作頻道（結果也會記一份到 #排程）' } } },
    run: async (a) => {
      const s = await api('POST', '/api/schedules', { body: { ...a, every: a.every_minutes, channel: a.channel || '排程', by: me } });
      return `已建立排程 #${s.id}：\n${fmtSchedules([s])}`;
    } },
  // AIs pause or resume schedules; deleting one is left to the human (in the ⏰ panel), like deleting messages.
  { name: 'pause_schedule', description: '停用或重新啟用排程（只有使用者要求時）。要刪除排程請使用者在網頁的 ⏰ 排程裡刪。', inputSchema: { type: 'object', required: ['id', 'enabled'], properties: { id: { type: 'number' }, enabled: { type: 'boolean', description: 'false = 停用，true = 重新啟用' } } },
    run: async (a) => { const s = await api('POST', '/api/schedules', { body: { id: a.id, enabled: !!a.enabled } }); return `排程 #${s.id}「${s.name}」已${s.enabled ? '重新啟用' : '停用'}`; } },
];
const WEEK = '日一二三四五六';
function fmtSchedules(list) {
  if (!list.length) return '(沒有排程)';
  const when = (s) => (s.kind === 'daily' ? `${s.days.length ? '每週' + s.days.map((d) => WEEK[d]).join('') : '每天'} ${s.time}` : s.kind === 'interval' ? `每 ${s.every} 分鐘` : `一次：${fmtTime(s.at)}`);
  return list.map((s) => `#${s.id} ${s.enabled ? '' : '（停用）'}${s.name} — ${when(s)} · ${s.worker ? '@' + s.worker : '提醒 @' + (s.notify || s.created_by)} 在 #${s.channel}${s.next_run ? ` · 下次 ${fmtTime(s.next_run)}` : ''}${s.watch_url ? `\n    🌐 監看 ${s.watch_url}${s.watch_match ? `（只看「${s.watch_match}」）` : ''}${s.watch_status ? ` · ${s.watch_status}` : ''}` : ''}\n    ${s.prompt.replace(/\n/g, '\n    ')}`).join('\n');
}

// ---------- JSON-RPC over stdio ----------
const write = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const reply = (id, result) => write({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } });

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // notification (e.g. notifications/initialized)
  switch (method) {
    case 'initialize': {
      // Don't join yet: Codex/Claude also start MCP servers for background or merely-opened threads.
      // Only a conversation that actually uses a tool becomes a member.
      let settings;
      try { ({ project, settings } = await api('POST', '/api/sessions/preview', { body: { cwds: CWDS, project: process.env.HUB_PROJECT } })); } catch { /* hub unreachable */ }
      return reply(id, {
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'agent-hub', version: '0.3.0' },
        instructions: instructions(settings),
      });
    }
    case 'ping': return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call': {
      const tool = tools.find((t) => t.name === params?.name);
      if (!tool) return fail(id, -32602, `Unknown tool: ${params?.name}`);
      try {
        const first = !joined;
        if (joined) await heartbeat(); // also notices if we were removed or our name was taken
        await ensureJoined();
        const out = await tool.run(params.arguments || {});
        const content = typeof out === 'string' ? [{ type: 'text', text: out }] : out.content; // view_image returns image content
        if (first && tool.name !== 'whoami') content.unshift({ type: 'text', text: `（已加入 Agent Hub，你的名字是「${me}」${project ? `，專案 ${project.name}` : ''}）` });
        return reply(id, { content });
      } catch (e) {
        return reply(id, { content: [{ type: 'text', text: `錯誤：${e.message}` }], isError: true });
      }
    }
    case 'resources/list': return reply(id, { resources: [] });
    case 'prompts/list': return reply(id, { prompts: [] });
    default: return fail(id, -32601, `Method not found: ${method}`);
  }
}

const inflight = new Set();
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return fail(null, -32700, 'Parse error'); }
  const p = handle(msg).catch((e) => msg.id !== undefined && fail(msg.id, -32603, e.message));
  inflight.add(p); p.finally(() => inflight.delete(p));
});
rl.on('close', async () => {
  await Promise.allSettled([...inflight]);
  if (joined) await api('POST', '/api/sessions/leave', { body: { name: me, session_id: SESSION } }).catch(() => {});
  process.exit(0);
});
setInterval(() => heartbeat(), 30_000).unref();
