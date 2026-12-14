import { randomUUID } from 'node:crypto';
import { DomainError } from '@acs/contracts';
import { Prisma } from '@acs/db';
import { isUuid } from '@acs/persistence';

/**
 * Minimal repository over one platform table (docs/PLATFORM_WEB_DESIGN.md §8). Rows have the same shape as the Prisma
 * model (Date for timestamps), so the in-memory and PostgreSQL implementations are interchangeable.
 *
 * Filters: `where` is equality per field; an array value means "one of". Anything richer (ranges, text search) is done
 * by the caller on the returned rows — the platform is single-operator scale (hundreds of rows per workspace).
 * Every call is scoped to one workspace except `findAnyWorkspace` (public landing lookups only).
 */
export interface Row { id: string; workspaceId: string }
export type Where<T> = { [K in keyof T]?: T[K] | T[K][] };
export interface FindOptions<T> { orderBy?: keyof T & string; desc?: boolean; limit?: number }

export interface Collection<T extends Row> {
  get(workspaceId: string, id: string): Promise<T | undefined>;
  find(workspaceId: string, where?: Where<T>, o?: FindOptions<T>): Promise<T[]>;
  findOne(workspaceId: string, where: Where<T>): Promise<T | undefined>;
  findAnyWorkspace(where: Where<T>, o?: FindOptions<T>): Promise<T[]>;
  /** id and timestamps are filled when missing. A unique-key clash is CONFLICT/DUPLICATE. */
  insert(row: Omit<T, 'id' | 'createdAt' | 'updatedAt'> & Partial<Pick<T, 'id'>> & Partial<Record<'createdAt' | 'updatedAt', Date>>): Promise<T>;
  /** Patch one row of the workspace; a supplied guard restricts the update to the expected row state. */
  update(workspaceId: string, id: string, patch: Partial<T>, guard?: Where<T>): Promise<T>;
  delete(workspaceId: string, id: string): Promise<boolean>;
  count(workspaceId: string, where?: Where<T>): Promise<number>;
}

export interface CollectionSpec<T> {
  name: string;
  /** Unique keys enforced by the in-memory implementation (the database enforces its own). */
  unique?: (keyof T & string)[][];
  /** The model has an updatedAt column. */
  updatedAt?: boolean;
  /** Append-only record (e.g. scene_feedback, HF-08): delete is refused; only these fields may change after insert. */
  appendOnly?: { mutable: (keyof T & string)[] };
}

const duplicate = (name: string) => new DomainError('CONFLICT', `${name}: a row with the same unique key exists`, [], 'DUPLICATE');
const notFound = () => new DomainError('NOT_FOUND', 'Not found');
const changed = () => new DomainError('CONFLICT', 'The row changed; reload', [], 'VERSION_CONFLICT');
const matches = <T>(row: T, where: Where<T> = {}): boolean =>
  Object.entries(where).every(([k, v]) => {
    if (v === undefined) return true;
    const x = (row as Record<string, unknown>)[k];
    return Array.isArray(v) ? v.some((y) => eq(x, y)) : eq(x, v);
  });
const eq = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);
const sortRows = <T>(rows: T[], o: FindOptions<T> = {}): T[] => {
  const key = o.orderBy ?? 'createdAt';
  const out = [...rows].sort((a, b) => {
    const x = (a as Record<string, unknown>)[key], y = (b as Record<string, unknown>)[key];
    const xv = x instanceof Date ? x.getTime() : (x as number | string | null) ?? '', yv = y instanceof Date ? y.getTime() : (y as number | string | null) ?? '';
    return xv < yv ? -1 : xv > yv ? 1 : 0;
  });
  if (o.desc) out.reverse();
  return o.limit ? out.slice(0, o.limit) : out;
};
const clone = <T>(r: T): T => structuredClone(r);
/** Same rule as the database triggers of append-only tables: refuse delete, refuse a change to any non-result field. */
function guardAppendOnly<T>(spec: CollectionSpec<T>, patch?: Partial<T>, cur?: T): void {
  if (!spec.appendOnly) return;
  if (!patch) throw new DomainError('CONFLICT', `${spec.name} is append-only`, [], 'APPEND_ONLY');
  const ignored = ['id', 'workspaceId', 'updatedAt'];
  const bad = Object.entries(patch).filter(([k, v]) => v !== undefined && !ignored.includes(k) && !(spec.appendOnly!.mutable as string[]).includes(k)
    && (!cur || JSON.stringify((cur as Record<string, unknown>)[k]) !== JSON.stringify(v)));
  if (bad.length) throw new DomainError('CONFLICT', `${spec.name}: ${bad.map(([k]) => k).join(', ')} cannot change`, [], 'APPEND_ONLY');
}

