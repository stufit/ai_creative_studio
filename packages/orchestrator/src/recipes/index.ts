/**
 * Code-defined ad recipes (APPROVED_GENERATIVE, project.input.adRecipeId). A recipe fixes everything a creative director
 * decided for one ad: the shots on the beat grid, the keyframe prompts with the registered product photo each one edits,
 * the motion prompts, the narration lines, captions, claim titles, music and sound effects. The engine runs it like any
 * other plan: every keyframe, clip and narration line is generated through the router and the worker, checked, and can be
 * regenerated; nothing in a recipe is model output. See docs/SCENE_QUALITY.md ("광고 레시피").
 *
 * Product photos are referenced by view: each view is the variant's registered original photo of the matching angle
 * (VIEW_ANGLES; ProductVersion variant referenceImages). Prompts are fixed,
 * reviewed text; claim titles must equal the approved text of one of the project's claims (checked by the engine).
 */
import type { BeatShot } from '@acs/render';

export const PRODUCT_VIEWS = ['BACK', 'THREE_QUARTER', 'SIDE', 'FRONT'] as const;
export type ProductView = (typeof PRODUCT_VIEWS)[number];
/** Registered photo angles (catalog ANGLES) that can stand for a view. */
export const VIEW_ANGLES: Readonly<Record<ProductView, readonly string[]>> = {
  BACK: ['BACK'], THREE_QUARTER: ['THREE_QUARTER'], SIDE: ['LEFT', 'RIGHT'], FRONT: ['FRONT'],
};
/** view → registered asset ID; a view is missing when no photo, or more than one photo, has one of its angles. */
export type ViewAssets = Partial<Record<ProductView, string>>;
export function recipeViewAssets(refs: readonly { assetId: string; angle: string }[]): { views: ViewAssets; ambiguous: ProductView[] } {
  const views: ViewAssets = {}, ambiguous: ProductView[] = [];
  for (const v of PRODUCT_VIEWS) {
    const m = refs.filter((r) => VIEW_ANGLES[v].includes(r.angle));
    if (m.length === 1) views[v] = m[0]!.assetId;
    else if (m.length > 1) ambiguous.push(v);
  }
  return { views, ambiguous };
}

export interface RecipeShot {
  shotId: string; sceneId: string; startMs: number; durationMs: number;
  /** clip: keyframe → video; still: the keyframe itself; frame: one frame of another shot's clip, held. */
  kind: 'clip' | 'still' | 'frame';
  zoom: BeatShot['zoom']; grade: BeatShot['grade'];
  /** Slow-down of the clip inside its slot (>1: the early, cleanest part of the clip fills the slot). */
  stretch?: number;
  /** Registered product photo the keyframe edits (IMAGE_EDIT source and product-check reference). */
  view?: ProductView;
  /**
   * Keyframe: FLUX.2 Klein edit of the product photo. seeds[0] first, the next seed after a failed product check.
   * marks: printed marks the shot plan turns toward the camera; the product check requires each to be read (OCR).
   */
  keyframe?: { prompt: string; seeds: number[]; marks?: string[] };
  /** Clip: LTX image-to-video from the keyframe. seeds[generationNo] (the scene-QA retry uses the next seed). */
  video?: { prompt: string; seeds: number[]; durationMs: number };
  fromShot?: string; frameIndex?: number;
}
export interface RecipeScene {
  sceneId: string; startMs: number; durationMs: number;
  purpose: 'HOOK' | 'PROBLEM' | 'SETUP' | 'DEMO' | 'PRODUCT_REVEAL' | 'CTA';
  /** tts: text sent to TTS (punctuation tuned for pacing); caption: words shown on screen; expected: what STT must hear. */
  line: { tts: string; caption: string; expected: string; highlight: string[]; seeds: number[]; atMs: number; captionEndMs: number };
  /** Approved claim text shown as a title in this scene (must match a project claim verbatim). */
  claimText?: string;
  /** Short storyboard description (fixed text). */
  visual: string;
}
export interface AdRecipe {
  id: string; title: string; durationSec: number; language: string; bpm: number;
  /** productCheck: deterministic keyframe product check (Apple Vision); quality: scene QA of the clips. */
  profiles: { keyframe: string; video: string; tts: string; quality: string; stt: string; productCheck: string };
  /** Default narration voice and the voices the TTS profile offers (project.input.voiceProfileId picks one). */
  voice: { voiceProfileId: string; voices: string[] };
  keyframeSize: { width: number; height: number };
  scenes: RecipeScene[]; shots: RecipeShot[];
  sfx: { atMs: number; sound: 'servo' | 'click' | 'whoosh' | 'tak' | 'ding' | 'boing' | 'shutter' | 'pop'; gain: number }[];
  music: { preset: 'lofi-up-sting-120'; seed: number; gain: number };
  tags: { startMs: number; endMs: number; y: number; lines: string[] }[];
  cta: { atMs: number; text: string };
  /** Spellings STT may use for the same spoken words (normalised text, e.g. a number word and its digit). */
  sttEquivalents: [string, string][];
}

