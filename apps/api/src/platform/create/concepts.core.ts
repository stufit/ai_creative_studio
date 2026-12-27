import { randomUUID } from 'node:crypto';
import {
  DURATION_SEC, DomainError, EXECUTION_MODES, FORMATS, type Issue, PURPOSES, type ProjectRequest, STYLES, type TopicBrief,
  isCommercial, koreanNarrationVoice, parseProjectRequest, topicBriefSchema,
} from '@acs/contracts';
import { type Actor, EXPLAINER, InMemoryQueue, adRecipe, briefIssues, explainerSkeleton, factCheckRequired } from '@acs/orchestrator';
import { isSupported } from '@acs/workflows';
import { OPERATORS, type PlatformContext, READERS, fail, oneOf } from '../context';
import { notify } from '../notifications/notify';
import type { ConceptDraft } from '../store/platform-store';
import { type CreateOptions, type ProductOption, catalogFor } from './catalog-adapter';

/** Render modes the wizard offers for product ads (same list as GET /v1/support-matrix). */
export const OFFERED_RENDER_MODES = ['LOCKED_COMPOSITE', 'STATIC_MOTION', 'APPROVED_GENERATIVE'] as const;
export const CONCEPT_COUNT = 3;
export const CONCEPT_MODEL_REF = 'mock:concept-planner-v1';

const vErr = (issues: Issue[], message = 'Invalid request', reason?: string): never => { throw new DomainError('VALIDATION', message, issues, reason); };
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const optStr = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const intIn = (v: unknown, path: string, min: number, max: number, dflt?: number): number => {
  if ((v === undefined || v === null || v === '') && dflt !== undefined) return dflt;
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max ? n : fail(path, `integer ${min}..${max}`);
};

/**
 * Turn the wizard's answers into a full v2.1 project request. Fills what the operator does not choose (schema version,
 * aspect ratio, autoPublish=false, variantCount=1 — concepts are not variants) and the product's own references.
 * Refuses (422) anything outside SUPPORT_MATRIX, an unusable product, unapproved claims or a missing campaign/destination,
 * then runs the same contract parser as POST /v1/projects.
 */
