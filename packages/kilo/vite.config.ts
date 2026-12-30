import { defineConfig } from 'vite';

// One file, because it holds code of `packages/opencode` too. Kilo Code runs it in its own Bun.
export default defineConfig({
  build: { ssr: 'src/index.ts', target: 'node22', rolldownOptions: { output: { entryFileNames: 'index.js' } } },
});