export class MemoryCollection<T extends Row> implements Collection<T> {
  private readonly rows = new Map<string, T>();
  constructor(private readonly spec: CollectionSpec<T>, private readonly now: () => Date = () => new Date()) {}
  async get(workspaceId: string, id: string) { const r = this.rows.get(id); return r && r.workspaceId === workspaceId ? clone(r) : undefined; }
  async find(workspaceId: string, where?: Where<T>, o?: FindOptions<T>) {
    return sortRows([...this.rows.values()].filter((r) => r.workspaceId === workspaceId && matches(r, where)), o).map(clone);
  }
  async findOne(workspaceId: string, where: Where<T>) { return (await this.find(workspaceId, where, { limit: 1 }))[0]; }
  async findAnyWorkspace(where: Where<T>, o?: FindOptions<T>) { return sortRows([...this.rows.values()].filter((r) => matches(r, where)), o).map(clone); }
  private clash(row: T, ignoreId?: string): boolean {
    return (this.spec.unique ?? []).some((keys) => [...this.rows.values()].some((r) => r.id !== ignoreId
      && keys.every((k) => (row as Record<string, unknown>)[k] !== null && (row as Record<string, unknown>)[k] !== undefined && eq((r as Record<string, unknown>)[k], (row as Record<string, unknown>)[k]))));
  }
  async insert(input: Parameters<Collection<T>['insert']>[0]) {
    const at = this.now();
    const row = { createdAt: at, ...(this.spec.updatedAt ? { updatedAt: at } : {}), ...input, id: input.id ?? randomUUID() } as unknown as T;
    if (this.rows.has(row.id) || this.clash(row)) throw duplicate(this.spec.name);
    this.rows.set(row.id, clone(row));
    return clone(row);
  }
  async update(workspaceId: string, id: string, patch: Partial<T>, guard?: Where<T>) {
    const cur = this.rows.get(id);
    if (!cur || cur.workspaceId !== workspaceId) throw notFound();
    if (guard && !matches(cur, guard)) throw changed();
    guardAppendOnly(this.spec, patch, cur);
    const next = { ...cur, ...patch, id: cur.id, workspaceId: cur.workspaceId, ...(this.spec.updatedAt ? { updatedAt: this.now() } : {}) } as T;
    if (this.clash(next, id)) throw duplicate(this.spec.name);
    this.rows.set(id, clone(next));
    return clone(next);
  }
  async delete(workspaceId: string, id: string) {
    const cur = this.rows.get(id);
    if (!cur || cur.workspaceId !== workspaceId) return false;
    guardAppendOnly(this.spec);
    return this.rows.delete(id);
  }
  async count(workspaceId: string, where?: Where<T>) { return (await this.find(workspaceId, where)).length; }
}

/** The subset of a Prisma model delegate the collection needs. */
interface Delegate {
  findFirst(a: unknown): Promise<unknown>;
  findMany(a: unknown): Promise<unknown[]>;
  create(a: unknown): Promise<unknown>;
  updateMany(a: unknown): Promise<{ count: number }>;
  deleteMany(a: unknown): Promise<{ count: number }>;
  count(a: unknown): Promise<number>;
}
/**
 * Equality filter → Prisma where. A value for a @db.Uuid column that is not a UUID (a demo fixture id such as `ch_youtube`,
 * a typo in a URL) cannot match any row, and PostgreSQL would reject the comparison (500): such a filter returns null
 * ("matches nothing") instead. In an "one of" list the non-UUID values are dropped.
 */
