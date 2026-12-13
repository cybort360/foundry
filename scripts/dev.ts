// Development loop: rebuilds the browser bundle on change and restarts the server on change.
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = (args: string[]) => spawn(process.execPath, args, {cwd: root, stdio: 'inherit', env: {...process.env, NODE_ENV: process.env.NODE_ENV ?? 'development'}});

const bundler = run(['scripts/build.ts', '--watch']);
// Give the first bundle a moment so the first page load does not race it.
setTimeout(() => {
  const server = run(['--watch-path=src', '--watch-path=server.js', 'server.js']);
  const stop = () => { bundler.kill(); server.kill(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}, 600);
