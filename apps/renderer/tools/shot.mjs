// Pinned-frame screenshots of the renderer through headless Brave/Chrome over CDP.
//
//   node apps/renderer/tools/shot.mjs <outdir> <baseUrl> <w>x<h> t1,t2,...
//
// Each t is captured from `?fixture=1&t=<ms>` (the frame is a pure function of t,
// so it is exact and repeatable). `live` captures the base URL as is.
// Env: SETTLE=ms wait before capture (default 3500), DPR=device scale factor,
//      EXTRA=extra query string (e.g. "orient=portrait&dev=1"),
//      VARIANTS=path to a JSON list of {name, query} -- every t is captured for
//        every variant (one browser session) as <outdir>/<name>_t<t>.png. Use it to
//        compare tracks: query "art=<encoded url>&seed=<encoded album|artist|title>".
//      BROWSER=path to a Chromium-family binary.
// Console errors and exceptions from the page are printed.
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';

const [outdir, base, size = '1600x900', ts = '7200'] = process.argv.slice(2);
if (!outdir || !base) {
  console.error('usage: shot.mjs <outdir> <baseUrl> <w>x<h> t1,t2,...');
  process.exit(1);
}
const [w, h] = size.split('x').map(Number);
const dpr = Number(process.env.DPR || 1);
const extra = process.env.EXTRA ? `&${process.env.EXTRA}` : '';
const B = process.env.BROWSER || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const port = 9300 + Math.floor(Math.random() * 500);
mkdirSync(outdir, { recursive: true });
const child = spawn(B, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${outdir}/.profile`,
  `--window-size=${w},${h}`, '--hide-scrollbars', '--no-first-run', '--enable-gpu', '--ignore-gpu-blocklist',
  '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kill = () => { try { child.kill('SIGKILL'); } catch {} };
const variants = process.env.VARIANTS
  ? JSON.parse(readFileSync(process.env.VARIANTS, 'utf8'))
  : [{ name: '', query: '' }];
const shots = variants.length * ts.split(',').length;
setTimeout(() => { console.error('overall timeout'); kill(); process.exit(2); }, Number(process.env.TIMEOUT || 60000 + shots * 30000));
try {
  for (let i = 0; i < 40; i++) { try { await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); break; } catch { await sleep(250); } }
  // One fresh tab per capture: a long run of navigations in one tab piles up GPU
  // resources and headless Chromium eventually stops answering.
  const capture = async (url, file) => {
    const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((r) => (ws.onopen = r));
    let id = 0; const pend = new Map();
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); return; }
      if (d.method === 'Runtime.exceptionThrown') console.error('EXC', d.params.exceptionDetails?.exception?.description ?? d.params.exceptionDetails?.text);
      if (d.method === 'Runtime.consoleAPICalled' && (d.params.type === 'error' || d.params.type === 'warning')) {
        console.error('CONSOLE', d.params.type, d.params.args.map((a) => a.value ?? a.description).join(' '));
      }
    };
    const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
    try {
      await send('Page.enable');
      await send('Runtime.enable');
      await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile: false });
      // A navigation that never answers must not hang the run.
      await Promise.race([send('Page.navigate', { url }), sleep(15000)]);
      await sleep(Number(process.env.SETTLE || 3500));
      const r = await Promise.race([send('Page.captureScreenshot', { format: 'png' }), sleep(20000).then(() => ({}))]);
      if (!r.result) { console.error('capture failed', file); return; }
      writeFileSync(file, Buffer.from(r.result.data, 'base64'));
      console.log('wrote', file);
    } finally {
      ws.close();
      await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`).catch(() => {});
    }
  };
  for (const v of variants) {
    for (const t of ts.split(',')) {
      const q = `${extra}${v.query ? `&${v.query}` : ''}`;
      const url = t === 'live' ? base : `${base}${base.includes('?') ? '&' : '?'}fixture=1&t=${t}${q}`;
      await capture(url, `${outdir}/${v.name ? `${v.name}_` : ''}t${t}.png`);
    }
  }
} finally { kill(); }
process.exit(0);
