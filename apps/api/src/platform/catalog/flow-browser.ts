import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const id = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const project = new RegExp(`^https://flow\\.google\\.com/project/${id}$`, 'i');
const imageId = new RegExp(`^${id}$`, 'i');
export const flowProjectUrl = (value: unknown): value is string => typeof value === 'string' && project.test(value);

export class FlowHold extends Error {}

export type BrowserCommand = (args: string[], url: string) => Promise<Record<string, unknown>>;

/** The local Orca browser owns the signed-in tab. The app only sends UI commands with an exact origin and page guard. */
export function orcaFlowCommands(executable: string, page: string): BrowserCommand {
  return async (args, url) => {
    try {
      const { PATH, HOME, USER, TMPDIR } = process.env;
      const invoke = async (action: string[], guard: string[] = []) => {
        const { stdout } = await run(executable, ['browser', ...action, '--page', page, ...guard, '--environment', 'local', '--json'], {
          timeout: args[0] === 'download' ? 60_000 : 20_000, maxBuffer: 2 * 1024 * 1024,
          env: { PATH, HOME, USER, TMPDIR },
        });
        const response = JSON.parse(stdout);
        if (!response.ok || !response.result) throw new Error();
        return response.result;
      };
      if (args[0] === 'snapshot') {
        // Orca guards mutations with --expect-url. For snapshots, verify both the tab URL and the returned location.
        const tab = await invoke(['tab', 'show']);
        if (tab.tab?.url !== url) throw new Error();
        const state = await invoke(args);
        if (state.origin !== url) throw new Error();
        return state;
      }
      if (args[0] === 'location') {
        const state = await invoke(['tab', 'show']);
        return { url: state.tab?.url };
      }
      return await invoke(args, ['--expect-url', url]);
    } catch {
      throw new FlowHold('FLOW_TAB_UNAVAILABLE');
    }
  };
}

function control(snapshot: string, role: string, names: readonly string[], extra?: RegExp): string {
  const matches = snapshot.split('\n').flatMap((line) => {
    const ref = /ref=(e\d+)\]/.exec(line)?.[1];
    return ref && names.some((name) => line.trim().startsWith(`- ${role} "${name}"`)) && (!extra || extra.test(line)) ? [ref] : [];
  });
  if (matches.length !== 1) throw new FlowHold('FLOW_UI_CHANGED');
  return matches[0]!;
}

const settings = ['설정 트리거', 'Settings trigger'];
const promptBox = ['무엇을 만들고 싶으신가요?', 'What do you want to create?'];
const submit = ['생성 시작', 'Start generation'];
const tile = 'flow-grid-tile-container[role="group"]';
const original = ['1K 원본 크기(1K)', '1K Original size (1K)', '1K Original size', '원본 크기', 'Original size'];
const originalMenu = /- menuitem "(?:1K 원본 크기|1K Original size|원본 크기"|Original size")/;
export type FlowResolution = '1K' | 'UNSPECIFIED';

