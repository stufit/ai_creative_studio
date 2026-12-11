import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

/** Where asset bytes live. PostgreSQL only stores the key, hash and size (architecture §9: object storage). */
export interface AssetBlobStore { read(key: string): Promise<Uint8Array | undefined> }

/** Local-directory blob store for development and tests. Keys can never resolve outside the root. */
export class LocalAssetStore implements AssetBlobStore {
  private readonly root: string;
  constructor(root: string) { this.root = resolve(root); }
  private path(key: string): string {
    const p = resolve(this.root, key);
    if (!p.startsWith(this.root + sep)) throw new Error('Asset key escapes the storage root');
    return p;
  }
  async read(key: string): Promise<Uint8Array | undefined> {
    try { return new Uint8Array(await readFile(this.path(key))); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
  }
  async write(key: string, bytes: Uint8Array): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, bytes);
  }
}