export async function buildRequest(ctx: PlatformContext, actor: Actor, raw: unknown, opts?: CreateOptions): Promise<{ request: ProjectRequest; product?: ProductOption }> {
  const b = obj(raw), inp = obj(b.input);
  const purpose = oneOf(b.purpose, PURPOSES, 'purpose');
  const format = oneOf(b.format, FORMATS, 'format');
  if (!isSupported(purpose, format)) vErr([{ path: 'format', message: `${purpose} × ${format} is not supported yet` }], 'Unsupported purpose × format', 'UNSUPPORTED_COMBINATION');
  const style = oneOf(b.style, STYLES, 'style');
  const executionMode = oneOf(b.executionMode ?? 'LOCAL_ONLY', EXECUTION_MODES, 'executionMode');
  const durationSec = intIn(b.durationSec, 'durationSec', DURATION_SEC.min, DURATION_SEC.max, format === 'WHAT_IF' ? EXPLAINER.durationSec.default : 30);
  const maxCostKrw = intIn(b.maxCostKrw, 'maxCostKrw', 0, 10_000_000, 0);
  // A narrated explainer is made from a topic brief (ADR-0014); its title is the project topic when none is given.
  const briefTitle = format === 'WHAT_IF' ? optStr(obj(inp.topicBrief).title) ?? fail('input.topicBrief', 'required') : undefined;
  const topic = optStr(b.topic) ?? optStr(inp.topic) ?? briefTitle ?? fail('topic', 'required');
  if (topic.length > 1500) fail('topic', 'at most 1500 characters');
  const input: Record<string, unknown> = { topic };
  let product: ProductOption | undefined;
  const o = opts ?? await catalogFor(ctx).options(actor);
  const issues: Issue[] = [];
  const voiceProfileId = optStr(inp.voiceProfileId);
  if (inp.voiceProfileId !== undefined && !voiceProfileId) issues.push({ path: 'input.voiceProfileId', message: 'choose a voice' });

  if (isCommercial(purpose)) {
    const pvId = optStr(inp.productVersionId) ?? fail('input.productVersionId', 'required');
    product = o.products.find((p) => p.productVersionId === pvId);
    if (!product) throw new DomainError('NOT_FOUND', 'Product not found', [{ path: 'input.productVersionId', message: 'not found' }]);
    if (!product.usable) issues.push({ path: 'input.productVersionId', message: `product is not usable: ${product.blockedReason}` });
    const variantId = optStr(inp.variantId) ?? product.variants[0]?.id;
    if (!variantId || !product.variants.some((v) => v.id === variantId)) issues.push({ path: 'input.variantId', message: 'choose a variant of this product' });
    const approved = product.claims.filter((c) => !c.variantIds || (variantId && c.variantIds.includes(variantId)));
    const claimIds = Array.isArray(inp.claimIds) ? inp.claimIds.map(String) : approved.map((c) => c.id);
    for (const c of claimIds) if (!approved.some((a) => a.id === c)) issues.push({ path: 'input.claimIds', message: `claim ${c} is not approved for this product/variant` });
    const campaignId = optStr(inp.campaignId) ?? product.campaigns.find((c) => c.purpose === purpose && c.status === 'ACTIVE')?.id;
    if (!campaignId || !product.campaigns.some((c) => c.id === campaignId)) issues.push({ path: 'input.campaignId', message: 'no campaign for this product' });
    const destinationId = optStr(inp.destinationId) ?? o.destinations.find((d) => d.verified)?.id;
    if (!destinationId || !o.destinations.some((d) => d.id === destinationId)) issues.push({ path: 'input.destinationId', message: 'no verified destination' });
    const productRenderMode = oneOf(inp.productRenderMode ?? 'LOCKED_COMPOSITE', OFFERED_RENDER_MODES, 'input.productRenderMode');
    // APPROVED_GENERATIVE is offered only as an ad recipe; the recipe fixes the length and offers its TTS voices.
    const recipeId = optStr(inp.adRecipeId), recipe = adRecipe(recipeId);
    if (productRenderMode === 'APPROVED_GENERATIVE' && !recipe) issues.push({ path: 'input.adRecipeId', message: recipeId ? 'unknown ad recipe' : 'required for APPROVED_GENERATIVE' });
    if (recipe && productRenderMode !== 'APPROVED_GENERATIVE') issues.push({ path: 'input.adRecipeId', message: 'an ad recipe needs productRenderMode APPROVED_GENERATIVE' });
    if (recipe && durationSec !== recipe.durationSec) issues.push({ path: 'durationSec', message: `the ad recipe lasts ${recipe.durationSec} s` });
    if (recipe && voiceProfileId && !recipe.voice.voices.includes(voiceProfileId)) issues.push({ path: 'input.voiceProfileId', message: 'not a voice of this recipe' });
    const presenterType = recipe ? oneOf(inp.presenterType ?? 'FICTIONAL_AI', ['FICTIONAL_AI', 'CONSENTED_ACTOR', 'VOICE_ONLY'] as const, 'input.presenterType') : undefined;
    Object.assign(input, {
      productId: product.productId, productVersionId: product.productVersionId, variantId, brandVersionId: product.brandVersionId,
      campaignId, claimIds: [...new Set(claimIds)], rightsRecordId: product.rightsRecordId, destinationId, productRenderMode,
      ...(recipe && { adRecipeId: recipe.id, voiceProfileId: voiceProfileId ?? recipe.voice.voiceProfileId, presenterType }),
    });
  }
  if (format === 'DANCE') {
    const ch = optStr(inp.characterAssetId), mo = optStr(inp.motionAssetId), au = optStr(inp.audioAssetId);
    const character = o.characters.find((a) => a.id === ch), motion = o.motions.find((a) => a.id === mo);
    if (!character) issues.push({ path: 'input.characterAssetId', message: ch ? 'not found' : 'required' });
    else if (!character.usable) issues.push({ path: 'input.characterAssetId', message: 'rights not approved' });
    if (!motion) issues.push({ path: 'input.motionAssetId', message: mo ? 'not found' : 'required' });
    else if (!motion.usable) issues.push({ path: 'input.motionAssetId', message: 'rights not approved' });
    if (au && !o.audio.some((a) => a.id === au && a.usable)) issues.push({ path: 'input.audioAssetId', message: 'not found or rights not approved' });
    Object.assign(input, {
      characterAssetId: ch, motionAssetId: mo, motionOperation: oneOf(inp.motionOperation ?? 'TRANSFER', ['TRANSFER', 'REPLACE'] as const, 'input.motionOperation'),
      rightsRecordId: optStr(inp.rightsRecordId) ?? character?.rightsRecordId ?? undefined, ...(au ? { audioAssetId: au } : {}),
    });
  }
  if (format === 'WHAT_IF') {
    const parsed = topicBriefSchema.safeParse(inp.topicBrief);
    if (!parsed.success) {
      vErr(parsed.error.issues.map((i) => ({ path: ['input', 'topicBrief', ...i.path].join('.'), message: i.message })), 'Invalid topic brief');
    } else {
      const voice = voiceProfileId ?? EXPLAINER.voice.voiceProfileId;
      if (!koreanNarrationVoice(voice)) issues.push({ path: 'input.voiceProfileId', message: 'not a voice of the narrated explainer' });
      for (const code of briefIssues(parsed.data, { durationSec, language: optStr(b.language) ?? 'ko-KR' })) issues.push({ path: 'input.topicBrief', message: code });
      Object.assign(input, { topicBrief: parsed.data, voiceProfileId: voice, keyframeSource: inp.keyframeSource });
    }
  }
  if (issues.length) vErr(issues);
  const goal = purpose === 'ENTERTAINMENT' ? oneOf(b.optimizationGoal ?? 'RETENTION', ['RETENTION', 'REACH'] as const, 'optimizationGoal') : 'CONVERSIONS';
  const request = parseProjectRequest({
    schemaVersion: '2.1', purpose, format, style, executionMode, durationSec, aspectRatio: '9:16', language: optStr(b.language) ?? 'ko-KR',
    maxCostKrw, allowCloudFallback: executionMode === 'HYBRID' && b.allowCloudFallback === true, autoPublish: false, optimizationGoal: goal,
    variantCount: 1, input: Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)),
  });
  return { request, product };
}

