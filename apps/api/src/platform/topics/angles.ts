import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { TopicCategory } from './policy';

/**
 * Angle generation (ADR-0014 §7, TT-07). The input is structured fields only: label keywords, category, path, format,
 * duration and forbidden terms. No video title, channel, URL or description goes in (external text is untrusted). The
 * beat structure is fixed by the format template; the model fills the slots and answers enums. Output that does not
 * fit the schema is refused; there is no server-side template fallback (a candidate without angles stays
 * ANGLES_PENDING).
 */
export const ANGLE_FORMAT = { purpose: 'ENTERTAINMENT', format: 'WHAT_IF', variant: 'NARRATED_EXPLAINER', durationSec: 25 } as const;
/** Beat skeleton of NARRATED_EXPLAINER (5 beats). The model writes only the hints. */
export const BEAT_SKELETON = [
  { purpose: 'HOOK', intent: 'QUESTION' },
  { purpose: 'FACT', intent: 'CONTEXT' },
  { purpose: 'FACT', intent: 'DETAIL' },
  { purpose: 'TWIST', intent: 'REVERSAL' },
  { purpose: 'ENDING', intent: 'PAYOFF' },
] as const;
export const SHORTABILITY = ['ONE_FACT', 'LIST_3', 'STORY_ARC', 'TOO_BROAD'] as const;
export const LIMITS = { title: 30, hook: 40, hint: 60, angles: 3 } as const;

export interface AngleInput {
  keywords: string[];
  category: TopicCategory;
  path: 'DIRECT' | 'ABSTRACTED';
  format: typeof ANGLE_FORMAT.variant;
  durationSec: number;
  forbiddenTerms: string[];
}
export interface GeneratedAngle { title: string; hook: string; shortability: (typeof SHORTABILITY)[number]; hints: string[] }
export interface AngleGenerator { readonly modelRef: string; generate(input: AngleInput): Promise<unknown> }

const CATEGORY_KO: Record<TopicCategory, string> = {
  HISTORY: '역사', SCIENCE: '과학', NATURE_ANIMAL: '자연·동물', LANGUAGE: '언어', SEASON_CULTURE: '절기·문화', MYTH_FOLKLORE: '신화·민담',
  HERITAGE_PLACE: '문화유산·장소', FOOD: '음식', TECH_EXPLAINER: '기술 원리', SPORTS_SCIENCE: '스포츠 원리',
};

/** The only text the model sees. Built from the structured input; nothing else is interpolated. */
export function anglePrompt(i: AngleInput): string {
  const abstracted = i.path === 'ABSTRACTED'
    ? `\n- 이 주제는 "주제만" 경로입니다. 아래 금지어(사람·채널·작품·상표 이름)를 제목·훅·힌트 어디에도 쓰지 말고, 일반 원리·사실만 다루세요.\n- 금지어: ${i.forbiddenTerms.join(', ') || '(없음)'}`
    : '';
  return [
    '당신은 정보·상식 쇼츠 채널의 기획자입니다. 아래 주제로 25초 내레이션 설명 영상(5비트)의 각도를 최대 3개 제안하세요.',
    `- 주제 키워드: ${i.keywords.join(', ')}`,
    `- 카테고리: ${CATEGORY_KO[i.category]}`,
    `- 길이: ${i.durationSec}초, 비트 5개(훅 질문 → 배경 → 세부 사실 → 반전 → 결말)`,
    '- 실존 인물의 사생활, 사건·사고, 정치, 의료·투자 효능 주장, 특정 제품 평가는 다루지 마세요.',
    abstracted,
    '',
    '반드시 아래 형식의 JSON 객체 하나만 출력하세요. 설명, 마크다운, 코드블록은 쓰지 마세요.',
    `{"angles":[{"title":"제목(${LIMITS.title}자 이하)","hook":"첫 문장 훅(${LIMITS.hook}자 이하)","shortability":"ONE_FACT|LIST_3|STORY_ARC|TOO_BROAD 중 하나","hints":["비트1 화면 힌트","비트2","비트3","비트4","비트5"]}]}`,
    `조건: angles는 1~3개, hints는 정확히 5개이고 각각 ${LIMITS.hint}자 이하.`,
  ].filter((l) => l !== '').join('\n');
}

