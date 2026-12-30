import { defineConfig } from 'vite';

// One file, because it holds code of `packages/opencode` too. Pi gives its own packages to an extension.
export default defineConfig({
  build: {
    ssr: 'src/index.ts',
    target: 'node22',
    rolldownOptions: { external: [/^@earendil-works\//], output: { entryFileNames: 'index.js' } },
  },
});
