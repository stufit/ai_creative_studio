import type { Format, Scene, Storyboard } from '@acs/contracts';

export interface MockScriptOptions {
  format: Format;
  durationSec: number;
  topic: string;
  commercial: boolean;
  productAssetIds?: string[];
  claims?: { claimId: string; approvedText: string }[];
  ctaText?: string;
  /** STATIC_MOTION project: every scene is the real product photo with pan/zoom; nothing is generated. */
  staticOnly?: boolean;
  /** DANCE with a licensed soundtrack (project.input.audioAssetId). */
  hasLicensedAudio?: boolean;
  /** Test hook: inject a spoken line into the first scene (e.g. a fake testimonial). */
  injectDialogue?: string;
  /** Test hook: render the product scene generatively instead of from the locked original. */
  generativeProductScene?: boolean;
}

const blank = (sceneId: string, startMs: number, durationMs: number): Scene => ({
  sceneId, startMs, durationMs, purpose: 'HOOK', characterIds: [], visualDescription: '', dialogue: '', imagePrompt: '',
  videoPrompt: '', productAssetIds: [], claimIds: [], renderStrategy: 'GENERATIVE', onScreenText: '',
  fictionalDepiction: true, audioStrategy: 'SILENT',
});

/** Deterministic storyboard a real SCRIPT model would produce. Fixture text only; no real claims are invented. */
export function mockStoryboard(o: MockScriptOptions): Storyboard {
  const total = o.durationSec * 1000;
  const scenes: Scene[] = [];
  if (o.format === 'DANCE') {
    const n = Math.ceil(o.durationSec / 10);
    const base = Math.floor(o.durationSec / n) * 1000;
    let t = 0;
    for (let i = 0; i < n; i++) {
      const d = i === n - 1 ? total - t : base;
      scenes.push({
        ...blank(`d${i + 1}`, t, d), purpose: i === 0 ? 'HOOK' : i === n - 1 ? 'ENDING' : 'SETUP',
        visualDescription: `허락된 안무 구간 ${i + 1}/${n} (가상 캐릭터)`, videoPrompt: 'fictional character performs the licensed reference choreography',
        motion: `segment-${i + 1}`, audioStrategy: o.hasLicensedAudio ? 'LICENSED_AUDIO' : 'SILENT',
      });
      t += d;
    }
  } else {
    // Ad layout: generated (or static) story scenes, then real-product reveal and packshot+CTA.
    const d = o.durationSec;
    const reveal = d >= 20 ? 6 : Math.max(1, Math.floor(d * 0.2));
    const cta = d >= 20 ? 5 : Math.max(1, Math.floor(d * 0.2));
    const story = d - reveal - cta;
    const n = Math.max(3, Math.ceil(story / 10));
    const base = Math.floor(story / n), extra = story - base * n;
    const durations = [...Array.from({ length: n }, (_, k) => (base + (k < extra ? 1 : 0)) * 1000), reveal * 1000, cta * 1000];
    let t = 0;
    durations.forEach((ms, i) => {
      const product = i >= n;
      const s: Scene = { ...blank(`s${i + 1}`, t, ms), purpose: product ? (i === n ? 'PRODUCT_REVEAL' : 'CTA') : i === 0 ? 'HOOK' : i === 1 ? 'PROBLEM' : 'DEMO' };
      if (product || o.staticOnly) {
        // STATIC_MOTION: the untouched product photo with pan/zoom only. LOCKED_COMPOSITE: cut-out over a background.
        s.renderStrategy = o.staticOnly ? 'STATIC_MOTION' : o.generativeProductScene && i === n ? 'GENERATIVE' : 'LOCKED_COMPOSITE';
        s.productAssetIds = [...(o.productAssetIds ?? [])];
        s.visualDescription = o.staticOnly ? '실제 제품 사진 패닝·줌' : '실제 제품 원본 합성';
        s.camera = o.staticOnly ? (i % 2 ? 'slow zoom in' : 'slow pan') : undefined;
        s.fictionalDepiction = false;
        if (i === n) { s.claimIds = (o.claims ?? []).map((c) => c.claimId); s.onScreenText = (o.claims ?? []).map((c) => c.approvedText).join(' · '); }
        else if (i === n + 1) s.onScreenText = o.ctaText ?? '제품 정보는 프로필에서';
        if (s.renderStrategy === 'GENERATIVE') s.imagePrompt = 'generated product';
        if (s.camera === undefined) delete s.camera;
      } else {
        s.visualDescription = `가상 연출: ${o.topic}`;
        s.imagePrompt = 'fictional setting, no real product';
        s.videoPrompt = 'slow camera motion';
        s.onScreenText = 'AI 연출';
      }
      if (i === 1) { s.dialogue = '매일 쓰는 물건, 조금 더 특별할 수 없을까요?'; s.audioStrategy = 'TTS'; }
      scenes.push(s);
      t += ms;
    });
    if (o.injectDialogue) { scenes[0]!.dialogue = o.injectDialogue; scenes[0]!.audioStrategy = 'TTS'; }
  }
  return { schemaVersion: '2.0', title: o.topic.slice(0, 60), durationMs: total, scenes };
}
