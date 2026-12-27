#!/usr/bin/env node
/**
 * End-to-end mock flow driven THROUGH THE WEB UI in headless Chrome (DevTools Protocol, no extra deps).
 * Every state change is a click / keystroke / file pick on the real screens; the API is only read for assertions.
 *
 *   node scripts/ui-flow.mjs --base http://127.0.0.1:3200 [--out docs/screenshots/p1-web/flow] [--until 5] [--headful]
 *
 * Flow: rights → 상품 등록 (쿠팡 URL 수동 + 직접 촬영 각도 업로드 → 마스크 업로드·승인 → 캠페인) → 주장·증빙 →
 *       수동 채널 → 새 영상 (시안 3종 → 선택) → 제작 보드 → 검수 (끝까지 재생 → 장면 피드백 미리보기·확정 → 재생성 →
 *       재생 → 승인+예약) → 기능 상태 (게시 어댑터 mock) → 게시 관리 (지금 발행(모의), 수동 링크) → 외부 영상 →
 *       추적 링크 (subId, 공식 링크) → 랜딩 → 성과 (리포트 CSV dry-run → commit).
 * Prints one ✓/✗/– line per step, saves desktop (1440×900) screenshots as NN-name.png, exits 1 if any step failed.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const flag = (k) => { const i = args.indexOf(`--${k}`); if (i < 0) return false; args.splice(i, 1); return true; };
const base = opt('base', 'http://127.0.0.1:3200').replace(/\/$/, '');
const out = resolve(opt('out', 'docs/screenshots/p1-web/flow'));
const email = opt('email', 'e2e-owner@demo.local');
const password = opt('password', 'demo1234');
const chrome = opt('chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const port = Number(opt('port', '9334'));
const until = opt('until', null);
const headful = flag('headful');
mkdirSync(out, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'acs-uiflow-'));
const RUN = Date.now().toString(36);
const RUN_NUM = String(Date.now()).slice(-9);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ tiny PNGs (same generator as e2e-flow.mjs)
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, alpha, seed) {
  const bpp = alpha ? 4 : 3; const rows = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * bpp);
    for (let x = 0; x < w; x++) {
      const o = 1 + x * bpp;
      row[o] = (x * 9 + seed) & 0xff; row[o + 1] = (y * 9 + seed * 7) & 0xff; row[o + 2] = (seed * 13) & 0xff;
      if (alpha) row[o + 3] = (x - w / 2) ** 2 + (y - h / 2) ** 2 < (w / 3) ** 2 ? 255 : 0;
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
const seed = Date.now() % 251;
const file = (name, data) => { const p = join(work, name); writeFileSync(p, data); return p; };
const FILES = {
  front: file(`front-${RUN}.png`, png(64, 64, false, seed)),
  left: file(`left-${RUN}.png`, png(64, 64, false, seed + 1)),
  mask: file(`front-cutout-${RUN}.png`, png(64, 64, true, seed)),
  evidence: file(`test-report-${RUN}.png`, png(32, 32, false, seed + 3)),
};

// ------------------------------------------------------------------ chrome + CDP
const proc = spawn(chrome, [...(headful ? [] : ['--headless=new']), `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'acs-uiflow-profile-'))}`,
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--lang=ko-KR', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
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
const consoleErrors = []; const httpErrors = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); return; }
  if (!m.method) return;
  if (m.method === 'Page.javascriptDialogOpening') { console.log(`    (dialog: ${m.params.message.slice(0, 80)} → accept)`); void send('Page.handleJavaScriptDialog', { accept: true }); }
  if (m.method === 'Runtime.exceptionThrown') consoleErrors.push(m.params.exceptionDetails?.exception?.description?.split('\n')[0] ?? m.params.exceptionDetails?.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200));
  if (m.method === 'Network.responseReceived') { const r = m.params.response; if (r.status >= 400 && r.url.includes('/api/')) httpErrors.push(`${r.status} ${r.url.replace(base, '')}`); }
  for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
});
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
const once = (method, ms = 20000) => Promise.race([new Promise((res) => waiters.push({ method, res })), sleep(ms)]);
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`page: ${r.exceptionDetails.exception?.description?.split('\n')[0] ?? r.exceptionDetails.text}`);
  return r.result?.value;
}
/** Run `fn(ui, ...args)` in the page; `ui` = the helper object injected below. */
const inPage = (fn, ...a) => evaluate(`(async () => { const ui = window.__ui; return (${fn.toString()})(ui, ...${JSON.stringify(a)}); })()`);

