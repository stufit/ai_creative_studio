#!/usr/bin/env node
/**
 * Headless screenshots of the platform web screens (desktop + mobile) via the Chrome DevTools Protocol.
 * No extra dependencies: launches the locally installed Chrome, logs in through the web app's /api proxy and
 * captures each route.
 *
 *   node scripts/screenshots.mjs --base http://127.0.0.1:3200 --out docs/screenshots/p1-web \
 *     --email owner@demo.local --password demo1234 /board /review ...
 *   Route syntax: "/path" or "name=/path" (file name), "name=/path#js" runs js (await-able) before the shot.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const base = opt('base', 'http://127.0.0.1:3200');
const out = opt('out', 'docs/screenshots/p1-web');
const email = opt('email', 'owner@demo.local');
const password = opt('password', 'demo1234');
const chrome = opt('chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const port = Number(opt('port', '9333'));
const routes = args;
mkdirSync(out, { recursive: true });

const proc = spawn(chrome, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'acs-shot-'))}`, '--no-first-run', '--hide-scrollbars', '--lang=ko-KR', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function target() {
  for (let i = 0; i < 50; i++) {
    try { const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); const p = l.find((t) => t.type === 'page'); if (p) return p; } catch {}
    await sleep(200);
  }
  throw new Error('chrome did not start');
}

const t = await target();
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0; const pending = new Map(); const waiters = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); }
  else if (m.method) for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
});
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
const once = (method, ms = 15000) => Promise.race([new Promise((res) => waiters.push({ method, res })), sleep(ms)]);
const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value;

await send('Page.enable'); await send('Runtime.enable');
const go = async (url) => { const l = once('Page.loadEventFired'); await send('Page.navigate', { url }); await l; await sleep(1200); };

await go(`${base}/login`);
const login = await evaluate(`fetch('/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(${JSON.stringify({ email, password })})}).then(r=>r.status)`);
if (login !== 200) { console.error('login failed', login); process.exitCode = 1; }

const viewports = { desktop: { width: 1440, height: 900, mobile: false, deviceScaleFactor: 1 }, mobile: { width: 390, height: 844, mobile: true, deviceScaleFactor: 2 } };
for (const [vp, m] of Object.entries(viewports)) {
  await send('Emulation.setDeviceMetricsOverride', m);
  for (const r of routes) {
    const eq = r.indexOf('='); const name = eq > 0 && !r.startsWith('/') ? r.slice(0, eq) : null; let path = eq > 0 && name ? r.slice(eq + 1) : r;
    let js = null; const h = path.indexOf('#js:'); if (h >= 0) { js = path.slice(h + 4); path = path.slice(0, h); }
    await go(base + path);
    if (js) { await evaluate(`(async()=>{${js}})()`); await sleep(1500); }
    const file = join(out, `${name ?? (path.replace(/^\//, '').replace(/[/?=&]+/g, '-') || 'home')}-${vp}.png`);
    const { cssContentSize: c } = await send('Page.getLayoutMetrics');
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: m.width, height: Math.min(Math.ceil(c.height), 6000), scale: 1 } });
    writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(file, await evaluate('location.pathname'));
  }
}
ws.close(); proc.kill();
