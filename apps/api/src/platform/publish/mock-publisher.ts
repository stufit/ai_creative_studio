import { createHash } from 'node:crypto';
import type { Publisher } from '@acs/orchestrator';

/**
 * Development publisher (flags.publishing.adapter === 'mock'). No network: it returns a deterministic fake external id
 * derived from the idempotency key, so the same render × channel always gets the same id (A27, never double-post).
 * `failChannelIds` lets tests and demos simulate a platform refusal.
 */
export class MockPublisher implements Publisher {
  readonly calls: { channelId: string; platform: string; renderSha256: string; idempotencyKey: string }[] = [];
  constructor(private readonly failChannelIds: ReadonlySet<string> = new Set()) {}
  async publish(input: Parameters<Publisher['publish']>[0]): Promise<{ externalPostId: string }> {
    this.calls.push({ channelId: input.channelId, platform: input.platform, renderSha256: input.renderSha256, idempotencyKey: input.idempotencyKey });
    if (this.failChannelIds.has(input.channelId)) throw new Error('MOCK_REFUSED');
    const id = createHash('sha256').update(input.idempotencyKey).digest('hex').slice(0, 16);
    return { externalPostId: `mock-${input.platform.toLowerCase()}-${id}` };
  }
}
