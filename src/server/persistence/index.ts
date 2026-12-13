import type {Config} from '../config.ts';
import {createJsonStore} from './json-store.ts';
import type {Store} from './types.ts';

export type * from './types.ts';

/** Creates the configured store. The Postgres driver is imported lazily so JSON mode needs no database. */
export async function createStore(config: Config['storage']): Promise<Store> {
  if (config.driver === 'postgres') {
    const {createPostgresStore} = await import('./postgres/store.ts');
    return createPostgresStore({url: config.databaseUrl!, poolMax: config.poolMax, ssl: config.ssl});
  }
  return createJsonStore(config.dir);
}