export type AngleParse = { ok: true; angles: GeneratedAngle[] } | { ok: false; code: 'NOT_JSON' | 'SCHEMA' };
/** Strict schema check: unknown fields, wrong counts, over-long text or an enum outside the list refuse that angle. */
export function parseAngles(raw: unknown): AngleParse {
  if (!raw || typeof raw !== 'object') return { ok: false, code: 'NOT_JSON' };
  const top = raw as Record<string, unknown>;
  if (Object.keys(top).some((k) => k !== 'angles') || !Array.isArray(top.angles)) return { ok: false, code: 'SCHEMA' };
  const out: GeneratedAngle[] = [];
  for (const a of top.angles.slice(0, LIMITS.angles)) {
    if (!a || typeof a !== 'object') continue;
    const o = a as Record<string, unknown>;
    if (Object.keys(o).some((k) => !['title', 'hook', 'shortability', 'hints'].includes(k))) continue;
    const title = typeof o.title === 'string' ? o.title.trim() : '', hook = typeof o.hook === 'string' ? o.hook.trim() : '';
    const hints = Array.isArray(o.hints) ? o.hints.map((h) => (typeof h === 'string' ? h.trim() : '')) : [];
    if (!title || !hook || [...title].length > LIMITS.title || [...hook].length > LIMITS.hook) continue;
    if (hints.length !== BEAT_SKELETON.length || hints.some((h) => !h || [...h].length > LIMITS.hint)) continue;
    if (!SHORTABILITY.includes(o.shortability as never)) continue;
    out.push({ title, hook, shortability: o.shortability as GeneratedAngle['shortability'], hints });
  }
  return out.length ? { ok: true, angles: out } : { ok: false, code: 'SCHEMA' };
}

/** Generates and validates, with one retry (ADR-0014 §12). */
export async function generateAngles(gen: AngleGenerator, input: AngleInput): Promise<AngleParse> {
  let last: AngleParse = { ok: false, code: 'NOT_JSON' };
  for (let attempt = 0; attempt < 2; attempt++) {
    try { last = parseAngles(await gen.generate(input)); } catch { last = { ok: false, code: 'NOT_JSON' }; }
    if (last.ok) return last;
  }
  return last;
}

/**
 * Inline local generator: runs the Local Inference Worker's SCRIPT runner (services/local-inference/runners/mlx_lm_script.py)
 * with the local Qwen 9B model as a one-off subprocess. The runner blocks all network access. Configure with
 * ACS_TOPIC_ANGLE_PYTHON (venv python) and ACS_TOPIC_ANGLE_MODEL_DIR; without them there is no generator.
 */
export class MlxScriptAngleGenerator implements AngleGenerator {
  readonly modelRef: string;
  constructor(private readonly python: string, private readonly modelDir: string, private readonly runner = resolve(__dirname, '../../../../../services/local-inference/runners/mlx_lm_script.py'), private readonly timeoutMs = 300_000) {
    this.modelRef = `local:qwen35.9b.mlx:${modelDir.split('/').pop()}`;
  }
  static fromEnv(env: NodeJS.ProcessEnv = process.env): MlxScriptAngleGenerator | undefined {
    return env.ACS_TOPIC_ANGLE_PYTHON && env.ACS_TOPIC_ANGLE_MODEL_DIR ? new MlxScriptAngleGenerator(env.ACS_TOPIC_ANGLE_PYTHON, env.ACS_TOPIC_ANGLE_MODEL_DIR) : undefined;
  }
  async generate(input: AngleInput): Promise<unknown> {
    return this.complete(anglePrompt(input), false);
  }
  async complete(prompt: string, lockGpu = true, mode?: 'review'): Promise<unknown> {
    const dir = await mkdtemp(join(tmpdir(), 'acs-topic-script-'));
    try {
      const job = {
        profileKey: 'qwen35.9b.mlx', capability: 'SCRIPT', modelDir: this.modelDir, outDir: join(dir, 'out'), inputs: [], output: {},
        parameters: { prompt, seed: mode === 'review' ? 0 : 7 },
        options: { maxTokens: 1200, temperature: mode === 'review' ? 0 : 0.6, topP: 0.8, topK: 20, enableThinking: false, defaultSeed: 0 },
      };
      await writeFile(join(dir, 'runner-input.json'), JSON.stringify(job));
      await new Promise<void>((ok, fail) => {
        const args = [this.runner, '--job', join(dir, 'runner-input.json')];
        const gpuLock = resolve(__dirname, '../../../../../services/local-inference/tools/gpu_lock.py');
        const p = spawn(this.python, lockGpu ? [gpuLock, '--label', 'topic script preparation', '--wait-sec', '20', '--', this.python, ...args] : args, {
          cwd: dir, detached: lockGpu, stdio: ['ignore', 'ignore', 'ignore'], env: { ...process.env, PATH: `${resolve(this.python, '..')}:${process.env.PATH ?? ''}` },
        });
        let timedOut = false;
        const t = setTimeout(() => {
          timedOut = true;
          if (lockGpu && p.pid) {
            try { process.kill(-p.pid, 'SIGKILL'); } catch { /* Already exited. */ }
          } else p.kill('SIGTERM');
        }, this.timeoutMs);
        p.on('error', (e) => { clearTimeout(t); fail(e); });
        p.on('exit', (code) => {
          clearTimeout(t);
          if (timedOut) fail(new Error('local topic runner timed out'));
          else if (code === 0) ok();
          else fail(new Error(`local topic runner exit ${code}`));
        });
      });
      const out = JSON.parse(await readFile(join(dir, 'out', 'script.json'), 'utf8')) as { json: unknown };
      return out.json;
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
}