// ---------------------------------------------------------------- mock concept planner (deterministic, no model calls)
interface SceneSketch { fromSec: number; toSec: number; label: string; purpose: string; product: boolean; locked: boolean; claimIds: string[] }
export interface ConceptScript { title: string; angle: string; hook: string; scenes: SceneSketch[]; notes: string[] }
export interface ConceptEstimate { conceptCostKrw: 0; budgetReservedAtConcept: false; videoCostKrw: number | null; minutes: number; productScenes: number; maxCostKrw: number; executionMode: string }

type Beat = [label: string, purpose: string, weight: number, product: boolean];
const ANGLES: Record<string, { angle: string; hook: string; beats: Beat[] }[]> = {
  DANCE: [
    { angle: '원테이크 챌린지', hook: '한 번에 끝까지 가는 15초 챌린지', beats: [['도입 포즈', 'HOOK', 1, false], ['메인 동작', 'SETUP', 3, false], ['마무리 포즈', 'ENDING', 1, false]] },
    { angle: '비트 드롭 반전', hook: '비트가 떨어지는 순간 분위기가 바뀐다', beats: [['잔잔한 시작', 'HOOK', 1, false], ['빌드업', 'SETUP', 2, false], ['드롭·반전', 'TWIST', 2, false], ['엔딩', 'ENDING', 1, false]] },
    { angle: '루프 엔딩', hook: '끝 장면이 첫 장면으로 이어지는 반복 루프', beats: [['루프 시작', 'HOOK', 1, false], ['동작 전개', 'SETUP', 3, false], ['루프 연결', 'ENDING', 1, false]] },
  ],
  PRODUCT_SHOWCASE: [
    { angle: '디테일 클로즈업', hook: '가까이서 보면 다른 디테일', beats: [['첫 인상', 'HOOK', 1, false], ['디테일 클로즈업', 'DEMO', 2, true], ['제품 공개', 'PRODUCT_REVEAL', 2, true], ['packshot + CTA', 'CTA', 1, true]] },
    { angle: '사용 전후', hook: '쓰기 전과 쓴 뒤, 무엇이 달라질까', beats: [['문제 상황', 'PROBLEM', 2, false], ['사용 장면', 'DEMO', 2, true], ['제품 공개', 'PRODUCT_REVEAL', 1, true], ['packshot + CTA', 'CTA', 1, true]] },
    { angle: '정적 모션 컷', hook: '3초 안에 보는 색상과 형태', beats: [['촬영 사진 패닝', 'HOOK', 2, true], ['각도별 줌', 'DEMO', 3, true], ['packshot + CTA', 'CTA', 2, true]] },
  ],
  MINIATURE: [
    { angle: '장인 공방', hook: '손톱만 한 공방에서 이걸 만든다면?', beats: [['미니어처 공방 전경', 'HOOK', 2, false], ['문제 장면', 'PROBLEM', 3, false], ['상상 연출', 'SETUP', 3, false], ['실제 제품', 'PRODUCT_REVEAL', 3, true], ['packshot + CTA', 'CTA', 2, true]] },
    { angle: '출근길 반전', hook: '작은 세상의 출근길에서 생긴 일', beats: [['출근길 상황', 'HOOK', 2, false], ['반전', 'TWIST', 3, false], ['실제 제품', 'PRODUCT_REVEAL', 3, true], ['packshot + CTA', 'CTA', 2, true]] },
    { angle: '색상 둘러보기', hook: '미니어처 진열대 위의 색상들', beats: [['진열대 전경', 'HOOK', 2, false], ['색상별 줌', 'DEMO', 4, true], ['packshot + CTA', 'CTA', 2, true]] },
  ],
};

