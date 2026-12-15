import { BRIEF_LIMITS } from '@acs/contracts';
import { articleTopic, discoveryKey, WIKI_AGENT } from './public-sources';
import { readSource, SourceError, type FetchLike } from './source-http';

const WIKI_API = 'https://ko.wikipedia.org/w/api.php';
const MAX_PASSAGES = 12;
const CHAT_MARKER = /<\||\|>|\[(?:\/?INST|\/?SYS)\]/i;

export interface Article {
  title: string;
  revision: string;
  retrievedAt: string;
  extract: string;
}

export interface Passage {
  id: number;
  text: string;
}

/** Resolve the approved topic as a title, using no discovery links or model-generated URLs. */
export async function fetchTopicArticle(label: string, now: () => Date, fetchImpl?: FetchLike): Promise<Article> {
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,79}$/u.test(label) || !articleTopic(label)) {
    throw new SourceError('SOURCES_INSUFFICIENT');
  }
  const url = new URL(WIKI_API);
  url.search = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', prop: 'info|pageprops|extracts',
    exintro: '1', explaintext: '1', exlimit: '1', maxlag: '5', titles: label,
  }).toString();
  const response = await readSource(url, { Accept: 'application/json', 'User-Agent': WIKI_AGENT }, fetchImpl);
  if (!response.ok) throw new SourceError(`HTTP_${response.status}`);
  let data;
  try { data = JSON.parse(response.body); } catch { throw new SourceError('BAD_RESPONSE'); }
  const pages = data?.query?.pages;
  if (data?.error || data?.warnings || !Array.isArray(pages) || pages.length !== 1) throw new SourceError('BAD_RESPONSE');
  const [page] = pages;
  if (page?.missing === true || page?.redirect === true || page?.ns !== 0 || page?.pageprops?.disambiguation !== undefined) {
    throw new SourceError('SOURCES_INSUFFICIENT');
  }
  if (typeof page?.title !== 'string' || typeof page?.extract !== 'string' || !Number.isSafeInteger(page?.lastrevid) || page.lastrevid < 1) {
    throw new SourceError('BAD_RESPONSE');
  }
  if (discoveryKey(page.title) !== discoveryKey(label)) throw new SourceError('TOPIC_MISMATCH');
  if (page.title.length > BRIEF_LIMITS.sourceTitle || !page.extract.trim()) throw new SourceError('SOURCES_INSUFFICIENT');
  return { title: page.title, revision: String(page.lastrevid), retrievedAt: now().toISOString(), extract: page.extract };
}

/** Keep complete source sentences and their literal text. No normalized or model-written quote is saved. */
export function articlePassages(article: Article): Passage[] {
  const sentences = new Intl.Segmenter('ko', { granularity: 'sentence' });
  const passages: Passage[] = [];
  for (const { segment } of sentences.segment(article.extract)) {
    const text = segment.trim();
    if (text.length < 20 || text.length > BRIEF_LIMITS.excerpt || !/[가-힣]/.test(text) || CHAT_MARKER.test(text)) continue;
    passages.push({ id: passages.length + 1, text });
    if (passages.length === MAX_PASSAGES) break;
  }
  return passages;
}
