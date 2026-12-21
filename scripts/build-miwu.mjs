import { resolve } from 'node:path';
import { build } from 'vite';
import vue from '@vitejs/plugin-vue';
import { build as bundle } from 'esbuild';

const root = resolve(import.meta.dirname, '..');
const out = resolve(root, '.deploy/miwu-build');
await build({
  configFile: false, root: resolve(root, 'src/miwu'), publicDir: false, base: '/miwu/',
  plugins: [vue()],
  build: { outDir: resolve(out, 'client'), emptyOutDir: true, assetsInlineLimit: 0 },
});
await bundle({
  entryPoints: [resolve(root, 'server/miwu-entry.ts')], outfile: resolve(out, 'server.cjs'),
  platform: 'node', format: 'cjs', target: 'node22', bundle: true, minify: false,
  define: { 'process.env.WS_NO_BUFFER_UTIL': 'true', 'process.env.WS_NO_UTF_8_VALIDATE': 'true' },
});
