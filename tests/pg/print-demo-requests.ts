/** Dev helper: prints the design examples with database UUIDs, for manual API calls (pnpm exec tsx tests/pg/print-demo-requests.ts). */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEMO_DB, DEMO_DB_IDS, toDemoDbRequest } from '@acs/persistence';

const e = JSON.parse(readFileSync(resolve(__dirname, '../../project.examples.json'), 'utf8'));
console.log(JSON.stringify({ op: DEMO_DB.operator, owner: DEMO_DB.owner, ad: toDemoDbRequest(e.own_product), dance: toDemoDbRequest(e.entertainment_dance), yt: DEMO_DB_IDS.ch_youtube }));
