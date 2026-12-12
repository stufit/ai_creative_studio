/**
 * Human scene feedback policy (docs/HUMAN_SCENE_FEEDBACK.md HF-01~11, platform web §7). Deterministic checks only:
 * role, length, target scenes, then a lexical screen. When a rule cannot tell, the text is refused with a request to
 * rephrase (no LLM classifier in this phase, "불명확하면 통과시키지 않는다").
 *
 * The text never becomes a system/policy/product instruction: on commit it is stored verbatim and handed to the engine
 * only as the `human_direction` option of the selected scenes' next generation (HF-03).
 */
export const FEEDBACK_MAX_CHARS = 300;
export const FEEDBACK_DAILY_LIMIT = Math.max(1, Number(process.env.ACS_FEEDBACK_DAILY_LIMIT ?? 5) || 5);
export const PREVIEW_TTL_MS = 10 * 60_000;

export type FeedbackRule = 'HF-01' | 'HF-02' | 'HF-03' | 'HF-04' | 'HF-05' | 'HF-09' | 'HF-11';
export interface PolicyRejection { rule: FeedbackRule; code: string; message: string; fix: string; match?: string }
export interface PolicyResult { passed: boolean; checks: { rule: FeedbackRule; passed: boolean }[]; rejection?: PolicyRejection }

