// Starts FOUNDRY for browser tests with a fresh storage directory seeded with real v0.2
// publications (tests/fixtures/legacy-publications.json, produced by the v0.2 server).
import {copyFileSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(path.join(tmpdir(), 'foundry-e2e-'));
copyFileSync(path.join(root, 'tests/fixtures/legacy-publications.json'), path.join(dir, 'publications.json'));
process.env.STORAGE_DIR = dir;
await import('../src/server/main.ts');
