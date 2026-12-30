import { type Scene, type Storyboard, hashJson, sha256Hex } from '@acs/contracts';
import { DELIVERY_SPEC, type MediaProbe } from '@acs/quality';
import type { BeatEdit } from './beat';

export interface Transform2D { x: number; y: number; scale: number; rotationDeg: number }

/**
 * LOCKED_COMPOSITE (commerce design §4): the registered product original is placed with a uniform 2D transform only;
 * its pixels are never regenerated. The manifest records the exact source hash so compliance can verify fidelity.
 */
export interface CompositeManifest {
  sceneId: string; productAssetId: string; sourceSha256: string; backgroundSha256: string | null; occlusionSha256?: string;
  transform: Transform2D; strategy: Scene['renderStrategy'];
}
export interface CompositeOutput { manifest: CompositeManifest; sha256: string; uri: string; durationMs: number }

export interface CompositeInput {
  scene: Scene; productAssetId: string; sourceBytes: Uint8Array; backgroundSha256: string | null;
  backgroundBytes?: Uint8Array; occlusionBytes?: Uint8Array; transform?: Transform2D;
  /** A generated backdrop by URI (renderer resolves it and checks `backgroundSha256`); used when `backgroundBytes` is absent. */
  backgroundUri?: string;
}
export function lockedComposite(i: CompositeInput): CompositeOutput {
  const manifest: CompositeManifest = {
    sceneId: i.scene.sceneId, productAssetId: i.productAssetId, sourceSha256: sha256Hex(i.sourceBytes),
    backgroundSha256: i.backgroundSha256,
    ...(i.occlusionBytes && { occlusionSha256: sha256Hex(i.occlusionBytes) }), transform: i.transform ?? { x: 0.5, y: 0.55, scale: 0.6, rotationDeg: 0 },
    strategy: i.scene.renderStrategy,
  };
  const sha256 = hashJson(manifest);
  return { manifest, sha256, uri: `composite://${i.scene.sceneId}/${sha256.slice(0, 24)}`, durationMs: i.scene.durationMs };
}

export interface EditClip { sceneId: string; startMs: number; durationMs: number; sourceUri: string; sourceSha256: string; audioUri?: string; audioSha256?: string; onScreenText: string; zOrder: number }
export interface EditSpec {
  templateVersion: string; width: number; height: number; fps: number; durationMs: number;
  clips: EditClip[];
  /** Policy-template text, never LLM output. */
  disclosures: { code: string; text: string }[];
  caption: string;
  cta: { destinationId: string; text: string } | null;
  /** Licensed soundtrack laid under the whole timeline (project.input.audioAssetId). */
  soundtrack: { assetId: string; sha256: string } | null;
  safeZoneProfile: string;
  /**
   * Recipe ads: a beat-grid shot timeline with word-level captions, synthesized music and SFX (see beat.ts). When present
   * the renderer cuts the video from these shots and the clips above only describe the narration scenes.
   */
  beat?: BeatEdit;
}
export const EDIT_TEMPLATE_VERSION = 'edit-template-1';

export function buildEditSpec(i: {
  storyboard: Storyboard; sceneMedia: Record<string, { uri: string; sha256: string; audioUri?: string; audioSha256?: string }>;
  disclosures: { code: string; text: string }[]; caption: string; cta: EditSpec['cta']; soundtrack?: EditSpec['soundtrack'];
}): EditSpec {
  const clips = i.storyboard.scenes.map((s, z) => {
    const m = i.sceneMedia[s.sceneId];
    if (!m) throw new Error(`No media for scene ${s.sceneId}`);
    return { sceneId: s.sceneId, startMs: s.startMs, durationMs: s.durationMs, sourceUri: m.uri, sourceSha256: m.sha256, audioUri: m.audioUri, audioSha256: m.audioSha256, onScreenText: s.onScreenText, zOrder: z };
  });
  return { templateVersion: EDIT_TEMPLATE_VERSION, ...DELIVERY_SPEC, durationMs: i.storyboard.durationMs, clips, disclosures: i.disclosures, caption: i.caption, cta: i.cta, soundtrack: i.soundtrack ?? null, safeZoneProfile: 'shorts-reels-v1' };
}

/** `mock`: produced by MockRenderer (the probe describes the requested spec, not a measured file). */
export interface RenderOutput { sha256: string; uri: string; bytes: number; probe: MediaProbe; editSpecHash: string; mock?: boolean }
export interface Renderer {
  render(spec: EditSpec, soundtrackBytes?: Uint8Array): Promise<RenderOutput>;
  composite?(input: CompositeInput): Promise<CompositeOutput>;
}

/** Writes a playable stand-in file for a mock render; undefined = no file (the placeholder output is used). */
export type MockVideoWriter = (input: { editSpecHash: string; durationMs: number; fps: number }) => Promise<{ uri: string; sha256: string; bytes: number } | undefined>;

/**
 * Phase-1 renderer: deterministic placeholder output + a probe derived from the edit spec. Not a real composition.
 * With a `video` writer (see mockVideoWriter) the placeholder is a real, playable MP4 of the render's duration (a test
 * pattern), so the review player can require a full watch against an actual file; the probe still describes the spec.
 */
export class MockRenderer implements Renderer {
  constructor(private readonly o: { video?: MockVideoWriter } = {}) {}
  async render(spec: EditSpec): Promise<RenderOutput> {
    const editSpecHash = hashJson(spec);
    const body = new TextEncoder().encode(`MOCK-RENDER-${editSpecHash}`);
    const durationMs = spec.clips.reduce((t, c) => t + c.durationMs, 0);
    const probe = { width: spec.width, height: spec.height, fps: spec.fps, durationMs, videoCodec: 'h264', audioCodec: 'aac', decodedOk: true };
    const file = await this.o.video?.({ editSpecHash, durationMs, fps: spec.fps }).catch(() => undefined);
    if (file) return { ...file, editSpecHash, probe, mock: true };
    return { sha256: sha256Hex(body), uri: `render://${editSpecHash.slice(0, 24)}`, bytes: body.length, editSpecHash, probe, mock: true };
  }
}

// Real renderer (P1-RENDER-FFMPEG). `MockRenderer` above stays the default; the integrator selects `FfmpegRenderer`.
export * from './errors';
export * from './process';
export * from './probe';
export * from './text';
export * from './beat';
export * from './ffmpeg-renderer';
export * from './mock-video';
export * from './optics';