/** Supertonic seeds per line (the first passes the STT round trip at the profile speed; the rest are fallbacks). */
/**
 * Narration seeds per line (Supertonic 3 F4, speed 1.3, total_steps 8): the takes whose Whisper round trip was CER 0 come
 * first, ordered by closeness to the median speaking rate (8.79 syl/s), then the rest as fallbacks. Measured 2026-12-13,
 * ~/AIStudio/reports/osmo-pocket-4/v2/tts/pacing_variants/A_sp1.3 (docs/SCENE_QUALITY.md, "광고 레시피").
 */
const TTS_SEEDS = { s01: [3, 4, 7, 2, 0, 1, 5, 6, 8, 9], s02: [0, 7, 2, 1, 3, 4, 5, 6, 8, 9], s03: [3, 9, 0, 1, 2, 4, 5, 6, 7, 8], s04: [4, 9, 0, 5, 2, 8, 1, 3, 6, 7], s05: [0, 1, 8, 4, 7, 3, 9, 2, 5, 6], s06: [0, 4, 1, 2, 3, 5, 6, 7, 8, 9], s07: [3, 1, 0, 2, 4, 5, 6, 7, 8, 9], s08: [6, 0, 7, 8, 3, 1, 2, 4, 5, 9], s09: [1, 9, 5, 8, 4, 2, 3, 0, 6, 7], s10: [0, 3, 4, 2, 5, 9, 1, 8, 6, 7], s11: [9, 0, 4, 5, 8, 7, 3, 1, 2, 6], s12: [9, 7, 3, 1, 4, 0, 5, 2, 6, 8], s13: [8, 5, 7, 3, 0, 1, 2, 4, 6, 9], s14: [0, 7, 6, 1, 2, 3, 4, 5, 8, 9] };

/** The take keeps 60 ms of lead-in (trimSilence.padBeforeMs): placing it 60 ms early puts the first syllable on the cut. */
const LEAD_MS = 60;
const line = (tts: string, caption: string, highlight: string[], cutMs: number, captionEndMs: number, seeds: number[], expected = caption) =>
  ({ tts, caption, expected, highlight, atMs: Math.max(0, cutMs - LEAD_MS), captionEndMs, seeds });

