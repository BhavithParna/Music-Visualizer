// Run the looping fixture headless and report the in-page frame meter.
//   node apps/renderer/tools/perf.mjs <baseUrl> <w>x<h> <seconds> [extra query]
// Env: BROWSER, HEADED=1 (visible window: real vsync/compositor), DPR.
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const [base, size = '1600x900', secs = '20', extra = ''] = process.argv.slice(2);
const [w, h] = size.split('x').map(Number);
const B = process.env.BROWSER || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const port = 9600 + Math.floor(Math.random() * 300);
const prof = process.env.PROFILE || join(tmpdir(), 'lrperf-profile');
const args = [`--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, `--window-size=${w},${h}`,
  '--hide-scrollbars', '--no-first-run', '--enable-gpu', '--ignore-gpu-blocklist',
  '--autoplay-policy=no-user-gesture-required', 'about:blank'];
if (!process.env.HEADED) args.unshift('--headless=new');
const child = spawn(B, args, { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => { child.kill('SIGKILL'); process.exit(2); }, (Number(secs) + 60) * 1000);
let targets;
for (let i = 0; i < 40; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break; } catch { await sleep(250); } }
// Open our own tab: a fresh profile can have background tabs (welcome pages) we must not measure.
const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
for (const t of targets.filter((x) => x.type === 'page')) await fetch(`http://127.0.0.1:${port}/json/close/${t.id}`);
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: Number(process.env.DPR || 1), mobile: false });
await send('Performance.enable');
await send('Page.navigate', { url: `${base}?fixture=1${extra ? `&${extra}` : ''}` });
// The override is sometimes dropped by the navigation: verify and re-apply until it holds
// (the app re-sizes its canvas on 'resize').
let vp;
for (let k = 0; k < 8; k += 1) {
  await sleep(1000);
  vp = await send('Runtime.evaluate', { expression: 'JSON.stringify([innerWidth, innerHeight, devicePixelRatio])', returnByValue: true });
  if (JSON.parse(vp.result.result.value)[0] === w) break;
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: Number(process.env.DPR || 1), mobile: false, screenWidth: w, screenHeight: h });
}
await sleep(2500);
console.error('viewport', vp.result.result.value);
await send('Runtime.evaluate', { expression: 'window.__lyricroomPerfReset()' });
const m0 = (await send('Performance.getMetrics')).result.metrics;
await sleep(Number(secs) * 1000);
const m1 = (await send('Performance.getMetrics')).result.metrics;
const r = await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__lyricroomPerf())', returnByValue: true });
const get = (ms, n) => ms.find((x) => x.name === n)?.value ?? 0;
const d = (n) => get(m1, n) - get(m0, n);
const out = JSON.parse(r.result.result.value);
const frames = out.frames || 1;
out.cdp = {
  taskMsPerFrame: (d('TaskDuration') * 1000) / frames,
  scriptMsPerFrame: (d('ScriptDuration') * 1000) / frames,
  layoutsPerFrame: d('LayoutCount') / frames,
  styleRecalcsPerFrame: d('RecalcStyleCount') / frames,
  layoutMsPerFrame: (d('LayoutDuration') * 1000) / frames,
  styleMsPerFrame: (d('RecalcStyleDuration') * 1000) / frames,
  jsHeapUsedMB: get(m1, 'JSHeapUsedSize') / 1048576,
};
console.log(JSON.stringify(out, null, 1));
child.kill('SIGKILL');
process.exit(0);