// Page-side helpers: find things the way a user sees them (visible text, field labels), set values so React notices.
const PAGE_HELPERS = `window.__ui = (() => {
  const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const visible = (el) => { if (!el || !el.getClientRects().length) return false; const cs = getComputedStyle(el); return cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const text = (el) => norm(el.innerText || el.textContent || el.getAttribute('aria-label') || el.value || '');
  const CLICKABLE = 'button, a, [role=tab], [role=option], [role=radio], summary, label.btn';
  const scope = () => document.querySelector('[role=dialog]') || document;
  // The element nearest to (in DOM ancestry) a container whose text includes \`near\`.
  function nearest(cands, near) {
    if (!near) return cands[0] || null;
    let best = null, bestDepth = 1e9;
    for (const c of cands) {
      let el = c, d = 0;
      while (el && el !== document.body) { if (norm(el.innerText).includes(near)) break; el = el.parentElement; d++; }
      if (el && el !== document.body && d < bestDepth) { best = c; bestDepth = d; }
    }
    return best;
  }
  function clickable(label, opts = {}) {
    const root = opts.global ? document : scope();
    const all = [...root.querySelectorAll(opts.selector || CLICKABLE)].filter(visible);
    const exact = all.filter((e) => text(e) === label);
    const loose = all.filter((e) => text(e).includes(label));
    const pool = exact.length ? exact : loose;
    return nearest(pool, opts.near);
  }
  function field(label, opts = {}) {
    const root = opts.global ? document : scope();
    const labels = [...root.querySelectorAll('label, .field__label, legend')].filter(visible);
    const pick = labels.filter((l) => norm(l.textContent) === label).concat(labels.filter((l) => norm(l.textContent).startsWith(label)), labels.filter((l) => norm(l.textContent).includes(label)));
    const ctrls = [];
    for (const l of pick) {
      const c = (l.htmlFor && document.getElementById(l.htmlFor)) || l.querySelector('input:not([type=hidden]), select, textarea') || l.parentElement?.querySelector('input:not([type=hidden]), select, textarea');
      if (c && !ctrls.includes(c)) ctrls.push(c);
    }
    for (const c of root.querySelectorAll('[aria-label], [placeholder]')) if ((c.getAttribute('aria-label') === label || c.getAttribute('placeholder') === label) && !ctrls.includes(c)) ctrls.push(c);
    return nearest(ctrls.filter((c) => visible(c) || c.type === 'file'), opts.near);
  }
  function setValue(el, v) {
    el.focus?.();
    if (el.tagName === 'SELECT') {
      const opt = [...el.options].find((o) => o.value === v) || [...el.options].find((o) => norm(o.textContent) === v) || [...el.options].find((o) => norm(o.textContent).includes(v));
      if (!opt) throw new Error('no option ' + v + ' in [' + [...el.options].map((o) => norm(o.textContent)).join(' | ') + ']');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, opt.value);
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return norm(opt.textContent);
    }
    if (el.type === 'checkbox' || el.type === 'radio') { if (el.checked !== !!v) el.click(); return el.checked; }
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.blur?.();
    return el.value;
  }
  const enabled = (el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true' && !el.closest('fieldset[disabled]');
  return { norm, visible, text, clickable, field, setValue, enabled, nearest, body: () => norm(document.body.innerText) };
})();`;

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable'); await send('DOM.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_HELPERS });
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, mobile: false, deviceScaleFactor: 1 });
await send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'], origin: base }).catch(() => {});

// ------------------------------------------------------------------ user actions
async function ensureHelpers() { if (!(await evaluate('!!window.__ui'))) await evaluate(PAGE_HELPERS); }
async function go(path) {
  const l = once('Page.loadEventFired');
  await send('Page.navigate', { url: base + path }); await l; await ensureHelpers(); await settle();
}
/** Wait until there is no spinner for a moment (data loaded). */
async function settle(ms = 15000) {
  const end = Date.now() + ms;
  let quiet = 0;
  while (Date.now() < end) {
    const busy = await evaluate(`!!document.querySelector('.loading, .spinner') && [...document.querySelectorAll('.loading')].some((e) => e.getClientRects().length)`).catch(() => true);
    quiet = busy ? 0 : quiet + 1;
    if (quiet >= 2) return;
    await sleep(150);
  }
}
async function waitFor(desc, fn, { timeout = 20000, interval = 250 } = {}) {
  const end = Date.now() + timeout; let last;
  while (Date.now() < end) {
    try { await ensureHelpers(); last = await fn(); if (last) return last; } catch (e) { last = e.message; }
    await sleep(interval);
  }
  throw new Error(`timeout: ${desc}${last && typeof last === 'string' ? ` (${last})` : ''}`);
}
const waitText = (s, timeout = 20000) => waitFor(`text "${s}"`, () => inPage((ui, x) => ui.body().includes(x), s), { timeout });
const waitUrl = (re, timeout = 20000) => waitFor(`url ${re}`, async () => { const p = await evaluate('location.pathname + location.search'); return re.test(p) ? p : null; }, { timeout });
const hasText = (s) => inPage((ui, x) => ui.body().includes(x), s);

