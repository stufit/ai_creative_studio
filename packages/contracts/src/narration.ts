/** Stable selection IDs. Worker profile revisions bind the synthesis settings, including pacing. */
export const SUPERTONIC_VOICES = ['F1', 'F2', 'F3', 'F4', 'F5', 'M1', 'M2', 'M3', 'M4', 'M5'] as const;
export const DEFAULT_NARRATION_VOICE = 'F4';
const COMPARISON_VOICES = ['F4', 'sohee', 'F3', 'M1', 'M2', 'M3'] as const;
const comparisonIds = new Set<string>(COMPARISON_VOICES);
export const EXPLAINER_VOICES = [...COMPARISON_VOICES, ...SUPERTONIC_VOICES.filter((id) => !comparisonIds.has(id))] as const;
export const NARRATION_SAMPLE = '오늘은 빗방울이 생기는 이유를 알아볼게요.';
export const NARRATION_SAMPLE_LIMIT = 80;

export function koreanNarrationVoice(voiceId: string) {
  if (voiceId === 'sohee') return { id: voiceId, label: 'Sohee · 여성 · Qwen3-TTS', modelKey: 'qwen.tts.1.7b.customvoice', firstSeed: 42, requireDeclaredVoice: true };
  if (!(SUPERTONIC_VOICES as readonly string[]).includes(voiceId)) return undefined;
  return { id: voiceId, label: `${voiceId} · ${voiceId.startsWith('F') ? '여성' : '남성'} · Supertonic 3`, modelKey: 'supertonic3.ko', firstSeed: 0, requireDeclaredVoice: false };
}
