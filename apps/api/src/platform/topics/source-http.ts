const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const HOSTS = new Set(['www.googleapis.com', 'trends.google.com', 'wikimedia.org', 'ko.wikipedia.org']);

export type FetchLike = (url: string, init: { signal: AbortSignal; redirect: 'error'; headers: Record<string, string> }) =>
  Promise<{ ok: boolean; status: number; text(): Promise<string>; body?: ReadableStream<Uint8Array> | null }>;

export class SourceError extends Error {
  constructor(readonly code: string) { super(code); }
}

/** Fetch only fixed provider endpoints. The limit applies to decoded response bytes, including streamed bodies. */
export async function readSource(url: URL, headers: Record<string, string>, fetchImpl: FetchLike = fetch) {
  if (url.protocol !== 'https:' || !HOSTS.has(url.host) || url.username || url.password) throw new SourceError('HOST_NOT_ALLOWED');
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await fetchImpl(url.href, { headers, signal, redirect: 'error' });
    let body = '';
    if (response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let bytes = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_BYTES) {
            void reader.cancel().catch(() => undefined);
            throw new SourceError('TOO_LARGE');
          }
          body += decoder.decode(value, { stream: true });
        }
        body += decoder.decode();
      } finally {
        reader.releaseLock();
      }
    } else {
      body = await response.text();
      if (Buffer.byteLength(body) > MAX_BYTES) throw new SourceError('TOO_LARGE');
    }
    return { ok: response.ok, status: response.status, body };
  } catch (e) {
    if (e instanceof SourceError) throw e;
    throw new SourceError(signal.aborted || (e as Error)?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK');
  }
}