/** Script, estimate and request of concept `position` (1..3). Pure: same inputs → same concept. */
export function mockConcept(request: ProjectRequest, position: number, claims: { id: string; text: string }[]): { script: ConceptScript; estimate: ConceptEstimate; request: ProjectRequest } {
  const recipe = adRecipe(request.input.adRecipeId);
  if (recipe) return recipeConcept(request, recipe, claims);
  if (request.input.topicBrief) return explainerConcept(request, request.input.topicBrief);
  const set = ANGLES[request.format] ?? ANGLES.PRODUCT_SHOWCASE!;
  const a = set[(position - 1) % set.length]!;
  const total = a.beats.reduce((s, b) => s + b[2], 0);
  const commercial = isCommercial(request.purpose);
  const mode = request.input.productRenderMode;
  let t = 0;
  const scenes = a.beats.map(([label, purpose, w, product], i): SceneSketch => {
    const from = t;
    t = i === a.beats.length - 1 ? request.durationSec : Math.min(request.durationSec, Math.round(t + (request.durationSec * w) / total));
    const isProduct = commercial && product;
    return {
      fromSec: from, toSec: t, label, purpose, product: isProduct, locked: isProduct && (mode === 'LOCKED_COMPOSITE' || mode === 'STATIC_MOTION'),
      claimIds: isProduct && purpose === 'PRODUCT_REVEAL' ? (request.input.claimIds ?? []) : [],
    };
  });
  const notes: string[] = [];
  if (commercial && !(request.input.claimIds ?? []).length) notes.push('승인된 주장(claim)이 없어 효능·성능 표현은 넣지 않았습니다.');
  if (commercial) notes.push(`사용 주장: ${claims.filter((c) => request.input.claimIds?.includes(c.id)).map((c) => c.text).join(', ') || '없음'}`);
  const productScenes = scenes.filter((s) => s.product).length;
  const generative = request.format === 'PRODUCT_SHOWCASE' && position === 3 ? 0.2 : 1; // static-motion cut has no AI video
  const minutes = Math.max(3, Math.round(request.durationSec * (request.format === 'DANCE' ? 0.8 : 1.2) * generative + position));
  const title = `${a.angle} · ${request.input.topic}`.slice(0, 120);
  return {
    script: { title, angle: a.angle, hook: a.hook, scenes, notes },
    // Local runs cost 0. Cloud cost is unknown until the run's cost preview, so it is null — never a guessed 0.
    estimate: { conceptCostKrw: 0, budgetReservedAtConcept: false, videoCostKrw: request.executionMode === 'LOCAL_ONLY' ? 0 : null, minutes, productScenes, maxCostKrw: request.maxCostKrw, executionMode: request.executionMode },
    request: { ...request, input: { ...request.input, topic: `${request.input.topic} — ${a.angle}: ${a.hook}`.slice(0, 2000) } },
  };
}

