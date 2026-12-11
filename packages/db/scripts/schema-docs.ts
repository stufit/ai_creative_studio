/**
 * Table/column documentation tooling. Source of truth: prisma/schema-comments.txt
 *
 *   sql <name>   validate the descriptions against the live database and write a COMMENT ON migration
 *   md           write docs/DB_SCHEMA.md from the live catalog (comments are read back from the database)
 *   check        fail when any table, column or enum is undocumented or its comment differs from the source file
 *
 * Needs DATABASE_URL (run through the package scripts, which load ../../.env).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';

const PKG = resolve(__dirname, '..');
const SOURCE = resolve(PKG, 'prisma/schema-comments.txt');
const MD = resolve(PKG, '../../docs/DB_SCHEMA.md');
const USAGE = { WRITE: '사용 중', READ: '읽기 전용', RESERVED: '미사용(예약)' } as const;
type Usage = keyof typeof USAGE;

interface TableDoc { name: string; usage: Usage; text: string; group: string; columns: Map<string, string> }
interface Docs { groups: { name: string; text: string }[]; tables: TableDoc[]; enums: Map<string, string>; defaults: Map<string, string> }

function parse(): Docs {
  const docs: Docs = { groups: [], tables: [], enums: new Map(), defaults: new Map() };
  let table: TableDoc | undefined, group = '';
  for (const [i, raw] of readFileSync(SOURCE, 'utf8').split('\n').entries()) {
    const line = raw.trim();
    const bad = (m: string): never => { throw new Error(`${SOURCE}:${i + 1}: ${m}`); };
    if (!line) continue;
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^@default (\w+) = (.+)$/))) { docs.defaults.set(m[1]!, m[2]!); continue; }
    if ((m = line.match(/^@group (.+?) \| (.+)$/))) { group = m[1]!; docs.groups.push({ name: group, text: m[2]! }); table = undefined; continue; }
    if ((m = line.match(/^!enum (\w+) = (.+)$/))) { docs.enums.set(m[1]!, m[2]!); continue; }
    if ((m = line.match(/^# (\w+) \| (WRITE|READ|RESERVED) \| (.+)$/))) {
      if (!group) bad('table before any @group');
      table = { name: m[1]!, usage: m[2] as Usage, text: m[3]!, group, columns: new Map() };
      docs.tables.push(table); continue;
    }
    if (line.startsWith('#')) continue; // plain comment
    if ((m = line.match(/^(\w+) = (.+)$/))) { if (!table) bad('column before any table'); table!.columns.set(m[1]!, m[2]!); continue; }
    bad(`cannot parse: ${line}`);
  }
  return docs;
}

const tableComment = (t: TableDoc) => `[${USAGE[t.usage]}] ${t.text}`;
const columnComment = (d: Docs, t: TableDoc, c: string) => t.columns.get(c) ?? d.defaults.get(c);
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

interface Col { table: string; column: string; type: string; nullable: boolean; def: string | null; comment: string | null; pos: number }
async function catalog(db: PrismaClient) {
  const cols = await db.$queryRawUnsafe<Col[]>(`
    SELECT c.relname AS "table", a.attname AS "column", format_type(a.atttypid, a.atttypmod) AS "type", NOT a.attnotnull AS "nullable",
           pg_get_expr(d.adbin, d.adrelid) AS "def", col_description(c.oid, a.attnum) AS "comment", a.attnum::int AS "pos"
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations' ORDER BY c.relname, a.attnum`);
  const tables = await db.$queryRawUnsafe<{ table: string; comment: string | null }[]>(`
    SELECT c.relname AS "table", obj_description(c.oid, 'pg_class') AS "comment" FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations' ORDER BY 1`);
  const enums = await db.$queryRawUnsafe<{ name: string; values: string[]; comment: string | null }[]>(`
    SELECT t.typname AS "name", array_agg(e.enumlabel ORDER BY e.enumsortorder)::text[] AS "values", obj_description(t.oid, 'pg_type') AS "comment"
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace JOIN pg_enum e ON e.enumtypid = t.oid WHERE n.nspname = 'public' GROUP BY t.oid, t.typname ORDER BY 1`);
  const cons = await db.$queryRawUnsafe<{ table: string; name: string; kind: string; def: string; cols: string[]; ref: string | null }[]>(`
    SELECT c.relname AS "table", k.conname AS "name", k.contype::text AS "kind", pg_get_constraintdef(k.oid) AS "def",
           (SELECT array_agg(a.attname ORDER BY u.ord)::text[] FROM unnest(k.conkey) WITH ORDINALITY u(num, ord) JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.num) AS "cols",
           r.relname AS "ref"
    FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_class r ON r.oid = k.confrelid
    WHERE n.nspname = 'public' AND c.relname <> '_prisma_migrations' ORDER BY c.relname, k.conname`);
  const uniq = await db.$queryRawUnsafe<{ table: string; name: string; cols: string[] }[]>(`
    SELECT c.relname AS "table", i.relname AS "name",
           (SELECT array_agg(a.attname ORDER BY u.ord)::text[] FROM unnest(x.indkey::int2[]) WITH ORDINALITY u(num, ord) JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = u.num) AS "cols"
    FROM pg_index x JOIN pg_class c ON c.oid = x.indrelid JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND x.indisunique AND NOT x.indisprimary AND c.relname <> '_prisma_migrations' ORDER BY 1, 2`);
  const trig = await db.$queryRawUnsafe<{ table: string; name: string }[]>(`
    SELECT c.relname AS "table", t.tgname AS "name" FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND NOT t.tgisinternal ORDER BY 1, 2`);
  return { cols, tables, enums, cons, uniq, trig };
}
type Catalog = Awaited<ReturnType<typeof catalog>>;

/** Every problem that makes the source file and the database disagree about WHAT exists. */
function coverage(d: Docs, c: Catalog): string[] {
  const out: string[] = [];
  const byName = new Map(d.tables.map((t) => [t.name, t]));
  for (const t of c.tables) if (!byName.has(t.table)) out.push(`table ${t.table}: no description`);
  for (const t of d.tables) if (!c.tables.some((x) => x.table === t.name)) out.push(`table ${t.name}: described but not in the database`);
  for (const col of c.cols) { const t = byName.get(col.table); if (t && !columnComment(d, t, col.column)) out.push(`column ${col.table}.${col.column}: no description`); }
  for (const t of d.tables) for (const k of t.columns.keys()) if (!c.cols.some((x) => x.table === t.name && x.column === k)) out.push(`column ${t.name}.${k}: described but not in the database`);
  for (const e of c.enums) if (!d.enums.has(e.name)) out.push(`enum ${e.name}: no description`);
  for (const k of d.enums.keys()) if (!c.enums.some((e) => e.name === k)) out.push(`enum ${k}: described but not in the database`);
  return out;
}