/** Concept 1 of docs/OSMO_POCKET4_AD_V2_PLAN.md: "Saturday 2 pm, the camera wants to go out" (30 s, 120 BPM). */
export const OSMO_POCKET4_CONCEPT1: AdRecipe = {
  id: 'osmo-pocket4-concept1',
  title: '[내부 테스트·게시 금지] 토요일 두 시, 얘가 나가자고 한다',
  durationSec: 30, language: 'ko', bpm: 120,
  profiles: { keyframe: 'flux2.klein4b.mlx', video: 'ltx25.mlx.q8', tts: 'supertonic3.ko', quality: 'qwen35.9b.mlx.quality', stt: 'whisper.local', productCheck: 'applevision.productcheck' },
  voice: { voiceProfileId: 'F4', voices: ['F1', 'F2', 'F3', 'F4', 'F5', 'M1', 'M2', 'M3', 'M4', 'M5'] },
  keyframeSize: { width: 704, height: 1280 },
  scenes: [
    { sceneId: 's01', startMs: 0, durationMs: 1500, purpose: 'HOOK', visual: 'The camera on a bedroom desk turns its head toward the viewer.', line: line('잠깐, 얘 방금 나 쳐다봤어?', '잠깐, 얘 방금 나 쳐다봤어?', ['쳐다봤어'], 0, 1500, TTS_SEEDS.s01) },
    { sceneId: 's02', startMs: 1500, durationMs: 2000, purpose: 'PROBLEM', visual: 'Saturday afternoon, someone lies under a blanket behind the camera.', line: line('토요일 두 시, 난 누워 있고', '토요일 두 시, 난 누워 있고', ['토요일'], 1500, 3500, TTS_SEEDS.s02) },
    { sceneId: 's03', startMs: 3500, durationMs: 2000, purpose: 'PROBLEM', visual: 'The camera faces the sunny window.', line: line('얘는 자꾸 창밖을 봐.', '얘는 자꾸 창밖을 봐', ['창밖을'], 3500, 5500, TTS_SEEDS.s03) },
    { sceneId: 's04', startMs: 5500, durationMs: 2000, purpose: 'SETUP', visual: 'Getting up and grabbing the camera.', line: line('알았어, 나간다고!', '알았어, 나간다고!', ['나간다고'], 5500, 7500, TTS_SEEDS.s04) },
    { sceneId: 's05', startMs: 7500, durationMs: 2000, purpose: 'DEMO', visual: 'The camera held in one hand at the door.', line: line('오? 한 손에 쏙.', '오, 한 손에 쏙?', ['쏙'], 7500, 9500, TTS_SEEDS.s05) },
    { sceneId: 's06', startMs: 9500, durationMs: 2000, purpose: 'DEMO', visual: 'At a cafe table.', line: line('카페도 가고', '카페도 가고', ['카페도'], 9500, 11500, TTS_SEEDS.s06) },
    { sceneId: 's07', startMs: 11500, durationMs: 2000, purpose: 'DEMO', visual: 'A walk in the park.', line: line('산책도 하고,', '산책도 하고', ['산책도'], 11500, 13500, TTS_SEEDS.s07) },
    { sceneId: 's08', startMs: 13500, durationMs: 2000, purpose: 'DEMO', visual: 'Filming oneself with the screen facing forward.', claimText: '본체 앞면의 화면', line: line('근데 자꾸 나를 찍게 돼', '근데 자꾸 나를 찍게 돼', ['나를'], 13500, 15500, TTS_SEEDS.s08) },
    { sceneId: 's09', startMs: 15500, durationMs: 2500, purpose: 'DEMO', visual: 'Checking the screen and smiling.', line: line('어? 나 좀 괜찮은데?', '어? 나 좀 괜찮은데?', ['괜찮은데'], 15500, 18000, TTS_SEEDS.s09) },
    { sceneId: 's10', startMs: 18000, durationMs: 2000, purpose: 'DEMO', visual: 'Back home in the evening.', line: line('집에 와서 보니까', '집에 와서 보니까', [], 18000, 20000, TTS_SEEDS.s10) },
    { sceneId: 's11', startMs: 20000, durationMs: 2500, purpose: 'DEMO', visual: 'Watching the day back on the screen.', line: line('오늘 하루, 영화 한 편이네', '오늘 하루, 영화 한 편이네', ['영화'], 20000, 22500, TTS_SEEDS.s11) },
    { sceneId: 's12', startMs: 22500, durationMs: 2500, purpose: 'DEMO', visual: 'The camera on the desk turns toward the viewer again.', line: line('설마… 내일도 나가자고?', '설마… 내일도 나가자고?', ['내일도'], 22500, 25000, TTS_SEEDS.s12) },
    { sceneId: 's13', startMs: 25000, durationMs: 2000, purpose: 'PRODUCT_REVEAL', visual: 'Hero shot of the camera.', claimText: '짐벌에 달린 카메라', line: line('짐벌 카메라. 오즈모 포켓 포!', '짐벌 카메라, 오즈모 포켓4', ['포켓4'], 25000, 27500, TTS_SEEDS.s13) },
    { sceneId: 's14', startMs: 27000, durationMs: 3000, purpose: 'CTA', visual: 'Packshot of the camera with the call to action.', line: line('자세한 건 프로필에서!', '', [], 27500, 30000, TTS_SEEDS.s14, '자세한 건 프로필에서') },
  ],
  shots: [
  {"shotId": "s01a", "sceneId": "s01", "startMs": 0, "durationMs": 750, "kind": "clip", "zoom": "push", "grade": "NATURAL", "view": "BACK", "keyframe": {"prompt": "The camera stands on a light wooden bedroom desk seen from behind, the diagonal-textured grip with the dji logo facing the viewer. Cozy bedroom background softly blurred, white wall and window, soft late-morning daylight from the right. Keep the black gimbal camera exactly as in the reference photo: same shape, proportions, matte black body, gimbal head and arm, screen, buttons, orange lanyard bead, and the same logos and text in the same places. Remove all background objects, cables and monitors from the original photo. Photorealistic, natural lighting, shallow depth of field, vertical 9:16.", "seeds": [11, 111]}, "video": {"prompt": "Very slow push-in toward the small black gimbal camera standing on the desk. The camera body and its head stay perfectly still. Soft daylight, quiet bedroom, gentle dust in the air.", "seeds": [42, 1042], "durationMs": 2000}},
  {"shotId": "s01b", "sceneId": "s01", "startMs": 750, "durationMs": 750, "kind": "still", "zoom": "punch", "grade": "NATURAL", "view": "FRONT", "keyframe": {"prompt": "The camera stands on the same light wooden bedroom desk, front side with the screen facing the viewer, close-up, slightly lower angle. Cozy bedroom background softly blurred, white wall and window, soft late-morning daylight from the right. Keep the black gimbal camera exactly as in the reference photo: same shape, proportions, matte black body, gimbal head and arm, screen, buttons, orange lanyard bead, and the same logos and text in the same places. Remove all background objects, cables and monitors from the original photo. Photorealistic, natural lighting, shallow depth of field, vertical 9:16.", "seeds": [12, 112]}},
  {"shotId": "s02", "sceneId": "s02", "startMs": 1500, "durationMs": 2000, "kind": "clip", "zoom": "push", "grade": "NATURAL", "view": "SIDE", "keyframe": {"prompt": "The camera stands at the front edge of a light wooden bedside desk, side view showing the vertical POCKET 4 text. In the soft-focus background an unmade bed with a beige blanket and a person's bare feet sticking out from under it, face not visible. Warm afternoon light through sheer curtains. Keep the black gimbal camera exactly as in the reference photo: same shape, proportions, matte black body, gimbal head and arm, screen, buttons, the short thin black cord with one small orange bead at its end (no strap, no wide band, nothing attached to the gimbal head or arm), and the same logos and text in the same places. Remove all background objects, cables and monitors from the original photo. Photorealistic, natural lighting, shallow depth of field, vertical 9:16.", "seeds": [31, 131], "marks": ["POCKET 4"]}, "video": {"prompt": "Very slow push-in toward the gimbal camera on the desk. In the blurred background the bare feet under the blanket wiggle slightly. The camera stays perfectly still. Warm afternoon light, curtains sway gently.", "seeds": [42, 1042], "durationMs": 2000}},
  {"shotId": "s03", "sceneId": "s03", "startMs": 3500, "durationMs": 2000, "kind": "clip", "zoom": "push", "grade": "NATURAL", "view": "THREE_QUARTER", "keyframe": {"prompt": "The camera stands on a wooden windowsill desk in a bright bedroom, three-quarter front view, a strong beam of morning sunlight falls across it from the window on the left, visible dust particles floating in the sunbeam, blurred green trees outside. Keep the black gimbal camera exactly as in the reference photo: same shape, proportions, matte black body, gimbal head and arm, screen, buttons, orange lanyard bead, and the same logos and text in the same places. Remove all background objects, cables and monitors from the original photo. Photorealistic, natural lighting, shallow depth of field, vertical 9:16.", "seeds": [14, 114]}, "video": {"prompt": "Dust particles drift slowly through the bright sunbeam. The light gently brightens across the gimbal camera. Very slow push-in. The camera stays still and keeps its exact shape.", "seeds": [42, 1042], "durationMs": 2000}},
  {"shotId": "s04", "sceneId": "s04", "startMs": 5500, "durationMs": 2000, "kind": "clip", "zoom": "none", "grade": "NATURAL", "stretch": 1.2, "view": "BACK", "keyframe": {"prompt": "The camera stands on a light wooden bedroom desk seen from behind, the textured grip with the dji logo facing the viewer, placed slightly left of center with empty space on the right. Soft daylight, blurred cozy bedroom. Make sure the back side shows the diagonal-textured grip pattern and the small dji logo near the bottom, exactly like the reference. Keep the black gimbal camera exactly as in the reference photo: same shape, proportions, matte black body, gimbal head and arm, screen, buttons,  and the same logos and text in the same places. Remove all background objects, cables and monitors from the original photo. Photorealistic, natural lighting, shallow depth of field, vertical 9:16.", "seeds": [41, 141]}, "video": {"prompt": "A right hand enters from the right side of the frame and gently grips the black camera body on the desk. The camera keeps its exact shape and logo. Soft daylight, static camera.", "seeds": [42, 1042], "durationMs": 2000}},
  {"shotId": "s05", "sceneId": "s05", "startMs": 7500, "durationMs": 2000, "kind": "clip", "zoom": "push", "grade": "NATURAL", "view": "SIDE", "keyframe": {"prompt": "A person's right hand holds the camera at chest height on a sunny residential alley in Seoul, side view showing the vertical POCKET 4 text and the screen, the whole device fits in one hand. Blurred alley with plants and warm afternoon sunlight. Keep the black gimbal camera exactly as in the reference photo: same shape, proportions, matte black body, gimbal head and arm, screen, buttons, the short thin black cord with one small orange bead at its end (no strap, no wide band, nothing attached to the gimbal head or arm), and the same logos and text in the same places. Remove all background objects, cables and monitors from the original photo. Photorealistic, natural lighting, shallow depth of field, vertical 9:16.", "seeds": [33, 133], "marks": ["POCKET 4"]}, "video": {"prompt": "Gentle handheld drift, the hand holds the gimbal camera steady in the foreground. Leaves and light move softly in the blurred alley. Very slow push-in. Sunny afternoon.", "seeds": [42, 1042], "durationMs": 2000}},
  {"shotId": "s06", "sceneId": "s06", "startMs": 9500, "durationMs": 2000, "kind": "clip", "zoom": "push", "grade": "NATURAL", "view": "FRONT", "keyframe": {"prompt": "The camera stands on a wooden cafe table by a big window, front side with the screen facing the viewer, next to a ceramic cup of latte with heart latte art and a croissant on a plate. Warm golden afternoon window light, blurred cafe interior with plants, no people. Keep the black gimbal camera exactly as in the reference photo: same shape, proportions, matte black body, gimbal head and arm, screen, buttons, orange lanyard bead, and the same logos and text in the same places. Remove all background objects, cables and monitors from the original photo. Photorealistic, natural lighting, shallow depth of field, vertical 9:16.", "seeds": [17, 117]}, "video": {"prompt": "Steam rises gently from the latte. Very slow camera orbit to the right by a few degrees around the gimbal camera on the table. The camera stays still and keeps its exact shape. Warm window light.", "seeds": [42, 1042], "durationMs": 2000}},
  {"shotId": "s07", "sceneId": "s07", "startMs": 11500, "durationMs": 2000, "kind": "clip", "zoom": "none", "grade": "NATURAL", "view": "BACK", "keyframe": {"prompt": "First-person view in a park at golden hour: a person's hand holds the camera forward at waist height, the back side with the textured grip and the dji logo facing the viewer, gimbal head pointing ahead down a wide empty park path with big trees far away. Keep the black gimbal camera exactly as in the reference photo: same shape, proportions, matte black body, gimbal head and arm, screen, buttons, the short thin black cord with one small orange bead at its end (no strap, no wide band, nothing attached to the gimbal head or arm), and the same logos and text in the same places. Remove all background objects, cables and monitors from the original photo. Photorealistic, natural lighting, shallow depth of field, vertical 9:16.", "seeds": [34, 134]}, "video": {"prompt": "Slow steady forward movement along the park path, the hand and the gimbal camera stay in the same place in the frame. Trees and path move smoothly toward the viewer. Golden evening light.", "seeds": [42, 1042], "durationMs": 2000}},
  {"shotId": "s08", "sceneId": "s08", "startMs": 13500, "durationMs": 2000, "kind": "clip", "zoom": "push", "grade": "NATURAL", "view": "FRONT", "keyframe": {"prompt": "Close-up in a green park: a person's hand holds the camera with its front screen facing the viewer. The screen shows a small bright live selfie preview of a smiling woman in her late twenties with long wavy brown hair and a black top, standing outdoors in a park. Soft daylight, blurred green background. Keep the black gimbal camera exactly as in the reference photo: same shape, proportions, matte black body, gimbal head and arm, screen, buttons, the short thin black cord with one small orange bead at its end (no strap, no wide band), and the same logos and text in the same places. Remove all background objects, cables and monitors from the original photo. Photorealistic, natural lighting, shallow depth of field, vertical 9:16.", "seeds": [19, 119]}, "video": {"prompt": "Very slow push-in toward the screen. The hand stays steady. The tiny person on the screen smiles. Soft daylight, leaves sway in the blurred background.", "seeds": [42, 1042], "durationMs": 2000}},
  {"shotId": "s09", "sceneId": "s09", "startMs": 15500, "durationMs": 2500, "kind": "clip", "zoom": "push", "grade": "NATURAL", "stretch": 1.4, "view": "SIDE", "keyframe": {"prompt": "Golden-hour park: in the sharp foreground a hand at arm's length holds the camera, side view showing the vertical POCKET 4 text; behind it a young person laughing, face softly out of focus and partly turned away, hair lit by the low sun, warm lens flare. The lower end of the camera is hidden inside the hand; no strap, no lanyard visible. Keep the black gimbal camera exactly as in the reference photo: same shape, proportions, matte black body, gimbal head and arm, screen, buttons,  and the same logos and text in the same places. Remove all background objects, cables and monitors from the original photo. Photorealistic, natural lighting, shallow depth of field, vertical 9:16.", "seeds": [42, 142], "marks": ["POCKET 4"]}, "video": {"prompt": "Very slow camera orbit to the left by a few degrees around the gimbal camera held in the foreground. The person in the background laughs softly. A warm lens flare sweeps across. The camera keeps its exact shape.", "seeds": [42, 1042], "durationMs": 2667}},
  {"shotId": "s10", "sceneId": "s10", "startMs": 18000, "durationMs": 2000, "kind": "clip", "zoom": "push", "grade": "NATURAL", "view": "THREE_QUARTER", "keyframe": {"prompt": "Night at home: the camera stands on a wooden desk next to a warm desk lamp that lights it from the left, three-quarter front view showing the screen, cool blue window light from behind, cozy room, the camera is clearly lit and visible. Keep the black gimbal camera exactly as in the reference photo: same shape, proportions, matte black body, gimbal head and arm, screen, buttons, orange lanyard bead, and the same logos and text in the same places. Remove all background objects, cables and monitors from the original photo. Photorealistic, natural lighting, shallow depth of field, vertical 9:16.", "seeds": [21, 121]}, "video": {"prompt": "Very slow push-in toward the gimbal camera on the desk. The warm lamp light glows softly. Everything else stays still. Cozy night.", "seeds": [42, 1042], "durationMs": 2000}},
  {"shotId": "s11", "sceneId": "s11", "startMs": 20000, "durationMs": 2500, "kind": "clip", "zoom": "push", "grade": "NATURAL", "view": "FRONT", "keyframe": {"prompt": "Close-up of the camera held in a hand at night in a dim warm room, its front screen brightly shows a golden sunset scene in a park, the screen glow lights the fingers. The lower end of the camera is hidden inside the hand; no strap, no lanyard visible. Keep the black gimbal camera exactly as in the reference photo: same shape, proportions, matte black body, gimbal head and arm, screen, buttons,  and the same logos and text in the same places. Remove all background objects, cables and monitors from the original photo. Photorealistic, natural lighting, shallow depth of field, vertical 9:16.", "seeds": [41, 141]}, "video": {"prompt": "Slow push-in toward the glowing screen. The sunset scene on the screen moves gently. The hand stays steady. Dim warm room.", "seeds": [42, 1042], "durationMs": 2667}},
  {"shotId": "s12a", "sceneId": "s12", "startMs": 22500, "durationMs": 1250, "kind": "clip", "zoom": "push", "grade": "NATURAL", "view": "BACK", "keyframe": {"prompt": "Evening bedroom: the camera stands on a desk in the foreground seen from behind, textured grip with the dji logo facing the viewer, a blurred bed in the background with a young woman lying under a blanket, only her long wavy brown hair spread on the pillow is visible, her face is hidden in the pillow and turned away. Warm dim lamp light. Keep the black gimbal camera exactly as in the reference photo: same shape, proportions, matte black body, gimbal head and arm, screen, buttons, short thin black cord with one small orange bead at its end (no strap, no wide band), and the same logos and text in the same places. Remove all background objects, cables and monitors from the original photo. Photorealistic, natural lighting, shallow depth of field, vertical 9:16.", "seeds": [23, 123]}, "video": {"prompt": "Very slow push-in toward the gimbal camera on the desk. The person under the blanket in the background pulls the blanket up slightly. The camera stays still. Dim warm lamp light.", "seeds": [42, 1042], "durationMs": 2000}},
  {"shotId": "s12b", "sceneId": "s12", "startMs": 23750, "durationMs": 1250, "kind": "still", "zoom": "punch", "grade": "NATURAL", "view": "FRONT", "keyframe": {"prompt": "Evening bedroom: the camera stands on the desk in the foreground, front side with the screen facing the viewer, close-up from a low angle, a blurred bed in the background with a young woman under a blanket, only her long wavy brown hair on the pillow is visible, face hidden. Warm dim lamp light. Keep the black gimbal camera exactly as in the reference photo: same shape, proportions, matte black body, gimbal head and arm, screen, buttons, short thin black cord with one small orange bead at its end (no strap, no wide band), and the same logos and text in the same places. Remove all background objects, cables and monitors from the original photo. Photorealistic, natural lighting, shallow depth of field, vertical 9:16.", "seeds": [24, 124]}},
  {"shotId": "s13", "sceneId": "s13", "startMs": 25000, "durationMs": 2500, "kind": "clip", "zoom": "push", "grade": "HERO", "view": "FRONT", "keyframe": {"prompt": "Premium hero product photo: the camera stands upright on a dark matte surface in a deep charcoal studio, front view showing the screen, joystick, red record button and the OSMO lettering on the lower panel, dramatic soft rim light from both sides, centered with empty space above and below. Keep the black gimbal camera exactly as in the reference photo: same shape, proportions, matte black body, gimbal head and arm, screen, buttons, orange lanyard bead, and the same logos and text in the same places. Remove all background objects, cables and monitors from the original photo. Photorealistic, natural lighting, shallow depth of field, vertical 9:16.", "seeds": [25, 125]}, "video": {"prompt": "Very slow push-in toward the gimbal camera, then hold. The lighting stays constant: soft studio key light, the matte black body stays matte black, no flare, no glow, no light from the lens. The camera keeps its exact shape, screen and logos.", "seeds": [43, 1043], "durationMs": 2667}},
  {"shotId": "s14", "sceneId": "s14", "startMs": 27500, "durationMs": 2500, "kind": "frame", "zoom": "pull", "grade": "HERO", "fromShot": "s13", "frameIndex": 64},
  ],
  sfx: [
    { atMs: 720, sound: 'servo', gain: 0.3 }, { atMs: 750, sound: 'tak', gain: 0.5 }, { atMs: 1450, sound: 'whoosh', gain: 0.35 },
    { atMs: 3600, sound: 'servo', gain: 0.18 }, { atMs: 7000, sound: 'tak', gain: 0.6 }, { atMs: 7300, sound: 'whoosh', gain: 0.5 },
    { atMs: 8300, sound: 'pop', gain: 0.5 }, { atMs: 10100, sound: 'shutter', gain: 0.8 }, { atMs: 12100, sound: 'shutter', gain: 0.8 },
    { atMs: 13450, sound: 'click', gain: 0.6 }, { atMs: 16400, sound: 'ding', gain: 0.35 }, { atMs: 20300, sound: 'ding', gain: 0.3 },
    { atMs: 23720, sound: 'servo', gain: 0.3 }, { atMs: 23750, sound: 'boing', gain: 0.3 }, { atMs: 24850, sound: 'whoosh', gain: 0.5 },
    { atMs: 27500, sound: 'pop', gain: 0.5 },
  ],
  music: { preset: 'lofi-up-sting-120', seed: 3, gain: 0.32 },
  tags: [
    { startMs: 13800, endMs: 15500, y: 1395, lines: ['본체 앞면의 화면'] },
    { startMs: 27600, endMs: 30000, y: 1250, lines: ['DJI Osmo Pocket 4', '짐벌에 달린 카메라'] },
  ],
  cta: { atMs: 27900, text: '자세한 정보는 프로필 링크에서' },
  sttEquivalents: [['두시', '2시'], ['포켓포', '포켓4']],
};

