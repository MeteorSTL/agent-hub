// The tests add members, projects and messages and start workers, so they must never reach a hub with real data:
// they need HUB_URL and HUB_DATA set to a throwaway hub, and refuse the real ones (7420, and the copy on 7430).
// (Without this, `npm test` went to the real hub on 7420 by default and left a test project behind there.)
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = process.env.HUB_URL || '', data = process.env.HUB_DATA || '';
const why = !url ? '沒有設定 HUB_URL'
  : /:(7420|7430)(\/|$)/.test(url) ? `${url} 是正式版或複製版的 hub`
  : !data ? '沒有設定 HUB_DATA'
  : path.resolve(data) === path.join(ROOT, 'data') ? `HUB_DATA 指向真的資料夾 ${path.join(ROOT, 'data')}`
  : null;
if (why) {
  console.error(`✋ 測試沒有執行：${why}。測試只能對拋棄式的測試 hub 跑，例如：\n  HUB_URL=http://127.0.0.1:7499 HUB_DATA=<一個空的暫存資料夾> npm test`);
  process.exit(1);
}