function sql(d: Docs, c: Catalog): string {
  const L: string[] = [
    '-- Table, column and enum descriptions (visible in DataGrip and other tools).',
    '-- GENERATED from prisma/schema-comments.txt by scripts/schema-docs.ts — edit that file, not this one.',
    '-- Comments only: no data or structure changes.', '',
  ];
  for (const t of d.tables) {
    L.push(`COMMENT ON TABLE "${t.name}" IS ${lit(tableComment(t))};`);
    for (const col of c.cols.filter((x) => x.table === t.name)) L.push(`COMMENT ON COLUMN "${t.name}"."${col.column}" IS ${lit(columnComment(d, t, col.column)!)};`);
    L.push('');
  }
  for (const e of c.enums) L.push(`COMMENT ON TYPE "${e.name}" IS ${lit(d.enums.get(e.name)!)};`);
  return `${L.join('\n')}\n`;
}

function mismatches(d: Docs, c: Catalog): string[] {
  const out = coverage(d, c);
  const byName = new Map(d.tables.map((t) => [t.name, t]));
  for (const t of c.tables) { const doc = byName.get(t.table); if (doc && t.comment !== tableComment(doc)) out.push(`table ${t.table}: database comment differs from the source file`); }
  for (const col of c.cols) { const doc = byName.get(col.table); if (doc && col.comment !== (columnComment(d, doc, col.column) ?? null)) out.push(`column ${col.table}.${col.column}: database comment differs from the source file`); }
  for (const e of c.enums) if (e.comment !== (d.enums.get(e.name) ?? null)) out.push(`enum ${e.name}: database comment differs from the source file`);
  return out;
}

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
const shortType = (t: string) => t.replace('timestamp(6) with time zone', 'timestamptz').replace('timestamp(3) without time zone', 'timestamp').replace(/"/g, '');
const shortDefault = (s: string | null) => (s === null ? '' : `\`${s.replace(/::[\w" ]+(\[\])?/g, '').replace(/'/g, "'")}\``);

function markdown(d: Docs, c: Catalog): string {
  const L: string[] = [];
  const counts = { WRITE: 0, READ: 0, RESERVED: 0 };
  for (const t of d.tables) counts[t.usage] += 1;
  L.push('# 데이터베이스 테이블 설계서', '',
    '> 이 문서는 생성된 파일이다. 설명의 원본은 `packages/db/prisma/schema-comments.txt`이고, 타입·제약·키는 실제 데이터베이스 카탈로그에서 읽어 온다.',
    '> 고치려면 원본 파일을 수정한 뒤 `pnpm --filter @acs/db docs:comments <이름>`(COMMENT ON 마이그레이션 생성) → `pnpm db:migrate` → `pnpm --filter @acs/db docs:md` 순으로 실행한다.',
    '> 같은 설명이 `COMMENT ON`으로 DB에 들어 있어 DataGrip 등에서도 그대로 보인다.', '',
    `대상: PostgreSQL 17 · 테이블 ${d.tables.length}개 · enum ${c.enums.length}개 · 컬럼 ${c.cols.length}개`, '',
    '## 1. 읽는 법', '',
    '| 표시 | 뜻 |', '|---|---|',
    `| **사용 중** (${counts.WRITE}개) | 지금 런타임이 읽고 쓴다 |`,
    `| **읽기 전용** (${counts.READ}개) | 지금 런타임이 읽기만 한다. 데이터는 데모 시드로 넣으며 등록 API는 다음 단계(P1-PRODUCT-API)에서 만든다 |`,
    `| **미사용(예약)** (${counts.RESERVED}개) | 스키마만 있고 아직 어떤 코드도 쓰지 않는다 |`,
    '| PK / FK → 테이블 / UQ | 기본 키 / 외래 키와 그 대상 / 유일 제약에 포함 |', '',
    '공통 규칙', '',
    '- **테넌시**: 업무 테이블은 모두 `workspace_id`를 갖고, 다른 업무 테이블을 가리키는 FK는 `(workspace_id, 대상_id)` 복합 키다. 다른 워크스페이스의 행은 DB 수준에서 참조할 수 없다. `users`, `workspaces`, `model_registry`, `webhook_events`만 전역이다.',
    '- **삭제**: 모든 FK는 `ON DELETE RESTRICT`다. 참조되는 행은 지울 수 없다.',
    '- **ID**: 모든 기본 키는 UUID다.',
    '- **시각**: 모두 `timestamptz`(UTC 저장)다.',
    '- **금액**: 원화는 정수(원), 외화는 최소 단위 또는 100만분의 1 USD 정수다. 부동소수점을 쓰지 않는다.',
    '- **불변·추가 전용**: 일부 테이블은 트리거로 수정·삭제가 막혀 있다(각 테이블의 "트리거" 항목).',
    '- **JSON 컬럼**: 구조가 자주 바뀌거나 통째로 읽는 값이다. 내용은 각 컬럼 설명에 적었다.', '',
    '## 2. 전체 구조', '',
    '```mermaid', 'erDiagram',
    '  workspaces ||--o{ memberships : "구성원"', '  users ||--o{ memberships : "역할"',
    '  workspaces ||--o{ projects : "소유"',
    '  rights_records ||--o{ assets : "사용 권리"',
    '  brands ||--o{ brand_versions : "버전"', '  products ||--o{ product_versions : "버전"',
    '  brand_versions ||--o{ product_versions : "브랜드 가이드"',
    '  product_versions ||--o{ product_variants : "옵션(SKU)"', '  product_variants ||--o{ product_assets : "실물 사진"', '  assets ||--o{ product_assets : "파일"',
    '  product_versions ||--o{ product_claims : "승인 문구"', '  product_versions ||--o{ offers : "가격 스냅샷"',
    '  product_versions ||--o{ campaigns : "광고 대상"', '  campaigns ||--o{ projects : "광고 프로젝트"',
    '  projects ||--o{ generation_jobs : "AI 요청"', '  generation_jobs ||--o{ generation_attempts : "모델 호출"',
    '  projects ||--o{ cost_ledger : "비용"', '  generation_attempts ||--o{ cost_ledger : "호출별 비용"',
    '  projects ||--o{ renders : "완성 영상"', '  renders ||--o{ approvals : "검수 승인"',
    '  projects ||--o{ admin_authorizations : "관리자 허가"',
    '  renders ||--o{ publish_jobs : "게시"', '  approvals ||--o{ publish_jobs : "근거 승인"', '  admin_authorizations ||--o{ publish_jobs : "근거 허가"', '  channels ||--o{ publish_jobs : "대상 채널"',
    '```', '',
    '영상 한 편의 흐름: `projects` 한 행이 만들어지고 → 실행 중 AI 요청마다 `generation_jobs`·`generation_attempts`·`cost_ledger`가 쌓이고 → 편집 결과가 `renders`에 저장되고 → 사람이 `approvals`로 승인하고 → 관리자가 `admin_authorizations`로 발행을 허가해야 → `publish_jobs`가 생긴다. 그 과정의 모든 행위는 `audit_events`에 남는다.', '',
    '## 3. 테이블 목록', '');
  for (const g of d.groups) {
    const ts = d.tables.filter((t) => t.group === g.name);
    if (!ts.length) continue;
    L.push(`### ${g.name}`, '', g.text, '', '| 테이블 | 상태 | 설명 |', '|---|---|---|');
    for (const t of ts) L.push(`| [\`${t.name}\`](#${t.name}) | ${USAGE[t.usage]} | ${cell(t.text.split('. ')[0]!.replace(/\.$/, ''))} |`);
    L.push('');
  }
  L.push('## 4. 테이블 상세', '');
  for (const g of d.groups) {
    for (const t of d.tables.filter((x) => x.group === g.name)) {
      const cols = c.cols.filter((x) => x.table === t.name);
      const cons = c.cons.filter((x) => x.table === t.name);
      const pk = new Set(cons.filter((k) => k.kind === 'p').flatMap((k) => k.cols));
      const uq = c.uniq.filter((u) => u.table === t.name);
      const fks = cons.filter((k) => k.kind === 'f');
      L.push(`### ${t.name}`, '', `**${USAGE[t.usage]}** · ${g.name}`, '', t.text, '', '| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |', '|---|---|---|---|---|---|');
      for (const col of cols) {
        const keys: string[] = [];
        if (pk.has(col.column)) keys.push('PK');
        // The table a column points at: the FK whose non-workspace column is this one (or the single-column FK).
        for (const f of fks) {
          const own = f.cols.filter((x) => x !== 'workspace_id');
          if ((own.length === 1 && own[0] === col.column) || (f.cols.length === 1 && f.cols[0] === col.column)) keys.push(`FK → ${f.ref}`);
        }
        if (uq.some((u) => u.cols.includes(col.column) && !(u.cols.length === 2 && u.cols.includes('workspace_id') && u.cols.includes('id')))) keys.push('UQ');
        L.push(`| \`${col.column}\` | ${cell(shortType(col.type))} | ${col.nullable ? 'O' : ''} | ${cell(shortDefault(col.def))} | ${[...new Set(keys)].join(', ')} | ${cell(col.comment ?? '')} |`);
      }
      L.push('');
      const realUq = uq.filter((u) => !(u.cols.length === 2 && u.cols.includes('workspace_id') && u.cols.includes('id')));
      if (realUq.length) L.push(`- **유일 제약**: ${realUq.map((u) => `(${u.cols.map((x) => `\`${x}\``).join(', ')})`).join(' · ')}`);
      const checks = cons.filter((k) => k.kind === 'c');
      if (checks.length) L.push(`- **CHECK**: ${checks.map((k) => `\`${k.name}\` — \`${k.def.replace(/^CHECK /, '').replace(/::"?\w+"?(\[\])?/g, '')}\``).join(' · ')}`);
      const trig = c.trig.filter((x) => x.table === t.name);
      if (trig.length) L.push(`- **트리거**: ${trig.map((x) => `\`${x.name}\``).join(', ')} — UPDATE/DELETE를 거부한다`);
      if (realUq.length || checks.length || trig.length) L.push('');
    }
  }
  L.push('## 5. Enum', '', '| Enum | 값 | 설명 |', '|---|---|---|');
  for (const e of c.enums) L.push(`| \`${e.name}\` | ${e.values.map((v) => `\`${v}\``).join(' ')} | ${cell(e.comment ?? '')} |`);
  L.push('');
  return L.join('\n');
}

async function main(): Promise<void> {
  const [cmd, name] = process.argv.slice(2);
  const d = parse();
  const db = new PrismaClient();
  try {
    const c = await catalog(db);
    if (cmd === 'sql') {
      if (!name || !/^[a-z0-9_]+$/.test(name)) throw new Error('usage: schema-docs.ts sql <migration_name>');
      const gaps = coverage(d, c);
      if (gaps.length) throw new Error(`Descriptions do not cover the database:\n  ${gaps.join('\n  ')}`);
      const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const dir = resolve(PKG, 'prisma/migrations', `${ts}_${name}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(resolve(dir, 'migration.sql'), sql(d, c));
      console.log(`wrote ${dir}/migration.sql — ${d.tables.length} tables, ${c.cols.length} columns, ${c.enums.length} enums`);
    } else if (cmd === 'md') {
      writeFileSync(MD, markdown(d, c));
      console.log(`wrote ${MD}`);
    } else if (cmd === 'check') {
      const bad = mismatches(d, c);
      if (bad.length) { console.error(`${bad.length} problem(s):\n  ${bad.join('\n  ')}`); process.exitCode = 1; } else console.log(`OK — ${c.tables.length} tables, ${c.cols.length} columns, ${c.enums.length} enums all documented and in sync`);
    } else throw new Error('usage: schema-docs.ts <sql <name> | md | check>');
  } finally { await db.$disconnect(); }
}
main().catch((e) => { console.error((e as Error).message); process.exit(1); });
