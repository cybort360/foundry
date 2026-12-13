// Applies pending versioned migrations from /drizzle to DATABASE_URL.
// Usage: npm run db:migrate
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {sql} from 'drizzle-orm';
import {loadConfig, readDotEnv} from '../src/server/config.ts';
import {createPostgresStore} from '../src/server/persistence/postgres/store.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
readDotEnv(path.join(root, '.env'));
const config = loadConfig({...process.env, STORAGE_DRIVER: 'postgres'}, root);
const store = createPostgresStore({url: config.storage.databaseUrl!, ssl: config.storage.ssl, poolMax: 2});
try {
  await store.init();
  const applied = await store.db.execute(sql`select id, hash, created_at from drizzle.__drizzle_migrations order by created_at`);
  console.log(`Database is at migration ${applied.rows.length} (${applied.rows.length} applied).`);
} catch (e) {
  console.error(`Migration failed: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await store.close();
}
