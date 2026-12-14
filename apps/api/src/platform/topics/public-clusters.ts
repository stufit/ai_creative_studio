import type { ObservedSignal } from './public-collection';
import { clusterKey, tokens, type Cluster } from './cluster';
import { gate1, type Blocklist, type GateResult, type GateState } from './gates';
import { discoveryKey } from './public-sources';
import { CATEGORY_LEXICON, GENERIC_WORDS } from './policy';

const CATEGORY_TERMS = new Set(Object.values(CATEGORY_LEXICON).flat());

/** Match whole normalized titles. Only an exact one-word topic can attach to a YouTube keyword cluster. */
export function publicCluster(signal: ObservedSignal): Cluster {
  const title = discoveryKey(signal.evidence.title);
  const keywords = [...new Set(tokens(title.replace(/[()（）\[\]【】]/g, ' ')))];
  const key = /^[\p{L}\p{N}]+$/u.test(title) ? clusterKey([title]) : clusterKey([title]).replace('yt:', 'topic:');
  return { key, keywords, videoIds: [] };
}

export function gatePublicTopic(s: ObservedSignal, keywords: string[], block: Blocklist): GateResult {
  const title = discoveryKey(s.evidence.title).replace(/[()（）\[\]【】]/g, ' ');
  const gate = gate1({ keywords, members: [{ title, categoryId: '', channelTitle: '' }] }, block);
  const uncertain = keywords.filter((k) => !CATEGORY_TERMS.has(k) && !GENERIC_WORDS.has(k));
  // A name or disambiguated title cannot qualify for direct use solely through a category-word hit.
  const qualified = !/[()（）\[\]【】]/.test(s.evidence.title) && title.trim().split(/\s+/).every((k) => CATEGORY_TERMS.has(k) || GENERIC_WORDS.has(k));
  const forbiddenTerms = [...new Set([...gate.forbiddenTerms, ...uncertain])].slice(0, 30);
  if (gate.state === 'PASS' && !qualified) return { ...gate, state: 'HOLD', codes: ['ENTITY_UNRESOLVED'], path: null, forbiddenTerms };
  return { ...gate, forbiddenTerms };
}

const SEVERITY: Record<GateState, number> = { PASS: 0, ABSTRACT_ONLY: 1, HOLD: 2, NOISE: 3, REJECTED: 4 };

export function stricterGate(a: GateResult, b: GateResult): GateResult {
  const strict = SEVERITY[a.state] >= SEVERITY[b.state] ? a : b;
  return { ...strict, codes: [...new Set([...a.codes, ...b.codes])], forbiddenTerms: [...new Set([...a.forbiddenTerms, ...b.forbiddenTerms])].slice(0, 30) };
}
