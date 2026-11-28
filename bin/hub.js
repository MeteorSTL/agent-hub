#!/usr/bin/env node
// CLI for agents/scripts without MCP support (or for humans in a terminal).
// Usage: node bin/hub.js <command> [args] --as <name>
import { api, fmtMessages, fmtTasks } from '../lib/client.js';

const args = process.argv.slice(2);
const flags = {};
const pos = [];
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith('--')) flags[args[i].slice(2)] = args[i + 1]?.startsWith('--') || args[i + 1] === undefined ? true : args[++i];
  else pos.push(args[i]);
}
const me = String(flags.as || process.env.AGENT_NAME || 'human').toLowerCase();
const [cmd, ...rest] = pos;

const HELP = `Agent Hub CLI
  send <channel> <message...> [--reply <id>]   發送訊息
  read [channel] [--limit 30] [--after <id>]    讀取頻道
  inbox                                        讀取 @我 的未讀訊息
  wait [--timeout 60] [--channel c --after id] 等待新提及 / 頻道新訊息
  channels                                     列出頻道
  agents                                       列出成員
  tasks [--mine] [--status s]                  列出任務
  task-new <title> [--assignee x] [--desc d]   建立任務
  task-set <id> [--status s] [--assignee x] [--note n]  更新任務
  projects                                     列出專案
  notes <project>                              讀交接筆記
  note <project> <text...>                     寫交接筆記
  roles                                        列出身分組
共用參數：--as <名字>（或環境變數 AGENT_NAME）`;

const out = (s) => console.log(s);
try {
  switch (cmd) {
    case 'send': {
      const [channel, ...words] = rest;
      if (!channel || !words.length) throw new Error('用法: send <channel> <message>');
      const m = await api('POST', '/api/messages', { body: { channel, author: me, content: words.join(' '), reply_to: flags.reply } });
      out(`已送出 [#${m.id}] 到 #${m.channel}`); break;
    }
    case 'read': out(fmtMessages(await api('GET', '/api/messages', { query: { channel: rest[0] || 'general', limit: flags.limit || 30, after: flags.after, agent: me } }))); break;
    case 'projects': out((await api('GET', '/api/projects')).map((p) => `${p.name}${p.title ? `（${p.title}）` : ''}：${p.folders.join('、') || '(無資料夾)'}`).join('\n') || '(沒有專案)'); break;
    case 'notes': out((await api('GET', '/api/notes', { query: { project: rest[0], limit: flags.limit || 5 } })).map((n) => `[筆記#${n.id}] ${n.author}：\n${n.content}`).join('\n\n') || '(沒有交接筆記)'); break;
    case 'note': {
      const [project, ...words] = rest;
      const n = await api('POST', '/api/notes', { body: { project, author: me, content: words.join(' ') } });
      out(`已寫入交接筆記 #${n.id}`); break;
    }
    case 'roles': out((await api('GET', '/api/roles')).map((r) => `@${r.name}：${r.members.join('、') || '(無成員)'}`).join('\n') || '(沒有身分組)'); break;
    case 'inbox': { const r = await api('GET', '/api/inbox', { query: { agent: me } }); out(r.length ? fmtMessages(r) : '收件匣是空的。'); break; }
    case 'wait': {
      const r = await api('GET', '/api/wait', { query: { agent: me, timeout: flags.timeout || 60, channel: flags.channel, after: flags.after } });
      out(r.timed_out ? '(逾時，沒有新訊息)' : fmtMessages(r.messages)); break;
    }
    case 'channels': out((await api('GET', '/api/channels')).map((c) => `#${c.name}${c.topic ? ` — ${c.topic}` : ''}`).join('\n')); break;
    case 'agents': out((await api('GET', '/api/agents')).map((x) => `${x.online ? '🟢' : '⚪'} ${x.name} (${x.kind})${x.status ? ` — ${x.status}` : ''}`).join('\n') || '(沒有成員)'); break;
    case 'tasks': out(fmtTasks(await api('GET', '/api/tasks', { query: flags.mine ? { assignee: me, open: 1 } : { status: flags.status, assignee: flags.assignee } }))); break;
    case 'task-new': {
      const t = await api('POST', '/api/tasks', { body: { title: rest.join(' '), assignee: flags.assignee, description: flags.desc, channel: flags.channel, created_by: me } });
      out(`已建立任務 #${t.id}`); break;
    }
    case 'task-set': {
      const t = await api('POST', '/api/tasks/update', { body: { id: Number(rest[0]), status: flags.status, assignee: flags.assignee, note: flags.note, by: me } });
      out(`任務 #${t.id}: ${t.status}, 負責人 ${t.assignee || '(未指派)'}`); break;
    }
    default: out(HELP);
  }
} catch (e) {
  console.error(`錯誤：${e.message}`);
  process.exit(1);
}
