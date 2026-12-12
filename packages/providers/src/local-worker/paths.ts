import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { LocalWorkerError } from './errors';
import { OBJECT_KEY, SAFE_ID, SHA256_HEX } from './wire';

export const LOCAL_ARTIFACT_SCHEME = 'acs-local://';

/** PROTOCOL.md §1/§6 defaults: `$ACS_LOCAL_HOME` (default `~/AIStudio`) → `artifacts/` and `staging/inputs/`. */
export function localWorkerDirs(env: Record<string, string | undefined> = process.env): { home: string; artifactDir: string; stagingDir: string } {
  const home = resolve(env.ACS_LOCAL_HOME || resolve(homedir(), 'AIStudio'));
  return {
    home,
    artifactDir: resolve(env.ACS_LOCAL_ARTIFACT_DIR || resolve(home, 'artifacts')),
    stagingDir: resolve(env.ACS_LOCAL_STAGING_DIR || resolve(home, 'staging/inputs')),
  };
}

const invalid = (message: string, code = 'INVALID_ARTIFACT_URI') => new LocalWorkerError(message, { code, status: 0 });

/** `jobs/<workerJobId>/<role>.<ext>` → `acs-local://jobs/<workerJobId>/<role>.<ext>`. Rejects keys outside the schema pattern. */
export function localArtifactUri(objectKey: string): string {
  if (!OBJECT_KEY.test(objectKey) || objectKey.split('/').some((s) => s === '.' || s === '..')) throw invalid('Artifact object key is not a safe relative key');
  return `${LOCAL_ARTIFACT_SCHEME}${objectKey}`;
}

/**
 * Resolve an `acs-local://<objectKey>` URI to an absolute path under `artifactDir`.
 * Throws for another scheme, an absolute or dot-segment key, or anything that would resolve outside the root.
 */
export function localArtifactPath(artifactDir: string, uri: string): string {
  if (typeof uri !== 'string' || !uri.startsWith(LOCAL_ARTIFACT_SCHEME)) throw invalid('Not an acs-local:// artifact URI');
  const key = uri.slice(LOCAL_ARTIFACT_SCHEME.length);
  if (!OBJECT_KEY.test(key) || key.split('/').some((s) => s === '.' || s === '..')) throw invalid('Artifact URI does not name a safe relative object key');
  const root = resolve(artifactDir);
  const path = resolve(root, key);
  if (!path.startsWith(root + sep)) throw invalid('Artifact URI escapes the artifact directory');
  return path;
}

const MIME_EXT: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm',
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/flac': 'flac',
  'application/json': 'json',
};
/** File extension for a staged input, from its MIME type or, failing that, from a file name / storage key. */
export function extForInput(mime?: string | null, nameOrKey?: string | null): string | undefined {
  const byMime = mime ? MIME_EXT[mime.split(';')[0]!.trim().toLowerCase()] : undefined;
  if (byMime) return byMime;
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(nameOrKey ?? '');
  return m ? m[1]!.toLowerCase() : undefined;
}

export type StageSource = { bytes: Uint8Array } | { path: string };

async function fileSha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/**
 * Copy one input asset to `<stagingDir>/<assetId>.<ext>` (PROTOCOL.md §6): written under a dot-prefixed temp name and
 * renamed, so the worker never sees a partial file. The content hash is checked while copying; a mismatch stages nothing.
 * A regular file that is already there with the same content is not rewritten. Other `<assetId>.<otherExt>` files are
 * removed afterwards: the worker answers INVALID_ASSET when it finds more than one file for an asset ID.
 */
export async function stageInputFile(stagingDir: string, assetId: string, ext: string, source: StageSource, expectedSha256: string): Promise<string> {
  const bad = (message: string) => new LocalWorkerError(message, { code: 'INVALID_ASSET', status: 0 });
  if (!SAFE_ID.test(assetId)) throw bad('Input asset ID contains characters outside [A-Za-z0-9_-]');
  const cleanExt = ext.replace(/^\./, '').toLowerCase();
  if (!/^[a-z0-9]{1,8}$/.test(cleanExt)) throw bad(`Input asset ${assetId} has an unusable file extension`);
  if (!SHA256_HEX.test(expectedSha256)) throw bad(`Input asset ${assetId} has no valid sha256`);
  const root = resolve(stagingDir);
  await mkdir(root, { recursive: true });
  const name = `${assetId}.${cleanExt}`;
  const target = resolve(root, name);
  const temp = resolve(root, `.tmp-${randomBytes(8).toString('hex')}-${assetId}`);
  // Already staged with the right content: leave it alone (a queued job re-checks this very file before it starts).
  const unchanged = await lstat(target).then((st) => st.isFile() && fileSha256(target).then((h) => h === expectedSha256), () => false);
  if (!unchanged) try {
    const hash = createHash('sha256');
    if ('bytes' in source) {
      hash.update(source.bytes);
      await writeFile(temp, source.bytes, { flag: 'wx' });
    } else {
      const input = createReadStream(source.path);
      input.on('data', (chunk) => hash.update(chunk));
      await pipeline(input, createWriteStream(temp, { flags: 'wx' }));
    }
    const actual = hash.digest('hex');
    if (actual !== expectedSha256) throw bad(`Input asset ${assetId} content does not match its recorded sha256`);
    await rename(temp, target);
  } catch (e) {
    await rm(temp, { force: true });
    if (e instanceof LocalWorkerError) throw e;
    throw bad(`Input asset ${assetId} could not be staged: ${e instanceof Error ? e.message : String(e)}`);
  }
  for (const other of await readdir(root)) {
    if (other !== name && other.startsWith(`${assetId}.`)) await rm(resolve(root, other), { force: true });
  }
  return target;
}