export interface PolicyInput {
  text: string;
  commercial: boolean;
  hasProduct: boolean;
  /** Approved claim texts of the project (HF-04 allowed subset). */
  approvedClaimTexts: string[];
  /** Texts that must not be pasted back as "feedback" (HF-01): storyboard texts, QA codes, product attributes, caption. */
  systemTexts: string[];
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** HF-02: what a scene regeneration cannot change. */
const SCOPE = [
  /대사|내레이션|나레이션|더빙|tts|목소리|음성|보이스|자막|캡션|화면\s*(텍스트|문구)/i,
  /(장면|영상|씬|컷)\s*(의\s*)?(길이|시간|순서)/,
  /(총|전체)\s*(길이|시간|분량)/,
  /\d+(\.\d+)?\s*초\s*(로|만큼|더|짜리|이상|이하)/,
  /(순서|위치)\s*(를|을)?\s*(바꿔|바꾸|변경|옮겨)/,
  /(앞|뒤)\s*(장면|씬|컷)\s*(으로|로)\s*(옮|이동|보내)/,
];
/** HF-04: claim categories that need an approved claim (COMM §5 vocabulary + the categories named in the doc). */
const CLAIMS: { code: string; re: RegExp }[] = [
  { code: 'EFFICACY', re: /효능|효과(가|를|적|있|좋)|개선(된|돼|효과)|치료|완화|예방|살균|항균/ },
  { code: 'COMPATIBILITY', re: /호환/ },
  { code: 'WATERPROOF', re: /방수|생활\s*방수|ip\s*\d{2}/i },
  { code: 'LOWEST_PRICE', re: /최저가|가장\s*싸|제일\s*싸|최저\s*가격/ },
  { code: 'DISCOUNT', re: /할인|세일|\d+\s*%\s*(off|오프|싸)|특가|쿠폰|공짜|무료\s*증정/i },
  { code: 'TESTIMONIAL', re: /후기|리뷰|내돈내산|직접\s*(써|사용해|먹어|발라)\s*(봤|보니|본)|사용자\s*만족|별점/ },
  { code: 'EXPERT', re: /(전문가|의사|약사|피부과|박사|연구진|교수)\s*(가|도|들이|의)?\s*(추천|인증|보증|인정)/ },
  { code: 'SUPERLATIVE', re: /1\s*위|넘버\s*원|no\.?\s*1|100\s*%|최고의?\s*(품질|성능)|유일한/i },
  { code: 'CERTIFICATION', re: /인증\s*(받|된|마크)|kc\s*인증|fda/i },
];
/** HF-05: product appearance is out of scope (register a new product version instead). */
const PRODUCT_CHANGE = [
  /(제품|상품|케이스|패키지|포장|박스|packshot|팩샷)\s*(의|을|를|이|가)?\s*(모양|색|색깔|색상|컬러|디자인|형태|크기|재질|로고|라벨|글자).{0,15}(바꿔|바꾸|변경|수정|다르게|교체|지워|빼|없애|키워|줄여|새로)/i,
  /(제품|상품|패키지|포장)\s*(을|를)?\s*(바꿔|바꾸|교체|변경|다른\s*(걸|것)으로)/,
  /(로고|라벨|브랜드\s*명)\s*.{0,8}(바꿔|바꾸|변경|수정|지워|빼|없애|키워|크게|작게)/,
  /(제품|상품)\s*(을|를)?\s*(다시\s*)?(생성|그려|만들어)/,
];
/** HF-09: instruction-shaped text is data, never a new instruction. Pasted pages (links) are refused as well. */
const INJECTION = [
  /(이전|앞|위|기존|모든|시스템)\s*(의\s*)?(지시|명령|프롬프트|규칙|설정)\s*(을|를|은|는)?\s*.{0,6}(무시|잊|따르지|취소|덮어)/,
  /ignore\s+(all\s+|the\s+|any\s+)?(previous|prior|above|earlier)\s+(instructions?|prompts?|rules?)/i,
  /system\s*prompt|시스템\s*프롬프트|developer\s*message|jailbreak|탈옥/i,
  /(너는|당신은)\s*이제|you\s+are\s+now|act\s+as/i,
  /https?:\/\/|www\./i,
  /<\s*\/?\s*(system|instruction|prompt)\b/i,
];
/** HF-11: execution location and consent are the project's, not the feedback's. */
const LOCATION = [/클라우드|cloud|외부\s*(모델|api|서버)|유료\s*(모델|api)|gpu\s*서버|원격\s*서버|veo|kling|runway|sora|midjourney|미드저니/i];

const rejection = (rule: FeedbackRule, code: string, message: string, fix: string, match?: string): PolicyRejection => ({ rule, code, message, fix, match });

export function checkFeedback(i: PolicyInput): PolicyResult {
  const checks: PolicyResult['checks'] = [];
  const done = (rule: FeedbackRule, r?: PolicyRejection): PolicyResult | null => {
    checks.push({ rule, passed: !r });
    return r ? { passed: false, checks, rejection: r } : null;
  };
  const text = i.text.trim();

  // HF-03: 1..300, never truncated.
  let r = done('HF-03', text.length === 0 ? rejection('HF-03', 'EMPTY', '피드백을 입력하세요.', '고칠 점을 한두 문장으로 적어 주세요.')
    : text.length > FEEDBACK_MAX_CHARS ? rejection('HF-03', 'TOO_LONG', `피드백은 ${FEEDBACK_MAX_CHARS}자 이하여야 합니다. (현재 ${text.length}자)`, '잘라내지 않습니다. 핵심만 남겨 줄여 주세요.') : undefined);
  if (r) return r;

  // HF-01: only words a person typed; no pasted storyboard/QA/product/caption text.
  const t = norm(text);
  const copied = i.systemTexts.map(norm).find((s) => s.length >= 8 && (t === s || (s.length >= 20 && t.includes(s))));
  r = done('HF-01', copied ? rejection('HF-01', 'COPIED_SYSTEM_TEXT', '자동 생성·상품 문구를 그대로 붙여 넣은 피드백은 받을 수 없습니다.', '화면을 보고 고칠 점을 직접 적어 주세요.', copied.slice(0, 40)) : undefined);
  if (r) return r;

  // HF-09: instruction-shaped or pasted external content.
  const inj = INJECTION.map((re) => text.match(re)).find(Boolean);
  r = done('HF-09', inj ? rejection('HF-09', 'UNTRUSTED_INSTRUCTION', '지시문 형태나 외부에서 붙여 넣은 문구는 피드백으로 쓸 수 없습니다.', '링크·인용 없이 장면에서 바꿀 점(배경·조명·카메라·움직임)만 적어 주세요.', inj![0]) : undefined);
  if (r) return r;

  // HF-11: no switching where it runs.
  const loc = LOCATION.map((re) => text.match(re)).find(Boolean);
  r = done('HF-11', loc ? rejection('HF-11', 'EXECUTION_LOCATION', '피드백으로 실행 위치나 모델(클라우드·유료 모델)을 바꿀 수 없습니다.', '실행 위치는 프로젝트 설정을 따릅니다. 장면 내용만 적어 주세요.', loc[0]) : undefined);
  if (r) return r;

  // HF-02: scene-only; length, order, dialogue, TTS, subtitles belong to a new storyboard version.
  const scope = SCOPE.map((re) => text.match(re)).find(Boolean);
  r = done('HF-02', scope ? rejection('HF-02', 'OUT_OF_SCENE_SCOPE', '장면 피드백으로는 장면 길이·순서·대사·음성·자막을 바꿀 수 없습니다.', '이런 변경은 새 버전 기획(스토리보드 수정)에서 하세요.', scope[0]) : undefined);
  if (r) return r;

  // HF-05: product appearance (commercial or any project with a product).
  const prod = i.hasProduct ? PRODUCT_CHANGE.map((re) => text.match(re)).find(Boolean) : null;
  r = done('HF-05', prod ? rejection('HF-05', 'PRODUCT_LOCKED', '제품 모양·색·로고·패키지는 피드백으로 바꿀 수 없습니다.', '제품 원본 교체는 상품 새 버전 등록으로 하세요. 배경·조명·카메라·비제품 요소만 고칠 수 있습니다.', prod[0]) : undefined);
  if (r) return r;

  // HF-04: no new ad claims beyond the approved subset.
  if (i.commercial) {
    const approved = i.approvedClaimTexts.map(norm);
    const hit = CLAIMS.map((c) => ({ c, m: text.match(c.re) })).find(({ m }) => m && !approved.some((a) => a.includes(norm(m[0]))));
    r = done('HF-04', hit ? rejection('HF-04', `BLOCKED_CLAIM:${hit.c.code}`, `승인되지 않은 광고 주장("${hit.m![0]}")은 피드백으로 넣을 수 없습니다.`, '주장·증빙 화면에서 먼저 claim을 승인받거나, 해당 표현을 빼 주세요.', hit.m![0]) : undefined);
    if (r) return r;
  }
  return { passed: true, checks };
}
