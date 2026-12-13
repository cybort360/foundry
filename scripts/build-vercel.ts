// Vercel serves public/ before the Node server. Replace its legacy compatibility
// modules with the current browser build inside the isolated cloud checkout.
import {cp} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import './build.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await cp(path.join(root, 'dist', 'web'), path.join(root, 'public'), {recursive: true});