const toPrismaWhere = (where: Record<string, unknown> = {}, uuidFields: ReadonlySet<string> = new Set()): Record<string, unknown> | null => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(where)) {
    if (v === undefined) continue;
    if (!uuidFields.has(k)) { out[k] = Array.isArray(v) ? { in: v } : v; continue; }
    if (Array.isArray(v)) {
      const ok = v.filter((x) => x === null || isUuid(x));
      if (!ok.length) return null;
      out[k] = { in: ok };
    } else if (v !== null && !isUuid(v)) return null;
    else out[k] = v;
  }
  return out;
};
/** @db.Uuid columns of the model stored in table `table` (from the generated Prisma DMMF). */
export function uuidColumns(table: string): Set<string> {
  const model = Prisma.dmmf.datamodel.models.find((m) => (m.dbName ?? m.name) === table);
  return new Set((model?.fields ?? []).filter((f) => Array.isArray(f.nativeType) && f.nativeType[0] === 'Uuid').map((f) => f.name));
}
/** Nullable JSON columns need Prisma.JsonNull instead of a plain null. */
const toData = (row: Record<string, unknown>, jsonFields: string[]) =>
  Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined).map(([k, v]) => [k, v === null && jsonFields.includes(k) ? Prisma.JsonNull : v]));

export class PrismaCollection<T extends Row> implements Collection<T> {
  private readonly uuidFields: Set<string>;
  constructor(private readonly spec: CollectionSpec<T> & { jsonFields?: string[] }, private readonly d: Delegate) { this.uuidFields = uuidColumns(spec.name); }
  private async guard<R>(fn: () => Promise<R>): Promise<R> {
    try { return await fn(); } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw duplicate(this.spec.name);
      throw e;
    }
  }
  async get(workspaceId: string, id: string) {
    if (!isUuid(workspaceId) || !isUuid(id)) return undefined;
    return ((await this.d.findFirst({ where: { id, workspaceId } })) ?? undefined) as T | undefined;
  }
  async find(workspaceId: string, where?: Where<T>, o: FindOptions<T> = {}) {
    if (!isUuid(workspaceId)) return [];
    return this.findAnyWorkspace({ ...(where ?? {}), workspaceId } as Where<T>, o);
  }
  async findOne(workspaceId: string, where: Where<T>) { return (await this.find(workspaceId, where, { limit: 1 }))[0]; }
  async findAnyWorkspace(where: Where<T>, o: FindOptions<T> = {}) {
    const w = toPrismaWhere(where as Record<string, unknown>, this.uuidFields);
    if (!w) return [];
    return (await this.d.findMany({ where: w, orderBy: { [o.orderBy ?? 'createdAt']: o.desc ? 'desc' : 'asc' }, take: o.limit })) as T[];
  }
  async insert(input: Parameters<Collection<T>['insert']>[0]) {
    return this.guard(async () => (await this.d.create({ data: toData({ ...input, id: input.id ?? randomUUID() } as Record<string, unknown>, this.spec.jsonFields ?? []) })) as T);
  }
  async update(workspaceId: string, id: string, patch: Partial<T>, guard?: Where<T>) {
    const { id: _i, workspaceId: _w, createdAt: _c, updatedAt: _u, ...data } = patch as Record<string, unknown>;
    if (this.spec.appendOnly) guardAppendOnly(this.spec, data as Partial<T>, await this.get(workspaceId, id));
    return this.guard(async () => {
      const where = toPrismaWhere({ ...guard, id, workspaceId }, this.uuidFields);
      const n = where ? await this.d.updateMany({ where, data: toData(data, this.spec.jsonFields ?? []) }) : { count: 0 };
      if (n.count !== 1) throw guard && await this.get(workspaceId, id) ? changed() : notFound();
      return (await this.get(workspaceId, id))!;
    });
  }
  async delete(workspaceId: string, id: string) {
    guardAppendOnly(this.spec);
    if (!isUuid(id) || !isUuid(workspaceId)) return false;
    return (await this.d.deleteMany({ where: { id, workspaceId } })).count === 1;
  }
  async count(workspaceId: string, where?: Where<T>) {
    if (!isUuid(workspaceId)) return 0;
    const w = toPrismaWhere({ ...(where ?? {}), workspaceId } as Record<string, unknown>, this.uuidFields);
    return w ? this.d.count({ where: w }) : 0;
  }
}
