#!/usr/bin/env node
/**
 * Narrated explainer (ENTERTAINMENT × WHAT_IF) driven THROUGH THE WEB UI in headless Chrome (DevTools Protocol, no deps):
 * login → 새 영상 (엔터 → 만약에 → 브리프 JSON 붙여넣기 → 시안 → 선택) → 제작 보드 → REVIEW_REQUIRED → 검수 화면에서
 * 렌더를 끝까지 재생, 대사·출처 카드 확인. Never approves or publishes. Same CDP helpers as scripts/ui-flow.mjs.
 *
 *   node scripts/explainer-flow.mjs --base http://127.0.0.1:3110 [--brief project.examples.json#entertainment_explainer]
 *     [--out .data/explainer-flow] [--wait-min 120] [--email operator@demo.local]
 *
 * Inbox mode (topic inbox → claim with sources → project): 주제 인박스 → 각도 승인 → (선택) 출처가 뒷받침하지 않는 제작
 * 요청이 거부되는지 → 출처·발췌를 붙인 제작 요청 → 제작 보드 → REVIEW_REQUIRED → 검수 재생.
 *
 *   node scripts/explainer-flow.mjs --base http://127.0.0.1:3210 --inbox 호랑이 --angle "호랑이 눈, 무엇이 달라?"
 *     --claim .data/inbox-run/claim-tiger.json [--unbacked .data/inbox-run/claim-tiger-unbacked.json]
 * Use --auto to test automatic preparation from approval and exit before media. Use --hold CODE to expect a hold.
 * Use --flow-prepare --duration 30 to stop at the Flow image registration screen. Resume the same project through
 * the upload form with --flow-project ID --flow-files manifest.json (global rightsId, scenes by id with file/sourceRef).
 * This harness automates only the local studio UI. Flow images are prepared separately in the standard Flow UI.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const flag = (k) => { const i = args.indexOf(`--${k}`); if (i < 0) return false; args.splice(i, 1); return true; };
const base = opt('base', 'http://127.0.0.1:3110').replace(/\/$/, '');
const out = resolve(opt('out', '.data/explainer-flow'));
const email = opt('email', 'operator@demo.local');
const password = opt('password', 'demo1234');
const chrome = opt('chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const port = Number(opt('port', '9335'));
const waitMin = Number(opt('wait-min', '120'));
const [briefFile, briefKey] = opt('brief', 'project.examples.json#entertainment_explainer').split('#');
const inboxLabel = opt('inbox', null);
const angleTitle = opt('angle', null);
const claimFile = opt('claim', null);
const unbackedFile = opt('unbacked', null);
const automatic = flag('auto');
const flowPrepare = flag('flow-prepare');
const flowFiles = opt('flow-files', null);
const flowProject = opt('flow-project', null);
const retryFlow = flag('flow-retry');
const duration = opt('duration', null);
const flowMode = flowPrepare || flowFiles;
const expectedHold = opt('hold', null);
const until = automatic ? '2 ' : flowPrepare ? '3a ' : null;
const headful = flag('headful');
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const brief = inboxLabel ? null : (() => { const j = JSON.parse(readFileSync(resolve(briefFile), 'utf8')); return briefKey ? j[briefKey].input.topicBrief : j; })();
const t0all = Date.now();

// ------------------------------------------------------------------ chrome + CDP
const profileDir = mkdtempSync(join(tmpdir(), 'acs-explainer-flow-profile-'));
const proc = spawn(chrome, [...(headful ? [] : ['--headless=new']), `--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`,
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--lang=ko-KR', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
proc.once('exit', () => rmSync(profileDir, { recursive: true, force: true, maxRetries: 2 }));
async function target() {
  for (let i = 0; i < 50; i++) {
    try { const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); const p = l.find((t) => t.type === 'page'); if (p) return p; } catch {}
    await sleep(200);
  }
  proc.kill();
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
  // DOM click: synthetic CDP mouse events stopped reaching React in headless Chrome after a dev-server restart
  // (2026-12-14), while element.click() always works; the click target is still the visible element found above.
  await evaluate('window.__clickTarget.click()');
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

console.log(`explainer-flow against ${base} → ${out}`);
await step('1 login', [], async () => {
  await go('/login');
  await fill('이메일', email); await fill('비밀번호', password);
  await click('로그인');
  await waitUrl(/^\/(?!login)/);
  S.me = true;
});

if (inboxLabel) {
  const pasteClaim = async (file) => {
    if (!(await inPage(() => !!document.querySelector('[role=dialog] details[open]')))) await click('JSON으로 붙여넣기', { selector: 'summary' });
    await fill('제작 요청 JSON 붙여넣기', readFileSync(resolve(file), 'utf8'));
    await click('JSON 적용');
  };
  await step('2 주제 인박스: 각도 승인', ['me'], async () => {
    await go('/topics');
    await waitText(inboxLabel);
    await shot('inbox');
    await click('이 각도로 승인', { near: angleTitle ?? inboxLabel });
    await click('승인', { selector: '[role=dialog] button' });
    if (automatic) {
      const handoff = await waitFor('approved topic hand-off', async () => {
        const { data } = await apiGet('/v1/topics');
        const candidate = data?.items?.find((it) => it.label === inboxLabel);
        if (candidate?.state !== 'APPROVED') return null;
        const { data: result } = await apiGet('/v1/topic-briefs');
        const row = result?.briefs?.find((b) => b.candidateId === candidate.id);
        return row?.projectId || row?.automationIssue ? row : null;
      }, { timeout: waitMin * 60_000, interval: 1_000 });
      if (expectedHold) {
        assert(handoff.automationIssue === expectedHold && !handoff.projectId, JSON.stringify(handoff));
        await waitText(expectedHold);
      } else {
        assert(handoff.handoffState === 'CONSUMED' && handoff.projectId, JSON.stringify(handoff));
        await waitText('제작 보드에서 보기');
        S.projectId = handoff.projectId;
        writeFileSync(join(out, 'project-id.txt'), S.projectId);
      }
      writeFileSync(join(out, 'handoff.json'), JSON.stringify(handoff, null, 2));
      await shot('inbox-approved');
      return expectedHold ?? S.projectId;
    }
    await waitText('출처 붙여 설명형으로 제작');
    await shot('inbox-approved');
    S.approved = true;
  });
  await step('3 출처 붙여 제작 요청 → 제작 시작', ['approved'], async () => {
    await click('출처 붙여 설명형으로 제작');
    await waitText('출처 확인 후 제작 시작');
    await shot('claim-sheet');
    let refused = null;
    if (unbackedFile) {
      await pasteClaim(unbackedFile);
      await click('출처 확인 후 제작 시작');
      await waitText('아무것도 만들지 않았습니다');
      refused = await inPage(() => [...document.querySelectorAll('[role=dialog] li')].map((x) => x.innerText).join(' | '));
      await shot('claim-refused');
    }
    await pasteClaim(claimFile);
    await shot('claim-filled');
    await click('출처 확인 후 제작 시작');
    const p = await waitUrl(/^\/board\?highlight=/, 60000);
    S.projectId = decodeURIComponent(p.split('highlight=')[1]);
    S.startedAt = Date.now();
    writeFileSync(join(out, 'project-id.txt'), S.projectId);
    return `${S.projectId}${refused ? ` (refused first: ${refused})` : ''}`;
  });
}

if (!inboxLabel && !flowProject) await step('2 새 영상: 엔터 × 만약에 + 브리프', ['me'], async () => {
  await go('/new');
  // Right after a dev-server start the first click can land before hydration: click until the radio is checked.
  await waitFor('purpose selected', async () => {
    if (await inPage(() => !!document.querySelector('[role=radio][aria-checked="true"]'))) return true;
    await click('엔터', { selector: '[role=radio]', after: 700 }).catch(() => {});
    // Fallback when the synthetic mouse event did not reach React (seen once after a dev-server restart).
    await inPage(() => { const e = [...document.querySelectorAll('[role=radio]')].find((x) => x.innerText.includes('엔터')); if (e && e.getAttribute('aria-checked') !== 'true') e.click(); });
    return false;
  }, { timeout: 30000, interval: 500 });
  await click('다음');
  await fill('형식', 'WHAT_IF');
  await fill('스타일', 'ANIMATION_2D');
  await click('다음');
  await fill('브리프 JSON 붙여넣기 (선택)', JSON.stringify(brief));
  await click('JSON 불러오기');
  await waitFor('brief loaded', () => inPage((ui, title) => ui.field('제목')?.value === title, brief.title));
  await shot('wizard-brief');
  await click('다음');
  await fill('실행 위치', 'LOCAL_ONLY');
  await fill('예산 상한 (원)', '0');
  if (flowMode) await fill('키프레임 출처', 'MANUAL_UPLOAD');
  if (duration) await fill('길이 (초)', duration);
  await shot('wizard-run');
  await click('시안 3종 만들기');
  await waitUrl(/^\/new\?group=/);
  await waitFor('concepts', () => inPage(() => document.querySelectorAll('article[aria-label^="시안 "]').length === 3));
  await shot('wizard-concepts');
  S.concepts = true;
});

if (!inboxLabel && !flowProject) await step('3 시안 선택 → 제작 시작', ['concepts'], async () => {
  await click('이 시안으로 영상 만들기', { near: '시안 A' });
  await waitText('예산 예약하고 생성 시작');
  await click('예산 예약하고 생성 시작');
  const p = await waitUrl(/^\/board\?highlight=/);
  S.projectId = decodeURIComponent(p.split('highlight=')[1]);
  S.startedAt = Date.now();
  writeFileSync(join(out, 'project-id.txt'), S.projectId);
  return S.projectId;
});

if (flowProject) { S.projectId = flowProject; S.startedAt = Date.now(); }
if (retryFlow) await step('3r Flow 제작 다시 시도', ['projectId'], async () => {
  await go(`/library/${encodeURIComponent(S.projectId)}/keyframes`);
  await waitText('제작 다시 시도');
  await shot('flow-retry');
  await click('제작 다시 시도');
});
if (flowMode) await step('3a Flow 이미지 등록 대기', ['projectId'], async () => {
  const path = `/v1/projects/${encodeURIComponent(S.projectId)}`;
  const pending = await waitFor('Flow keyframe wait', async () => {
    const r = (await apiGet(path)).data;
    if (/FAILED|BLOCKED|CANCELED/.test(r?.state)) return r;
    return r?.flowKeyframes?.progress?.waiting ? r : null;
  }, { timeout: waitMin * 60_000, interval: 3000 });
  writeFileSync(join(out, 'flow-project.json'), JSON.stringify(pending, null, 2));
  assert(pending.flowKeyframes?.progress?.waiting, JSON.stringify(pending.stateReasons));
  await go(`/board?highlight=${encodeURIComponent(S.projectId)}`);
  await click('Flow 키프레임 등록', { near: pending.summary.title });
  await waitUrl(/\/keyframes$/);
  await waitText('프롬프트 복사');
  await shot('flow-waiting');
  S.flowWaiting = true;
  return `${pending.flowKeyframes.scenes.length} scenes`;
});

if (flowFiles) await step('3b Flow 이미지 등록 및 생성 재개', ['flowWaiting'], async () => {
  const filePath = resolve(flowFiles);
  const config = JSON.parse(readFileSync(filePath, 'utf8'));
  const path = `/v1/projects/${encodeURIComponent(S.projectId)}`;
  const original = (await apiGet(path)).data;
  for (const shot of original.flowKeyframes.scenes) {
    const asset = config.scenes[shot.sceneId];
    assert(asset, `missing ${shot.sceneId}`);
    const near = `${shot.sceneId} ·`;
    await fill('Flow 생성 URL 또는 원본 이미지 ID', asset.sourceRef, { near });
    await fill('승인된 이미지 권리', asset.rightsId ?? config.rightsId, { near });
    await upload('Flow 원본 파일', resolve(filePath, '..', asset.file), { near });
    await click(shot.registration ? '이미지 교체' : '이미지 등록', { near });
    await waitFor(`registration ${shot.sceneId}`, async () => {
      const r = (await apiGet(path)).data?.flowKeyframes?.scenes.find((s) => s.sceneId === shot.sceneId)?.registration;
      return r?.sourceRef === asset.sourceRef ? r : null;
    });
  }
  const after = (await apiGet(path)).data;
  writeFileSync(join(out, 'flow-registered.json'), JSON.stringify(after.flowKeyframes, null, 2));
  await shot('flow-registered');
  await click('등록 완료 및 영상 생성');
  await waitFor('Flow registration completion', async () => !(await apiGet(path)).data?.flowKeyframes?.progress?.waiting);
  S.flowSubmitted = true;
});

await step('4 REVIEW_REQUIRED 대기', flowFiles ? ['projectId', 'flowSubmitted'] : ['projectId'], async () => {
  await shot('board');
  let lastState = '';
  const st = await waitFor('REVIEW_REQUIRED', async () => {
    const r = (await apiGet(`/v1/projects/${encodeURIComponent(S.projectId)}`)).data;
    if (r?.state && r.state !== lastState) { lastState = r.state; console.log(`    ${((Date.now() - S.startedAt) / 1000).toFixed(0)}s ${r.state}`); }
    return /REVIEW_REQUIRED|FAILED|BLOCKED|CANCELED/.test(r?.state) ? `${r.state} ${JSON.stringify(r.stateReasons ?? [])}` : null;
  }, { timeout: waitMin * 60_000, interval: 5000 });
  assert(st.startsWith('REVIEW_REQUIRED'), `state ${st}`);
  S.ready = true;
  return `${((Date.now() - S.startedAt) / 1000).toFixed(0)}s`;
});

await step('5 검수: 끝까지 재생 + 대사·출처', ['ready'], async () => {
  await go(`/review/${encodeURIComponent(S.projectId)}`);
  await waitText('대사와 출처');
  const d = (await apiGet(`/v1/review/${encodeURIComponent(S.projectId)}`)).data;
  writeFileSync(join(out, 'review.json'), JSON.stringify(d, null, 2));
  assert(d.render?.playable, 'render not playable');
  await waitFor('video playing', () => inPage(() => { const v = document.querySelector('video[src]'); if (!v) return false; v.muted = true; if (v.paused && !v.ended) v.play().catch(() => {}); return !v.paused || v.ended; }), { timeout: 20000 });
  await shot('review-playing');
  await waitText('✓ 끝까지 재생함', 90000);
  await shot('review-watched');
  return `render ${d.render.id} v${d.render.version} ${d.render.bytes} bytes`;
});

ws.close(); proc.kill();
const failed = results.filter((r) => r.ok === false).length;
console.log(`\n${results.length - failed} passed, ${failed} failed · ${((Date.now() - t0all) / 1000).toFixed(0)}s · screenshots in ${out}`);
process.exitCode = failed ? 1 : 0;
