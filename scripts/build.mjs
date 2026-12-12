// Builds the Electron main process, the preload script and the interface into dist/.
import { builtinModules } from 'node:module';
import path from 'node:path';
import { build } from 'vite';

const root = path.resolve(import.meta.dirname, '..');
// koffi is a native module and is loaded from node_modules at run time.
const external = ['electron', 'koffi', ...builtinModules, ...builtinModules.map((name) => `node:${name}`)];

async function bundle(name, entry) {
  await build({
    configFile: false,
    root,
    logLevel: 'warn',
    // Bundle for Node, resolving packages the way Node does.
    ssr: { noExternal: true, target: 'node' },
    build: {
      ssr: path.join(root, entry),
      outDir: path.join(root, 'dist', name),
      emptyOutDir: true,
      target: 'node22',
      minify: false,
      sourcemap: true,
      rolldownOptions: {
        external,
        output: { format: 'cjs', entryFileNames: 'index.cjs' },
      },
    },
    // `import.meta.dirname` does not exist in CommonJS output.
    define: { 'import.meta.dirname': '__dirname' },
  });
}

await bundle('main', 'desktop/main/index.ts');
await bundle('preload', 'desktop/preload/index.ts');
await build({ configFile: path.join(root, 'vite.config.ts'), logLevel: 'warn' });
console.log('Build complete.');
