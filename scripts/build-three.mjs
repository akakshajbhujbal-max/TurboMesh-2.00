// Bundles three.js into one classic script (window.THREE) that web games can load offline with a plain
// <script> tag. Games run from files in a sandboxed frame, so ES modules are not used.
//   node scripts/build-three.mjs
import path from 'node:path';
import { build } from 'vite';

const root = path.resolve(import.meta.dirname, '..');
await build({
  configFile: false,
  root,
  logLevel: 'warn',
  build: {
    lib: { entry: path.join(root, 'scripts', 'three-global.mjs'), name: 'GameGemThree', formats: ['iife'], fileName: () => 'three.min.js' },
    outDir: path.join(root, 'integrations', 'web'),
    emptyOutDir: false,
    minify: true,
  },
});
console.log('Wrote integrations/web/three.min.js');