function freeImageResolution(snapshot: string): FlowResolution {
  const selected = /checked=true/;
  control(snapshot, 'radio', ['이미지', 'Image'], selected);
  control(snapshot, 'radio', ['x1'], selected);
  control(snapshot, 'button', ['가로세로 비율: 9:16', 'Aspect ratio: 9:16']);
  const lines = snapshot.split('\n').map((line) => line.trim());
  const resolutions = lines.filter((line) => /^- radio "(?:\d+K|\d+p)(?:\W|$)/i.test(line));
  const costs = lines.filter((line) => /^- link "[\d,.]+ (?:크레딧|credits?)"/.test(line));
  const model = /^- StaticText "(?:🍌 )?Nano Banana 3"$/;
  const price = lines.indexOf(costs[0] ?? '');
  if (costs.length !== 1 || !/^- link "0 (?:크레딧|credits)"(?: \[|$)/.test(costs[0]!)) {
    throw new FlowHold('FLOW_FREE_SETTINGS_REQUIRED');
  }
  if (lines.some((line) => /^- radio "(?:동영상|Video|x[2-9]\d*)"/.test(line) && selected.test(line))) {
    throw new FlowHold('FLOW_FREE_SETTINGS_REQUIRED');
  }
  if (resolutions.length) {
    control(snapshot, 'radio', ['1K'], selected);
    if (resolutions.filter((line) => selected.test(line)).length === 1 && lines.some((line) => model.test(line))) return '1K';
  } else if (lines.some((line, i) => /^- button "(?:모델 제품군 선택|Select model family)"/.test(line) && model.test(lines[i + 1] ?? '')) &&
    (/^- StaticText "생성 시\s?"$/.test(lines[price - 1] ?? '') && /^- StaticText "이 사용됩니다"$/.test(lines[price + 1] ?? ''))) {
    return 'UNSPECIFIED';
  }
  throw new FlowHold('FLOW_FREE_SETTINGS_REQUIRED');
}
const galleryReady = /- button "(?:설정 트리거|Settings trigger)"/;
const settingsOpen = /- radio "(?:이미지|Image|동영상|Video)"/;
const holds: [RegExp, string][] = [
  [/본인 인증|verify (?:your identity|it.s you)|captcha/i, 'FLOW_AUTH_REQUIRED'],
  [/일일 한도|생성 한도|할당량.*초과|daily limit|rate limit|quota exceeded/i, 'FLOW_LIMIT'],
  [/생성할 수 없는|정책 위반|안전 필터|not allowed|safety filter|violates our polic/i, 'FLOW_SAFETY'],
];

export class FlowBrowser {
  constructor(private readonly command: BrowserCommand, readonly url: string) {}

  private async snapshot(url = this.url): Promise<string> {
    const result = await this.command(['snapshot'], url);
    if (typeof result.snapshot !== 'string') throw new FlowHold('FLOW_UI_CHANGED');
    for (const [pattern, reason] of holds) if (pattern.test(result.snapshot)) throw new FlowHold(reason);
    return result.snapshot;
  }

  async ready(prompt: string): Promise<{ ref: string; resolution: FlowResolution }> {
    let config = await this.visibleWhen(this.url, (view) => galleryReady.test(view) || settingsOpen.test(view));
    if (!settingsOpen.test(config)) {
      await this.command(['click', '--element', control(config, 'button', settings)], this.url);
      config = await this.visibleWhen(this.url, (view) => settingsOpen.test(view));
    }
    const resolution = freeImageResolution(config);
    await this.command(['click', '--element', control(config, 'button', settings)], this.url);
    const composer = await this.visibleWhen(this.url, (view) => galleryReady.test(view) && !settingsOpen.test(view));
    await this.command(['fill', '--element', control(composer, 'textbox', promptBox), '--value', prompt], this.url);
    const expected = JSON.stringify(prompt);
    const verified = await this.command(['eval', '--expression', `JSON.stringify(Array.from(document.querySelectorAll('[contenteditable][role="textbox"]')).filter(el => el.getClientRects().length && el.innerText.trim() === ${expected}).length)`], this.url);
    if (verified.result !== '1' && verified.result !== 1) throw new FlowHold('FLOW_PROMPT_MISMATCH');
    const filled = await this.visibleWhen(this.url, (view) =>
      !settingsOpen.test(view) && /- button "(?:생성 시작|Start generation)"(?![^\n]*\bdisabled\b)/.test(view));
    return { ref: control(filled, 'button', submit, /^(?!.*\bdisabled\b)/), resolution };
  }

  async submit(ref: string) {
    await this.command(['click', '--element', ref], this.url);
  }

  imageUrl(value: unknown): value is string {
    return typeof value === 'string' && value.startsWith(this.url + '/edit/') && imageId.test(value.slice(this.url.length + 6));
  }

  async openGallery() {
    const { url } = await this.command(['location'], this.url);
    if (url === this.url) return;
    if (!this.imageUrl(url)) throw new FlowHold('FLOW_TAB_UNAVAILABLE');
    await this.command(['goto', '--url', this.url], url);
  }

  /** Only completed, visible image tiles. The visible history panel supplies the full prompt after opening a tile. */
  async gallery(): Promise<string[]> {
    await this.visibleWhen(this.url, (view) => galleryReady.test(view));
    const result = await this.command(['eval', '--expression', `JSON.stringify(Array.from(document.querySelectorAll(${JSON.stringify(tile)})).filter(el => {
      const img = el.querySelector('img');
      return el.getClientRects().length && img?.complete && img.naturalWidth > 0;
    }).map(el => el.getAttribute('aria-label')))`], this.url);
    const titles: unknown = JSON.parse(String(result.result));
    if (!Array.isArray(titles) || !titles.every((title) => typeof title === 'string' && title.length > 0)) throw new FlowHold('FLOW_UI_CHANGED');
    return titles;
  }

  async openImage(title: string, prompt: string): Promise<string> {
    await this.command(['click', '--selector', `${tile}[aria-label=${JSON.stringify(title)}] img`], this.url);
    const { url } = await this.command(['location'], this.url);
    if (!this.imageUrl(url)) throw new FlowHold('FLOW_RESULT_UNKNOWN');
    await this.checkHistory(url, prompt);
    return url;
  }

  async verifyImage(url: string, prompt: string): Promise<void> {
    if (!this.imageUrl(url)) throw new FlowHold('FLOW_RESULT_UNKNOWN');
    const current = await this.command(['location'], this.url);
    if (current.url === this.url) await this.command(['goto', '--url', url], this.url);
    await this.checkHistory(url, prompt);
  }

  private async checkHistory(url: string, prompt: string) {
    const detail = await this.visibleWhen(url, (view) => /- region "(?:기록|History)"/.test(view));
    const lines = detail.split('\n');
    const history = lines.findIndex((line) => /^\s*- region "(?:기록|History)"/.test(line));
    const indent = lines[history]?.search(/\S/) ?? 0;
    const end = lines.findIndex((line, index) => index > history && line.search(/\S/) >= 0 && line.search(/\S/) <= indent);
    if (history < 0 || !lines.slice(history + 1, end < 0 ? undefined : end).some((line) => line.trim() === `- StaticText ${JSON.stringify(prompt)}`)) {
      throw new FlowHold('FLOW_PROMPT_MISMATCH');
    }
  }


  /** Navigation and popovers hydrate asynchronously. Wait for visible controls without repeating a click. */
  private async visibleWhen(url: string, visible: (view: string) => boolean): Promise<string> {
    for (let attempt = 0; attempt < 12; attempt++) {
      const detail = await this.snapshot(url);
      if (visible(detail)) return detail;
      await delay(400);
    }
    throw new FlowHold('FLOW_UI_CHANGED');
  }

  async download(source: string, path: string) {
    if (!this.imageUrl(source)) throw new FlowHold('FLOW_RESULT_UNKNOWN');
    const { url } = await this.command(['location'], this.url);
    if (url === this.url) await this.command(['goto', '--url', source], this.url);
    let detail = await this.visibleWhen(source, (view) => /- button "(?:미디어 다운로드|Download media)"/.test(view));
    if (!originalMenu.test(detail)) {
      const button = control(detail, 'button', ['미디어 다운로드', 'Download media']);
      await this.command(['click', '--element', button], source);
      detail = await this.visibleWhen(source, (view) => originalMenu.test(view));
    }
    const item = control(detail, 'menuitem', original, /^(?!.*\bdisabled\b)/);
    await this.command(['download', '--selector', item, '--path', path], source);
  }
}