/** A recipe ad has one fixed concept: its scenes and lines (every concept slot shows the same recipe). */
function recipeConcept(request: ProjectRequest, recipe: NonNullable<ReturnType<typeof adRecipe>>, claims: { id: string; text: string }[]): { script: ConceptScript; estimate: ConceptEstimate; request: ProjectRequest } {
  const scenes = recipe.scenes.map((s): SceneSketch => ({
    fromSec: s.startMs / 1000, toSec: (s.startMs + s.durationMs) / 1000, label: s.line.caption || s.line.tts, purpose: s.purpose, product: true, locked: false,
    claimIds: claims.filter((c) => c.text === s.claimText).map((c) => c.id),
  }));
  const shots = recipe.shots.filter((x) => x.kind === 'clip').length;
  return {
    script: {
      title: recipe.title, angle: '광고 레시피', hook: recipe.scenes[0]!.line.caption, scenes,
      notes: [
        `레시피 ${recipe.id}: 샷 ${recipe.shots.length}개(영상 ${shots}개), 120 BPM 비트 편집, 단어 자막, 배경음악·효과음 합성.`,
        '제품은 등록 사진을 편집한 키프레임으로 생성하고(APPROVED_GENERATIVE), 키프레임마다 등록 원본과 비교 검사합니다.',
        `내레이션: ${recipe.profiles.tts} / ${request.input.voiceProfileId ?? recipe.voice.voiceProfileId}`,
      ],
    },
    estimate: { conceptCostKrw: 0, budgetReservedAtConcept: false, videoCostKrw: request.executionMode === 'LOCAL_ONLY' ? 0 : null, minutes: 90, productScenes: scenes.length, maxCostKrw: request.maxCostKrw, executionMode: request.executionMode },
    request,
  };
}

/** A narrated explainer has one fixed concept: the brief's beats on the deterministic slot plan (lines are written after selection). */
function explainerConcept(request: ProjectRequest, brief: TopicBrief): { script: ConceptScript; estimate: ConceptEstimate; request: ProjectRequest } {
  const slots = explainerSkeleton(brief, request.durationSec);
  const scenes = slots.map((s): SceneSketch => ({
    fromSec: s.startMs / 1000, toSec: (s.startMs + s.durationMs) / 1000, purpose: s.purpose, product: false, locked: false, claimIds: [],
    label: s.beat === null ? EXPLAINER.cta.caption : s.beat === 0 ? brief.hook : brief.beats[s.beat]!.hint,
  }));
  return {
    script: {
      title: brief.title, angle: '설명형 쇼츠', hook: brief.hook, scenes,
      notes: [
        `비트 ${brief.beats.length}개 + CTA, ${request.durationSec}초. 내레이션은 선택 후 로컬 모델(${EXPLAINER.profiles.script})이 비트 안에서 씁니다.`,
        `출처 ${brief.factCheckSources.length}개: ${brief.factCheckSources.map((x, i) => `[${i + 1}] ${x.title}`).join(', ')}`,
        `그림: ${EXPLAINER.profiles.keyframe} 키프레임 → ${EXPLAINER.profiles.video} 영상(검수 실패 시 정지 화면 켄 번스). 내레이션: ${koreanNarrationVoice(request.input.voiceProfileId ?? EXPLAINER.voice.voiceProfileId)!.label}`,
        ...(factCheckRequired(brief) ? ['역사·신화 주제라 승인 전에 사실 확인 체크가 필요합니다.'] : []),
      ],
    },
    estimate: { conceptCostKrw: 0, budgetReservedAtConcept: false, videoCostKrw: request.executionMode === 'LOCAL_ONLY' ? 0 : null, minutes: 40, productScenes: 0, maxCostKrw: request.maxCostKrw, executionMode: request.executionMode },
    request,
  };
}

