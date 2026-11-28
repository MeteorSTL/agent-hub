// Builds dist/Agent Hub-win32-x64/Agent Hub.exe — double-click to open the hub.
// The packaged app keeps using the hub in this repo (its path is written to app-config.json).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const hubRoot = path.resolve(HERE, '..');
fs.writeFileSync(path.join(HERE, 'app-config.json'), JSON.stringify({ hubRoot, hubUrl: 'http://127.0.0.1:7420' }, null, 2) + '\n');

const [out] = await packager({
  dir: HERE,
  out: path.join(HERE, 'dist'),
  name: 'Agent Hub',
  executableName: 'Agent Hub',
  platform: 'win32',
  arch: 'x64',
  icon: path.join(HERE, 'icon.ico'),
  overwrite: true,
  asar: false,
  prune: true,
  ignore: [/^\/dist($|\/)/, /^\/node_modules($|\/)/, /^\/pack\.js$/, /^\/make-icon\.js$/], // the app has no runtime dependencies
  win32metadata: { CompanyName: 'Agent Hub', ProductName: 'Agent Hub', FileDescription: 'Agent Hub' },
});
console.log(`built: ${path.join(out, 'Agent Hub.exe')}`);
