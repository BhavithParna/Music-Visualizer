// Regenerates every LyricRoom icon from icon.html (headless Chromium over CDP).
//   node apps/renderer/tools/icon/make.mjs            writes web icons + deploy/macos icon.icns
//   node apps/renderer/tools/icon/make.mjs <dir>      writes preview PNGs only
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../../..');
const preview = process.argv[2];
const B = process.env.BROWSER || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'].find((p) => { try { execFileSync('test', ['-x', p]); return true; } catch { return false; } });
const work = mkdtempSync(join(tmpdir(), 'lyricroom-icon-'));
const port = 9300 + Math.floor(Math.random() * 500);
const child = spawn(B, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${work}/profile`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => { console.error('timeout'); child.kill('SIGKILL'); process.exit(2); }, 60000);
try {
  let targets;
  for (let i = 0; i < 40; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break; } catch { await sleep(250); } }
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Page.enable');
  await send('Page.navigate', { url: pathToFileURL(join(here, 'icon.html')).href });
  await sleep(800);
  const png = async (size, mode) => {
    const r = await send('Runtime.evaluate', { expression: `render(${size}, '${mode}')`, returnByValue: true });
    return Buffer.from(r.result.result.value.split(',')[1], 'base64');
  };
  if (preview) {
    mkdirSync(preview, { recursive: true });
    for (const [n, s, m] of [['app-1024', 1024, 'app'], ['maskable-512', 512, 'maskable'], ['tiny-64', 64, 'tiny'], ['tiny-32', 32, 'tiny'], ['app-128', 128, 'app']]) writeFileSync(join(preview, `${n}.png`), await png(s, m));
    console.log('previews in', preview);
  } else {
    const pub = join(repo, 'apps/renderer/public');
    writeFileSync(join(pub, 'favicon-32.png'), await png(32, 'tiny'));
    writeFileSync(join(pub, 'icons/icon-192.png'), await png(192, 'app'));
    writeFileSync(join(pub, 'icons/icon-512.png'), await png(512, 'app'));
    writeFileSync(join(pub, 'icons/icon-512-maskable.png'), await png(512, 'maskable'));
    const set = join(work, 'icon.iconset');
    mkdirSync(set);
    for (const s of [16, 32, 128, 256, 512]) {
      writeFileSync(join(set, `icon_${s}x${s}.png`), await png(s, s <= 32 ? 'tiny' : 'app'));
      writeFileSync(join(set, `icon_${s}x${s}@2x.png`), await png(s * 2, s * 2 <= 32 ? 'tiny' : 'app'));
    }
    execFileSync('iconutil', ['-c', 'icns', set, '-o', join(repo, 'deploy/macos/LyricRoom.app/Contents/Resources/icon.icns')]);
    console.log('wrote web icons and icon.icns');
  }
} finally { child.kill('SIGKILL'); try { rmSync(work, { recursive: true, force: true }); } catch {} }
process.exit(0);