export function conceptView(d: ConceptDraft) {
  const r = d.requestJson as unknown as ProjectRequest;
  return {
    id: d.id, groupId: d.groupId, position: d.position, purpose: d.purpose, format: d.format, style: d.style, state: d.state,
    selectedProjectId: d.selectedProjectId, automationRuleId: d.automationRuleId, productVersionId: d.productVersionId, campaignId: d.campaignId,
    script: d.scriptJson as unknown as ConceptScript, estimate: d.estimateJson as unknown as ConceptEstimate, modelRef: d.modelRef,
    request: { executionMode: r.executionMode, durationSec: r.durationSec, maxCostKrw: r.maxCostKrw, productRenderMode: r.input.productRenderMode ?? null, topic: r.input.topic, adRecipeId: r.input.adRecipeId ?? null, voiceProfileId: r.input.voiceProfileId ?? null, topicBrief: r.input.topicBrief ?? null, keyframeSource: r.input.keyframeSource ?? null },
    createdBy: d.createdBy, createdAt: d.createdAt.toISOString(), updatedAt: d.updatedAt.toISOString(),
  };
}
export type ConceptView = ReturnType<typeof conceptView>;

/** Generate one group of 3 concept drafts. No budget is reserved and no project exists yet. */
export async function generateConcepts(ctx: PlatformContext, actor: Actor, raw: unknown, extra: { automationRuleId?: string; topicSuffix?: string } = {}): Promise<{ groupId: string; drafts: ConceptView[] }> {
  await ctx.requireRole(actor, OPERATORS);
  const opts = await catalogFor(ctx).options(actor);
  const { request, product } = await buildRequest(ctx, actor, raw, opts);
  if (extra.topicSuffix) request.input.topic = `${request.input.topic} ${extra.topicSuffix}`.slice(0, 1800);
  const groupId = randomUUID();
  const drafts: ConceptView[] = [];
  for (let position = 1; position <= CONCEPT_COUNT; position++) {
    const c = mockConcept(request, position, product?.claims ?? []);
    const row = await ctx.store.conceptDrafts.insert({
      workspaceId: actor.workspaceId, groupId, position, purpose: request.purpose, format: request.format, style: request.style,
      campaignId: request.input.campaignId ?? null, productVersionId: request.input.productVersionId ?? null, automationRuleId: extra.automationRuleId ?? null,
      requestJson: c.request as never, scriptJson: c.script as never, keyframeAssetId: null, estimateJson: c.estimate as never,
      modelRef: CONCEPT_MODEL_REF, state: 'DRAFT', selectedProjectId: null, createdBy: actor.userId,
    } as never);
    drafts.push(conceptView(row));
  }
  await notify(ctx, actor.workspaceId, {
    kind: 'CONCEPTS_READY', entityType: 'concept_group', entityId: groupId, title: '시안 선택 대기',
    body: `${drafts[0]!.script.title.split(' · ')[1] ?? ''} — 시안 ${CONCEPT_COUNT}종 중 1개를 고르세요.`, href: `/new?group=${groupId}`, dedupeKey: `concepts:${groupId}`,
  });
  return { groupId, drafts };
}

export async function listConcepts(ctx: PlatformContext, actor: Actor, q: { groupId?: string; automationRuleId?: string; state?: string }): Promise<ConceptView[]> {
  await ctx.requireRole(actor, READERS);
  const where: Partial<Record<keyof ConceptDraft, unknown>> = {};
  if (q.groupId) where.groupId = q.groupId;
  if (q.automationRuleId) where.automationRuleId = q.automationRuleId;
  if (q.state) where.state = oneOf(q.state, ['DRAFT', 'SELECTED', 'ARCHIVED'] as const, 'state');
  const rows = await ctx.store.conceptDrafts.find(actor.workspaceId, where as never, { orderBy: 'createdAt', desc: true, limit: q.groupId ? undefined : 90 });
  return rows.sort((a, b) => (a.groupId === b.groupId ? a.position - b.position : 0)).map(conceptView);
}

export async function getConcept(ctx: PlatformContext, actor: Actor, id: string): Promise<ConceptDraft> {
  await ctx.requireRole(actor, READERS);
  const d = await ctx.store.conceptDrafts.get(actor.workspaceId, id);
  if (!d) throw new DomainError('NOT_FOUND', 'Concept not found');
  return d;
}

