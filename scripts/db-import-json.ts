// Imports local JSON publications into PostgreSQL (applies migrations first).
// Usage: npm run db:import-json -- [--dir .storage] [--dry-run]
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {loadConfig, readDotEnv} from '../src/server/config.ts';
import {createPostgresStore} from '../src/server/persistence/postgres/store.ts';
import {importJsonStore} from '../src/server/persistence/import-json.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
readDotEnv(path.join(root, '.env'));
const {values} = parseArgs({options: {dir: {type: 'string'}, 'dry-run': {type: 'boolean', default: false}}});
const config = loadConfig({...process.env, STORAGE_DRIVER: 'postgres'}, root);
const dir = path.resolve(root, values.dir ?? config.storage.dir);
const store = createPostgresStore({url: config.storage.databaseUrl!, ssl: config.storage.ssl, poolMax: 2});
try {
  await store.init();
  const report = await importJsonStore(store, dir, {dryRun: values['dry-run']});
  console.log(JSON.stringify(report, null, 2));
  if (report.problems.length) process.exitCode = 2;
} catch (e) {
  console.error(`Import failed: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await store.close();
}