export const AD_RECIPES: Readonly<Record<string, AdRecipe>> = { [OSMO_POCKET4_CONCEPT1.id]: OSMO_POCKET4_CONCEPT1 };
export const adRecipe = (id: string | undefined): AdRecipe | undefined => (id ? AD_RECIPES[id] : undefined);

/** Normalised text for the STT round trip: letters and digits only, recipe equivalents applied. */
export function sttNormalise(text: string, equivalents: readonly [string, string][]): string {
  let t = [...text].filter((ch) => /[\p{L}\p{N}]/u.test(ch)).join('');
  for (const [from, to] of equivalents) t = t.split(from).join(to);
  return t;
}
/** Character error rate (Levenshtein distance / reference length) of normalised texts. */
export function characterErrorRate(reference: string, heard: string): number {
  const r = [...reference], h = [...heard];
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (r[i - 1] === h[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[h.length]! / Math.max(1, r.length);
}

/** The registered product photo of a view. */
export function viewAsset(view: ProductView, views: ViewAssets): string | undefined {
  return views[view];
}
/** The shots whose keyframe shows the product of a scene (the frame shot's source clip counts for its scene). */
export function sceneShots(recipe: AdRecipe, sceneId: string): RecipeShot[] {
  return recipe.shots.filter((s) => s.sceneId === sceneId);
}
/** Problems that keep a recipe from running for this project; empty when it can run. */
export function recipeIssues(recipe: AdRecipe, o: { durationSec: number; language: string; references: readonly { assetId: string; angle: string }[]; claimTexts: readonly string[]; voiceProfileId?: string }): string[] {
  const issues: string[] = [];
  if (o.voiceProfileId && !recipe.voice.voices.includes(o.voiceProfileId)) issues.push(`AD_RECIPE_VOICE:${o.voiceProfileId}`);
  if (o.durationSec !== recipe.durationSec) issues.push(`AD_RECIPE_DURATION:${o.durationSec}!=${recipe.durationSec}`);
  if (o.language.slice(0, 2) !== recipe.language) issues.push(`AD_RECIPE_LANGUAGE:${o.language}`);
  const { views, ambiguous } = recipeViewAssets(o.references);
  const used = new Set(recipe.shots.flatMap((s) => (s.view ? [s.view] : [])));
  for (const v of PRODUCT_VIEWS) if (used.has(v) && !views[v]) issues.push(`${ambiguous.includes(v) ? 'AD_RECIPE_PRODUCT_VIEW_AMBIGUOUS' : 'AD_RECIPE_PRODUCT_VIEW_MISSING'}:${v}`);
  for (const s of recipe.scenes) if (s.claimText && !o.claimTexts.includes(s.claimText)) issues.push(`AD_RECIPE_CLAIM_NOT_APPROVED:${s.sceneId}`);
  for (const t of recipe.tags) for (const l of t.lines.slice(1)) if (!o.claimTexts.includes(l)) issues.push(`AD_RECIPE_TAG_NOT_APPROVED:${t.startMs}`);
  return issues;
}

/**
 * The storyboard of a recipe (deterministic): one scene per narration line, all GENERATIVE (APPROVED_GENERATIVE: the product
 * is drawn by the image model from the registered photo and checked against it), each bound to the registered photos its
 * shots edit. Claim titles become onScreenText with the claim's ID; the CTA scene carries the CTA text.
 */
export function recipeStoryboard(recipe: AdRecipe, o: { views: ViewAssets; claims: readonly { claimId: string; approvedText: string }[] }) {
  return {
    schemaVersion: '2.0' as const, title: recipe.title, durationMs: recipe.durationSec * 1000,
    scenes: recipe.scenes.map((s) => {
      const shots = sceneShots(recipe, s.sceneId);
      const source = (shot: RecipeShot): RecipeShot => (shot.kind === 'frame' ? recipe.shots.find((x) => x.shotId === shot.fromShot)! : shot);
      const pictured = shots.map(source);
      const views = [...new Set(pictured.map((x) => x.view!))];
      const claim = s.claimText ? o.claims.find((c) => c.approvedText === s.claimText) : undefined;
      return {
        sceneId: s.sceneId, startMs: s.startMs, durationMs: s.durationMs, purpose: s.purpose, characterIds: [],
        visualDescription: s.visual, dialogue: s.line.tts,
        imagePrompt: pictured[0]!.keyframe!.prompt, videoPrompt: pictured.find((x) => x.video)?.video?.prompt ?? '',
        productAssetIds: views.map((v) => viewAsset(v, o.views)!).filter(Boolean),
        claimIds: claim ? [claim.claimId] : [],
        renderStrategy: 'GENERATIVE' as const,
        onScreenText: s.purpose === 'CTA' ? recipe.cta.text : s.claimText ?? '',
        fictionalDepiction: false, audioStrategy: 'TTS' as const,
      };
    }),
  };
}
