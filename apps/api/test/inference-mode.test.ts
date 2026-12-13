import { describe, expect, it } from 'vitest';
import { inferenceEnv } from '../src/studio.factory';

describe('ACS_INFERENCE execution mode', () => {
  it('unset keeps the environment as is (legacy)', () => {
    const env = { ACS_RENDERER: 'ffmpeg' };
    expect(inferenceEnv(env)).toEqual({ env, mode: 'legacy' });
  });
  it('mock drops the local worker and the FFmpeg renderer and allows mock providers', () => {
    const { env, mode } = inferenceEnv({ ACS_INFERENCE: 'mock', ACS_LOCAL_INFERENCE_URL: 'http://127.0.0.1:8190', ACS_RENDERER: 'ffmpeg', OTHER: 'x' });
    expect(mode).toBe('mock');
    expect(env).toEqual({ ACS_INFERENCE: 'mock', ACS_ALLOW_MOCK_PROVIDERS: 'true', OTHER: 'x' });
  });
  it('local needs the worker URL, disables mock providers and renders real frames', () => {
    expect(() => inferenceEnv({ ACS_INFERENCE: 'local' })).toThrow(/ACS_LOCAL_INFERENCE_URL/);
    const { env, mode } = inferenceEnv({ ACS_INFERENCE: ' Local ', ACS_LOCAL_INFERENCE_URL: 'http://127.0.0.1:8190', ACS_ALLOW_MOCK_PROVIDERS: 'true' });
    expect(mode).toBe('local');
    expect(env).toMatchObject({ ACS_ALLOW_MOCK_PROVIDERS: 'false', ACS_RENDERER: 'ffmpeg' });
  });
  it('rejects other values', () => {
    expect(() => inferenceEnv({ ACS_INFERENCE: 'cloud' })).toThrow(/local or mock/);
  });
});
