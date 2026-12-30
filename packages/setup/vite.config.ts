import { defineConfig } from 'vite';

// Two files: the command, and the small program that Claude Code and Codex run to get a token. The second one is copied into the
// person's home, so it must stand alone: nothing may be shared between them.
const entry = process.env.ENTRY ?? 'cli';

export default defineConfig({
  ssr: { noExternal: true },
  build: {
    ssr: `src/${entry}.ts`,
    target: 'node20',
    emptyOutDir: entry === 'cli',
    rolldownOptions: { output: { entryFileNames: `${entry}.js` } },
  },
});