/** Click the visible button/link/tab whose text is `label` (exact, else contains), optionally the one nearest to text `near`. Real mouse events. */
async function click(label, opts = {}) {
  const r = await waitFor(`clickable "${label}"${opts.near ? ` near "${opts.near}"` : ''}`, () => inPage((ui, l, o) => {
    const el = ui.clickable(l, o);
    if (!el) return null;
    if (!ui.enabled(el)) return 'disabled';
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const b = el.getBoundingClientRect();
    const x = b.left + b.width / 2, y = b.top + b.height / 2;
    const hit = document.elementFromPoint(x, y);
    window.__clickTarget = el;
    return { x, y, direct: !!hit && (hit === el || el.contains(hit)) };
  }, label, opts).then((v) => (v === 'disabled' ? null : v)), { timeout: opts.timeout ?? 20000 });
  if (r.direct) {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 });
  } else await evaluate('window.__clickTarget.click()');
  await sleep(opts.after ?? 300);
}
/** Type into / choose in the field labelled `label`. */
async function fill(label, value, opts = {}) {
  return waitFor(`field "${label}"`, () => inPage((ui, l, v, o) => { const el = ui.field(l, o); if (!el || !ui.enabled(el)) return null; return ui.setValue(el, v) ?? true; }, label, value, opts), { timeout: opts.timeout ?? 15000 });
}
/** Pick a file in the file input of the button labelled `label` (nearest to `near`), or of the field with that aria-label. */
async function upload(label, path, opts = {}) {
  await waitFor(`file input "${label}"`, () => inPage((ui, l, o) => {
    document.querySelectorAll('[data-uiflow-file]').forEach((e) => e.removeAttribute('data-uiflow-file'));
    let input = ui.field(l, o);
    if (!input || input.type !== 'file') {
      const btn = ui.clickable(l, { ...o, selector: 'label' });
      input = btn?.querySelector('input[type=file]') ?? null;
    }
    if (!input || input.disabled) return null;
    input.setAttribute('data-uiflow-file', '1');
    return true;
  }, label, opts), { timeout: opts.timeout ?? 15000 });
  const { root } = await send('DOM.getDocument', { depth: 0 });
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-uiflow-file]' });
  await send('DOM.setFileInputFiles', { nodeId, files: [path] });
  await sleep(500);
}
let shotNo = 0;
async function shot(name) {
  await sleep(400);
  const fileName = `${String(++shotNo).padStart(2, '0')}-${name}.png`;
  // Grow the viewport to the page height instead of captureBeyondViewport: the latter briefly resizes the page to 1×1,
  // which crosses the mobile breakpoint and remounts screens (e.g. the review player loses its watched state).
  const { cssContentSize: c } = await send('Page.getLayoutMetrics');
  const height = Math.min(Math.max(900, Math.ceil(c.height)), 5000);
  if (height > 900) { await send('Emulation.setDeviceMetricsOverride', { width: 1440, height, mobile: false, deviceScaleFactor: 1 }); await sleep(300); }
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  if (height > 900) await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, mobile: false, deviceScaleFactor: 1 });
  writeFileSync(join(out, fileName), Buffer.from(data, 'base64'));
  shots.push(fileName);
  return fileName;
}
/** Read-only API call through the web proxy (assertions / id discovery only — never a state change). */
const apiGet = (path) => evaluate(`fetch('/api${path}', { headers: { accept: 'application/json' } }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }))`);
const assert = (c, m) => { if (!c) throw new Error(m); };