/** Per-group serialization inside this process (double click, two tabs). Durable mode also claims the row in SQL. */
const locks = new Map<string, Promise<unknown>>();
async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  locks.set(key, next);
  try { return await next; } finally { if (locks.get(key) === next) locks.delete(key); }
}

/** Run key of a concept: a repeated select maps to the same run, so the project budget is reserved once (T02). */
export const runKeyFor = (draftId: string): string => `concept:${draftId}`;

/**
 * POST /v1/concepts/:id/select — the one point where money is committed (ADR-0009): create the project from the draft,
 * link it (meta), start it with an idempotency key derived from the draft. The other drafts of the group are archived
 * (kept). Selecting the same draft again returns the same project; another draft of a decided group is 409.
 */
export async function selectConcept(ctx: PlatformContext, actor: Actor, id: string): Promise<{ projectId: string; conceptDraftId: string; duplicate: boolean; state: string }> {
  await ctx.requireRole(actor, OPERATORS);
  const first = await getConcept(ctx, actor, id);
  return withLock(`concept-group:${first.groupId}`, async () => {
    const w = actor.workspaceId;
    let d = (await ctx.store.conceptDrafts.get(w, id))!;
    const group = await ctx.store.conceptDrafts.find(w, { groupId: d.groupId });
    const other = group.find((x) => x.state === 'SELECTED' && x.id !== d.id);
    if (other) throw new DomainError('CONFLICT', 'Another concept of this group was already turned into a video', [], 'GROUP_ALREADY_SELECTED');
    let projectId = d.selectedProjectId;
    const duplicate = !!projectId;
    if (!projectId) {
      if (d.state === 'ARCHIVED') throw new DomainError('CONFLICT', 'Concept is archived', [], 'ARCHIVED');
      if (ctx.db) {
        // Another API instance may be selecting the same group: claim the row atomically.
        const claimed = await ctx.db.conceptDraft.updateMany({ where: { workspaceId: w, id: d.id, state: 'DRAFT', selectedProjectId: null }, data: { state: 'SELECTED' } });
        if (claimed.count !== 1) throw new DomainError('CONFLICT', 'Concept selection is already in progress', [], 'SELECT_IN_PROGRESS');
      }
      let project;
      try {
        project = await ctx.studio.createProject(actor, d.requestJson);
      } catch (e) {
        if (ctx.db) await ctx.db.conceptDraft.updateMany({ where: { workspaceId: w, id: d.id, selectedProjectId: null }, data: { state: 'DRAFT' } });
        throw e;
      }
      projectId = project.id;
      d = await ctx.store.conceptDrafts.update(w, d.id, { state: 'SELECTED', selectedProjectId: projectId });
      const script = d.scriptJson as unknown as ConceptScript;
      await ctx.studio.updateProjectMeta(actor, projectId, { conceptDraftId: d.id, title: script.title, ...(d.automationRuleId ? { automationRuleId: d.automationRuleId } : {}) });
      for (const x of group) if (x.id !== d.id && x.state === 'DRAFT') await ctx.store.conceptDrafts.update(w, x.id, { state: 'ARCHIVED' });
    }
    // Same key every time: a retry after a lost response, or a double click, never starts (or reserves) twice.
    const run = await ctx.studio.runProject(actor, projectId, runKeyFor(d.id));
    if (ctx.studio.queue instanceof InMemoryQueue) await ctx.studio.drain();
    if (!duplicate) await ctx.events.emit('project.created', { actor, projectId, conceptDraftId: d.id, ...(d.automationRuleId ? { automationRuleId: d.automationRuleId } : {}) });
    const p = await ctx.studio.getProject(actor, projectId);
    if (p.state === 'BLOCKED_POLICY' && !duplicate) {
      await notify(ctx, w, {
        kind: 'AUTHORIZATION_REQUIRED', severity: 'warning', entityType: 'project', entityId: projectId, title: '유료 호출 허가 필요',
        body: '클라우드 모델을 쓰는 영상입니다. 소유자가 허가하기 전까지 대기합니다.', href: `/library/${projectId}`, dedupeKey: `paid-auth:${projectId}`,
      });
    }
    return { projectId, conceptDraftId: d.id, duplicate: duplicate || run.duplicate, state: p.state };
  });
}
