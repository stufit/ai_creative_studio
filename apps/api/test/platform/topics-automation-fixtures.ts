import type { Actor } from '@acs/orchestrator';
import type { PlatformContext } from '../../src/platform/context';
import { kstDay } from '../../src/platform/topics/collect';
import type { FetchLike } from '../../src/platform/topics/source-http';
import { approveTopic } from '../../src/platform/topics/topics.service';

export async function seedReadyTopic(ctx: PlatformContext, actor: Actor, label: string, durationSec: number) {
  const now = ctx.now(), workspaceId = actor.workspaceId;
  const candidate = await ctx.store.topicCandidates.insert({
    workspaceId, day: kstDay(now), clusterKey: `test-${label}`, label, keywords: [label], category: 'SCIENCE',
    path: 'DIRECT', gateState: 'PASS', gateCodes: [], policyVersion: 'test', state: 'READY', score: 95, scoreJson: {},
    sourceKeys: ['WIKIPEDIA_KO_TOP'], evidenceJson: [{ url: 'https://outside.example/untrusted' }], forbiddenTerms: [],
    firstSeenAt: now, lastSeenAt: now, expiresAt: new Date(now.getTime() + 86_400_000), signalStrength: null,
    validationJson: null, velocity: null, version: 1,
  });
  const angle = await ctx.store.topicAngles.insert({
    workspaceId, candidateId: candidate.id, position: 1, format: 'NARRATED_EXPLAINER', durationSec,
    title: `${label}가 보이는 이유`, hook: '빛은 왜 꺾일까요?', beatsJson: ['배경', '빛', '굴절', '반사', '정리'],
    shortability: 'ONE_FACT', modelRef: 'test', state: 'DRAFT', checkCodes: [], forbiddenTerms: [],
  });
  return { candidate, angle };
}

export async function readyTopic(ctx: PlatformContext, actor: Actor, label = '무지개', options: { durationSec?: number; voiceProfileId?: string; keyframeSource?: 'MANUAL_UPLOAD' } = {}) {
  const { durationSec = 25, voiceProfileId, keyframeSource } = options;
  const { candidate, angle } = await seedReadyTopic(ctx, actor, label, durationSec);
  const approval = await approveTopic(ctx, actor, candidate.id, { angleId: angle.id, version: candidate.version, voiceProfileId, keyframeSource });
  return approval.brief;
}

const sentences = [
  '무지개는 공기 중에 떠 있는 물방울과 햇빛이 만날 때 생긴다.',
  '햇빛이 물방울에 들어가면서 빛의 진행 방향이 굴절로 바뀐다.',
  '굴절되어 들어온 빛이 물방울의 내부에서 반사된다.',
  '물방울이 프리즘처럼 작용해 햇빛이 여러 색으로 나뉜다.',
  '무지개는 하늘에서 다양한 색을 띠는 반원 모양으로 보인다.',
];
export const claimOutput = {
  result: 'READY',
  claims: ['물방울에 햇빛이 닿아요', '빛이 들어올 때 꺾여요', '물방울 안에서 빛이 반사돼요', '빛이 여러 색으로 나뉘어요', '하늘에 반원으로 보여요']
    .map((claim, i) => ({ claim, passageId: i + 1 })),
};
export const fakeArticle = (title = '무지개', extract = sentences.join(' ')) => JSON.stringify({
  query: { pages: [{ ns: 0, title, lastrevid: 123, pageprops: {}, extract }] },
});
export const articleFetch: FetchLike = async () => ({ ok: true, status: 200, text: async () => fakeArticle() });
export const supportedClaims = { claims: claimOutput.claims.map((_, i) => ({ id: `s0${i + 2}`, verdict: 'SUPPORTED' })) };
export const answerOutput = {
  result: 'READY',
  answer: { claim: claimOutput.claims[4]!.claim, passageIds: [5] },
};
export const stepOutput = { result: 'READY', claims: claimOutput.claims.slice(0, 4) };
export const fakeComplete = async (prompt: string) => {
  if (prompt.startsWith('Answer the approved hook')) return answerOutput;
  if (prompt.startsWith('Verify')) return { result: 'ALIGNED' };
  if (prompt.startsWith('You check a short Korean explainer script')) return supportedClaims;
  return stepOutput;
};