// ------------------------------------------------------------------ steps
const results = []; const shots = []; const S = {};
let stopped = false;
async function step(name, needs, fn) {
  if (stopped) return;
  const missing = needs.filter((k) => S[k] === undefined || S[k] === null);
  if (missing.length) { results.push({ name, ok: null }); console.log(`– ${name} (skipped: needs ${missing.join(', ')})`); if (until && name.startsWith(until)) stopped = true; return; }
  const t0 = Date.now(); const e0 = httpErrors.length, c0 = consoleErrors.length;
  try {
    const note = await fn();
    results.push({ name, ok: true });
    console.log(`✓ ${name}${note ? ` — ${note}` : ''} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  } catch (e) {
    results.push({ name, ok: false, err: e.message });
    console.log(`✗ ${name} — ${e.message}`.slice(0, 500));
    try { console.log(`    screenshot: ${await shot(`FAIL-${name.split(' ')[0]}`)}`); } catch {}
  }
  if (httpErrors.length > e0) console.log(`    api errors: ${httpErrors.slice(e0).join(', ').slice(0, 400)}`);
  if (consoleErrors.length > c0) console.log(`    console errors: ${consoleErrors.slice(c0).join(' | ').slice(0, 400)}`);
  if (until && name.startsWith(until)) { stopped = true; console.log(`(stopped after ${name}; ${JSON.stringify({ projectId: S.projectId, ownProductId: S.ownProductId })})`); }
}
const kstInput = (d) => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 16);

console.log(`ui-flow against ${base} (run ${RUN}) → ${out}`);

await step('1 login (form)', [], async () => {
  await go('/login');
  await fill('이메일', email); await fill('비밀번호', password);
  await click('로그인');
  await waitUrl(/^\/(?!login)/);
  await settle();
  S.me = (await apiGet('/v1/auth/me')).data ?? true;
  await shot('home');
});

// ---- catalog
await step('2.1 rights record (설정 › 권리) + approve', ['me'], async () => {
  await go('/settings/rights');
  await click('권리 기록 추가');
  S.rightsLabel = `UI 직접 촬영 ${RUN}`;
  await fill('이름', S.rightsLabel);
  await fill('대상', '직접 촬영').catch(() => fill('대상', 'OWN_PHOTO'));
  await fill('상업적 이용 허용', true); await fill('생성형 가공 허용', true);
  await click('등록 (검토 대기)');
  await waitText(S.rightsLabel);
  await click('확인', { near: S.rightsLabel, selector: 'tbody button, li button' });
  await waitFor('rights approved', async () => {
    const r = (await apiGet('/v1/rights')).data?.rights?.find((x) => x.label.startsWith(S.rightsLabel));
    return r?.status === 'APPROVED' ? r : null;
  }).then((r) => { S.rightsId = r.id; });
  await shot('rights-approved');
  return S.rightsId;
});

await step('2.2 상품 등록 · 쿠팡 URL (수동 정보)', ['rightsId'], async () => {
  await go('/products/new');
  await click('쿠팡 URL');
  S.coupangUrl = `https://www.coupang.com/vp/products/${RUN_NUM}?itemId=${RUN_NUM}1&vendorItemId=${RUN_NUM}2`;
  await fill('쿠팡 상품 URL', S.coupangUrl);
  await click('파싱');
  await waitText('파싱됨');
  await waitText('수동 입력으로 진행');
  S.coupangName = `UI 쿠팡 보조배터리 ${RUN}`;
  await fill('상품명', S.coupangName);
  await fill('가격 (원)', '19900');
  await fill('파트너스에서 만든 공식 링크', `https://link.coupang.com/a/ui${RUN}`);
  S.brand = await inPage((ui) => { const el = ui.field('브랜드'); const o = [...el.options].find((x) => x.value); return o ? ui.setValue(el, o.value) : null; });
  assert(S.brand, 'no brand option');
  await fill('상품 권리 기록', S.rightsLabel);
  await fill('상세페이지에서 복사한 문구', '고속 충전을 지원합니다. 최저가 보장! 가볍습니다.');
  await shot('product-coupang-form');
  await click('버전 저장');
  const p = await waitUrl(/^\/products\/[^/?]+\?saved=/);
  S.coupangProductId = decodeURIComponent(p.split('/')[2].split('?')[0]);
  await waitText('정보 출처 수동');
  await shot('product-coupang-detail');
  return S.coupangProductId;
});

await step('2.3 상품 등록 · 직접 촬영 (각도 슬롯 업로드)', ['rightsId'], async () => {
  await go('/products/new');
  await click('직접 촬영');
  S.ownName = `UI 자사 텀블러 ${RUN}`;
  await fill('상품명', S.ownName);
  await fill('상품 출처', '자사 상품');
  await fill('SKU', `UI-SKU-${RUN}`);
  await fill('색상', '블랙');
  await fill('재질·규격', '스테인리스 304 · 500ml');
  await fill('가격 (원, 선택)', '25000');
  await inPage((ui) => { const el = ui.field('브랜드'); const o = [...el.options].find((x) => x.value); return ui.setValue(el, o.value); });
  await fill('촬영 이미지 권리', S.rightsLabel);
  S.claimSentence = `스테인리스 304 소재 ${RUN}`;
  await fill('상품 특징 문구', `${S.claimSentence}.`);
  await upload('업로드', FILES.front, { near: '정면' });
  await waitFor('front photo shown', () => inPage((ui) => !!document.querySelector('img[alt="정면 사진"]')));
  await upload('업로드', FILES.left, { near: '좌측' });
  await waitFor('left photo shown', () => inPage((ui) => !!document.querySelector('img[alt="좌측 사진"]')));
  await shot('product-own-slots');
  await click('버전 저장');
  const p = await waitUrl(/^\/products\/[^/?]+\?saved=/);
  S.ownProductId = decodeURIComponent(p.split('/')[2].split('?')[0]);
  await waitText('마스크를 올리고 승인하세요');
  const d = (await apiGet(`/v1/products/${encodeURIComponent(S.ownProductId)}`)).data;
  S.ownPvId = d.versions[0].id;
  assert(d.versions[0].variants[0].assets.length === 2, `assets=${d.versions[0].variants[0].assets.length}`);
  return `${S.ownProductId} (2 angles)`;
});

await step('2.4 마스크 업로드 + 승인 (상품 상세)', ['ownProductId'], async () => {
  await upload('마스크 업로드', FILES.mask, { near: '정면' });
  await waitText('투명 PNG를 올렸습니다');
  await shot('product-mask-uploaded');
  await click('마스크 승인');
  await waitText('마스크를 승인했습니다');
  await waitText('합성 입력 1장');
  const d = (await apiGet(`/v1/products/${encodeURIComponent(S.ownProductId)}`)).data;
  assert(d.versions[0].variants[0].compositeInputAssetIds.length === 1, 'composite input not set');
  await shot('product-mask-approved');
});

await step('2.5 캠페인 만들기 (상품 상세)', ['ownProductId'], async () => {
  await fill('예산 (원)', '0');
  await click('캠페인 만들기');
  await waitText('캠페인을 만들었습니다');
});

await step('2.6 주장 후보 → 증빙 붙여 주장 → 승인 (주장·증빙)', ['ownProductId', 'claimSentence'], async () => {
  await go('/claims');
  await waitText(S.claimSentence);
  await click('증빙 붙이기', { near: S.claimSentence });
  await waitText('증빙 붙여 주장 만들기');
  await upload('파일 선택', FILES.evidence);
  await waitText(`test-report-${RUN}.png`);
  await shot('claim-evidence-modal');
  await click('주장 만들기 (검토 대기)');
  await waitText('주장을 만들었습니다');
  await click('검토 대기', { selector: '[role=tab]' });
  await click('승인', { near: S.claimSentence, selector: 'tbody button' });
  await waitText('주장을 승인했습니다');
  const c = (await apiGet(`/v1/claims?productVersionId=${encodeURIComponent(S.ownPvId)}`)).data?.claims?.find((x) => x.approvedText.includes(RUN));
  assert(c?.status === 'APPROVED', `claim ${c?.status}`);
  S.claimId = c.id;
  await click('승인', { selector: '[role=tab]' });
  await shot('claims-approved');
});

await step('2.7 수동 채널 추가 (설정 › 채널)', ['me'], async () => {
  await go('/settings/channels');
  await click('수동 채널 추가');
  await fill('플랫폼', 'TIKTOK').catch(() => fill('플랫폼', 'TikTok'));
  S.manualName = `UI 틱톡 ${RUN}`;
  await fill('표시 이름', S.manualName);
  await fill('프로필 URL (선택)', `https://www.tiktok.com/@ui${RUN}`);
  await click('추가', { selector: '[role=dialog] button' });
  await waitText(S.manualName);
  const ch = (await apiGet('/v1/channels')).data.channels.find((c) => c.displayName === S.manualName);
  assert(ch?.publishMode === 'MANUAL', 'manual channel missing');
  S.manualId = ch.id;
  await shot('channels');
});

// ---- create
await step('3.1 새 영상 위저드 → 시안 3종', ['ownPvId', 'claimId'], async () => {
  await go('/new');
  await click('자사', { selector: '[role=radio]' });
  await click('다음');
  await fill('형식', 'PRODUCT_SHOWCASE').catch(async () => inPage((ui) => { const el = ui.field('형식'); return ui.setValue(el, [...el.options].find((o) => o.value).value); }));
  await fill('스타일', 'REALISTIC');
  await click('다음');
  await fill('상품', S.ownName);
  await waitFor('claim checkbox checked', () => inPage((ui, txt) => { const c = ui.field(txt); return !!c?.checked; }, S.claimSentence));
  await fill('제품 표현 방식', 'LOCKED_COMPOSITE');
  await shot('wizard-product');
  await click('다음');
  S.topic = `UI 텀블러 소개 ${RUN}`;
  await fill('주제', S.topic);
  await fill('실행 위치', 'LOCAL_ONLY');
  await fill('길이 (초)', '15');
  await fill('예산 상한 (원)', '0');
  await click('시안 3종 만들기');
  await waitUrl(/^\/new\?group=/);
  await waitFor('3 concepts', () => inPage(() => document.querySelectorAll('article[aria-label^="시안 "]').length === 3));
  await shot('wizard-concepts');
});

await step('3.2 시안 선택 → 제작 시작', ['topic'], async () => {
  await click('이 시안으로 영상 만들기', { near: '시안 A' });
  await waitText('예산 예약하고 생성 시작');
  await click('예산 예약하고 생성 시작');
  const p = await waitUrl(/^\/board\?highlight=/);
  S.projectId = decodeURIComponent(p.split('highlight=')[1]);
  return S.projectId;
});

// ---- board
await step('4 제작 보드 (카드 표시)', ['projectId'], async () => {
  await settle();
  await waitFor('highlighted board card', () => inPage((ui, id) => !!document.querySelector(`#board-card-${CSS.escape(id)}[aria-current="true"] a[href="/library/${id}"]`), S.projectId));
  await shot('board');
  const st = await waitFor('REVIEW_REQUIRED', async () => { const r = (await apiGet(`/v1/projects/${encodeURIComponent(S.projectId)}`)).data; return /REVIEW_REQUIRED|FAILED|BLOCKED|CANCELED/.test(r?.state) ? r.state : null; }, { timeout: 120000, interval: 1000 });
  assert(st === 'REVIEW_REQUIRED', `state ${st}`);
  S.title = (await apiGet(`/v1/review/${encodeURIComponent(S.projectId)}`)).data.project.title;
  await go(`/board?highlight=${encodeURIComponent(S.projectId)}`);
  await waitFor('board card', () => inPage((ui, id) => !!document.querySelector(`a[href="/library/${id}"]`), S.projectId));
  await shot('board-review-ready');
  return `"${S.title}" → 검수 대기`;
});

// ---- review
async function watchToEnd() {
  // A playable render (mock video file / real render) uses the native <video> player: play it muted from the start
  // and let it run to the end (seeking does not count). Otherwise the simulated player's own button.
  const hasVideo = await inPage(() => !!document.querySelector('video[src]'));
  if (hasVideo) {
    await waitFor('video playing', () => inPage(() => { const v = document.querySelector('video[src]'); if (!v) return false; v.muted = true; if (v.paused && !v.ended) v.play().catch(() => {}); return !v.paused || v.ended; }), { timeout: 20000 });
  } else {
    await click('▶ 재생', { selector: 'button' });
  }
  await waitText('✓ 끝까지 재생함', 90000);
}
await step('5.1 검수: 끝까지 재생', ['title'], async () => {
  await go(`/review/${encodeURIComponent(S.projectId)}`);
  await waitText('끝까지 재생해야 검수를 완료할 수 있습니다');
  const d = (await apiGet(`/v1/review/${encodeURIComponent(S.projectId)}`)).data;
  S.render1 = d.render.id; S.render1v = d.render.version;
  await watchToEnd();
  await shot('review-watched');
});

await step('5.2 장면 피드백 미리보기 + 확정', ['render1'], async () => {
  await waitText('피드백');
  await fill('고칠 점', '배경을 조금 더 밝게, 카메라는 천천히 다가가게 해 주세요.');
  await click('미리보기', { selector: 'button' });
  await waitText('재생성 미리보기');
  await shot('review-feedback-preview');
  await click('재생성 요청');
  await waitText('재생성을 요청했습니다');
});

await step('5.3 재생성 → 검수 대기 복귀', ['render1'], async () => {
  await waitFor('new render on screen', async () => {
    const d = (await apiGet(`/v1/review/${encodeURIComponent(S.projectId)}`)).data;
    if (d.project.state !== 'REVIEW_REQUIRED' || d.render?.id === S.render1) return null;
    S.render2v = d.render.version;
    return inPage((ui, v) => ui.body().includes(`v${v}`) && ui.body().includes('검수 대기') && !ui.body().includes('새 버전을 만드는 중'), d.render.version);
  }, { timeout: 120000, interval: 1500 });
  await shot('review-regenerated');
  return `v${S.render1v} → v${S.render2v}`;
});

await step('5.4 재생 후 승인 + 예약 (YouTube + 수동 채널)', ['render2v', 'manualId'], async () => {
  await watchToEnd();
  await fill('끝까지 재생함', true);
  await click('검수 완료', { selector: 'button' });
  await waitText('이 버전의 검수를 완료했습니다');
  await go('/review');
  await waitText('검수 완료');
  await shot('review-completed-list');
  await go(`/review/${encodeURIComponent(S.projectId)}`);
  await waitText('게시 채널');
  const only = (await apiGet(`/v1/review/${encodeURIComponent(S.projectId)}`)).data;
  assert(only.completedReview && !only.approval && !only.publishAuthorized && only.posts.length === 0, 'review triggered publication activity');
  await shot('review-completed');
  // keep exactly one API YouTube channel + the manual channel created above
  const kept = await inPage((ui, manual) => {
    const panel = [...document.querySelectorAll('section, .card')].find((c) => ui.norm(c.innerText).includes('2. 게시 승인') && c.querySelector('input[type=checkbox]'));
    let yt = false; const keep = [];
    for (const l of panel.querySelectorAll('label.check')) {
      const txt = ui.norm(l.innerText); const box = l.querySelector('input');
      if (!/YouTube|TikTok|Instagram|틱톡|인스타|유튜브|기타/.test(txt) || txt.includes('끝까지') || txt.includes('허가')) continue;
      const want = txt.includes(manual) || (!yt && /YouTube|유튜브/.test(txt) && !txt.includes('(수동)'));
      if (want && /YouTube|유튜브/.test(txt) && !txt.includes(manual)) yt = true;
      ui.setValue(box, want);
      if (want) keep.push(txt);
    }
    return keep;
  }, S.manualName);
  assert(kept.length === 2, `channels kept: ${JSON.stringify(kept)}`);
  const at = new Date(Date.now() + 86_400_000); at.setUTCMinutes(0, 0, 0);
  await fill('예약 시각 (KST, API 채널)', kstInput(at));
  await fill('선택한 채널의 공개 게시를 허가합니다', true);
  await shot('review-approve-form');
  await click('게시 승인 및 예약');
  await waitText('게시 승인 완료');
  const d = (await apiGet(`/v1/review/${encodeURIComponent(S.projectId)}`)).data;
  const posts = d.posts.filter((p) => p.state !== 'CANCELED');
  S.ytPost = posts.find((p) => p.platform === 'YOUTUBE')?.id; S.manualPost = posts.find((p) => p.channelId === S.manualId)?.id;
  assert(S.ytPost && posts.find((p) => p.id === S.ytPost).state === 'SCHEDULED', `yt ${JSON.stringify(posts.map((p) => [p.platform, p.state]))}`);
  assert(S.manualPost && posts.find((p) => p.id === S.manualPost).state === 'MANUAL_PENDING', 'manual post not pending');
  await shot('review-approved');
  return kept.join(' + ');
});

// ---- publish
await step('6.1 기능 상태: 게시 어댑터 → 모의', ['me'], async () => {
  await go('/settings/features');
  const cur = await inPage((ui) => ui.field('게시 어댑터')?.value);
  if (cur !== 'mock') {
    await fill('게시 어댑터', 'mock');
    await waitFor('adapter saved', async () => (await apiGet('/v1/platform/settings')).data?.flags?.publishing?.adapter === 'mock' || (await apiGet('/v1/platform/settings')).data?.publishing?.adapter === 'mock');
  }
  await shot('features-mock');
  return cur === 'mock' ? 'already mock' : `${cur} → mock`;
});

await step('6.2 게시 관리: 지금 발행(모의) — YouTube', ['ytPost'], async () => {
  await go('/publish');
  await waitText('모의 게시 어댑터가 켜져 있습니다');
  await shot('publish-calendar');
  await click('예약', { selector: '[role=tab]' });
  await waitText(S.title);
  await click('지금 발행(모의)', { near: S.title });
  await waitText('모의 발행이 끝났습니다');
  const p = (await apiGet(`/v1/posts?projectId=${encodeURIComponent(S.projectId)}`)).data.posts.find((x) => x.id === S.ytPost);
  assert(p.state === 'PUBLISHED', `yt post ${p.state}`);
  await click('게시됨', { selector: '[role=tab]' });
  await shot('publish-published');
});

await step('6.3 게시 관리: 수동 링크 등록', ['manualPost'], async () => {
  await click('수동 대기', { selector: '[role=tab]' });
  await waitText(S.title);
  await click('링크 등록', { near: S.title });
  await waitText('링크 등록 · ');
  await fill('게시물 URL', `https://www.tiktok.com/@ui${RUN}/video/7${RUN_NUM}`);
  await shot('publish-manual-link');
  await click('등록', { selector: '[role=dialog] button' });
  await waitText('링크를 등록했습니다');
  const p = (await apiGet(`/v1/posts?projectId=${encodeURIComponent(S.projectId)}`)).data.posts.find((x) => x.id === S.manualPost);
  assert(p.state === 'PUBLISHED', `manual post ${p.state}`);
});

await step('6.4 외부 영상 추가 (라이브러리)', ['me'], async () => {
  await go('/library');
  await click('외부 영상 추가');
  S.extTitle = `UI 외부 영상 ${RUN}`;
  await fill('제목', S.extTitle);
  await fill('게시물 URL', `https://www.youtube.com/shorts/ui${RUN}`);
  await shot('library-external-modal');
  await click('등록', { selector: '[role=dialog] button' });
  await waitUrl(/^\/library\/[^/]+$/);
  await waitText(S.extTitle);
  await shot('library-external-detail');
});

// ---- growth
await step('7.1 추적 링크: subId 확인 + 공식 링크 입력', ['title'], async () => {
  await go('/tracking');
  await waitText(S.title);
  const links = (await apiGet(`/v1/tracking-links?projectId=${encodeURIComponent(S.projectId)}`)).data.links.filter((l) => l.projectId === S.projectId);
  const yt = links.find((l) => l.platform === 'YOUTUBE' && l.placement === 'profile') ?? links[0];
  assert(yt?.subId, `no subId (${links.length} links)`);
  S.subId = yt.subId;
  assert(await hasText(S.subId), 'subId not shown on /tracking');
  await click('링크·상태', { near: S.subId });
  await fill('공식 제휴 링크 (https)', `https://link.coupang.com/a/ui${RUN}`);
  await click('저장', { selector: '[role=dialog] button' });
  await waitFor('official url saved', async () => (await apiGet(`/v1/tracking-links?projectId=${encodeURIComponent(S.projectId)}`)).data.links.find((l) => l.id === yt.id)?.officialUrl);
  await waitText(`https://link.coupang.com/a/ui${RUN}`);
  await shot('tracking-links');
  return `${links.length} links · subId ${S.subId}`;
});

await step('7.2 랜딩 탭: 페이지 저장 + 파트너스 등록 확인 + 공개', ['subId'], async () => {
  await click('랜딩 페이지', { selector: '[role=tab]' });
  await waitText('공개 상태');
  S.handle = `ui-${RUN}`.slice(0, 30);
  await fill('주소 (handle)', S.handle);
  await fill('제목', `UI 추천 상품 ${RUN}`);
  await click(await hasText('랜딩 페이지 만들기') ? '랜딩 페이지 만들기' : '저장', { selector: 'button' });
  await waitFor('handle saved', async () => (await apiGet('/v1/landing-page')).data?.page?.handle === S.handle);
  await fill('파트너스에 등록한 랜딩 주소', `https://example.test/l/${S.handle}`);
  await click('파트너스 등록을 확인했습니다 (지금 시각 기록)');
  await waitFor('registered', async () => (await apiGet('/v1/landing-page')).data?.activity?.registeredAt);
  if (await hasText('공개 켜기')) await click('공개 켜기');
  await waitFor('public', async () => (await apiGet('/v1/landing-page')).data?.public === true);
  await settle();
  await shot('tracking-landing');
  const pub = await evaluate(`fetch('/api/v1/public/landing/${S.handle}?src=yt').then((r) => r.status)`);
  assert(pub === 200, `public landing ${pub}`);
  await go(`/l/${S.handle}?src=yt`);
  await shot('landing-public');
  return `/l/${S.handle} public`;
});

await step('7.3 성과: 리포트 CSV dry-run → commit', ['subId'], async () => {
  const day = new Date().toISOString().slice(0, 10);
  const csv = `date,orderId,productId,productName,subId,quantity,gmv,commission,status\n${day},UI-${RUN}-1,${RUN_NUM},UI 텀블러,${S.subId},1,25000,750,주문\n${day},UI-${RUN}-2,${RUN_NUM},UI 텀블러,unknown_sub_${RUN},1,10000,300,주문\n`;
  const csvPath = file(`partners-report-${RUN}.csv`, csv);
  await go('/performance');
  await upload('리포트 CSV 파일', csvPath);
  await waitText('검사 결과 (아직 반영 안 됨)');
  assert(await hasText('서브ID 일치 1 / 불일치 1'), 'dry-run match counts');
  await shot('performance-dry-run');
  await click('반영 (commit)');
  await waitText('반영 완료');
  await settle();
  const v = (await apiGet('/v1/performance/videos')).data.rows.find((r) => r.projectId === S.projectId);
  const yt = v?.platforms.find((c) => c.platform === 'YOUTUBE');
  assert(yt?.pendingKrw === 750, `yt pendingKrw=${yt?.pendingKrw}`);
  await shot('performance-committed');
  return 'pending ₩750 attributed to the YouTube post';
});

// ------------------------------------------------------------------ done
ws.close(); proc.kill();
const failed = results.filter((r) => r.ok === false).length;
const skipped = results.filter((r) => r.ok === null).length;
console.log(`\n${results.length - failed - skipped} passed, ${failed} failed, ${skipped} skipped · screenshots ${shots.length} in ${out}`);
process.exitCode = failed ? 1 : 0;
