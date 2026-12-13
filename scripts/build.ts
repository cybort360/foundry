// Bundles the browser client. Each v0.2 module URL (/main.js, /engine.js, …) is an entry point;
// shared code is split into content-hashed chunks under /chunks/.
import {build, context, type BuildOptions} from 'esbuild';
import {rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outdir = path.join(root, 'dist', 'web');
const watch = process.argv.includes('--watch');
const production = process.env.NODE_ENV === 'production';

export const options: BuildOptions = {
  absWorkingDir: root,
  entryPoints: [...['main', 'engine', 'templates', 'ui', 'builder', 'cover', 'runtime'].map(name => ({in: `web/${name}.ts`, out: name})), {in: 'web/studio/studio.css', out: 'studio'}, {in: 'web/theme/foundry.css', out: 'style'}],
  // Self-hosted fonts are emitted as content-hashed files referenced from style.css.
  loader: {'.woff2': 'file', '.woff': 'file', '.svg': 'text'},
  assetNames: 'assets/[name]-[hash]',
  outdir,
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022', 'chrome110', 'firefox115', 'safari16'],
  chunkNames: 'chunks/[name]-[hash]',
  minify: production,
  sourcemap: production ? false : 'linked',
  legalComments: 'none',
  logLevel: 'info',
  metafile: true,
  jsx: 'automatic',
  define: {'process.env.NODE_ENV': JSON.stringify(production ? 'production' : 'development')},
};

await rm(outdir, {recursive: true, force: true});
if (watch) {
  const ctx = await context(options);
  await ctx.watch();
  console.log('[build] watching web/ and src/core/ for changes');
} else {
  const result = await build(options);
  const bytes = Object.entries(result.metafile!.outputs).filter(([f]) => f.endsWith('.js')).reduce((a, [, o]) => a + o.bytes, 0);
  console.log(`[build] ${Object.keys(result.metafile!.outputs).filter(f => f.endsWith('.js')).length} files, ${(bytes / 1024).toFixed(1)} KiB of JavaScript → dist/web`);
}
