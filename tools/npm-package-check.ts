// What we publish on npm is public for good. This opens a package as npm would hand it out and fails on:
//   1. a file that is not in the list below;
//   2. code from anywhere but the public packages, read from the source map of a second build;
//   3. a link to a private repository of the people behind Another.
//
//   node tools/npm-package-check.ts                  every public package, packed here
//   node tools/npm-package-check.ts setup FILE.tgz   one package, already packed (release-npm.yml)
//
// Node runs this file as it is (type stripping), so it needs no build.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const always = ['LICENSE', 'README.md', 'package.json'];

/** Every file each public package may hold. A new file is added here on purpose, never by accident. */
export const allowed: Record<string, string[]> = {
  opencode: [...always, ...['calls', 'chain', 'compact', 'gateway', 'host', 'index', 'plugin', 'sign-in'].map((name) => `src/${name}.ts`)],
  pi: [...always, 'dist/index.js'],
  kilo: [...always, 'dist/index.js'],
  setup: [...always, 'dist/cli.js', 'dist/token.js', 'setup.sh'],
  tasks: [...always, 'dist/index.d.ts', 'dist/index.js', 'dist/stream.wasm'],
};
/** Libraries from npm that a package may carry inside its bundle. */
const libraries = ['jsonc-parser', 'smol-toml'];

// another-landing is the one public repository a package may name.
const privateLink = /github\.com\/skyengpro\/(?!another-landing\b)[\w.-]+/g;

export function fileProblems(name: string, files: string[]): string[] {
  const list = allowed[name];
  if (!list) return [`${name} has no list of files in tools/npm-package-check.ts`];
  return [
    ...files.filter((file) => !list.includes(file)).map((file) => `${file} is not in the list of files`),
    ...list.filter((file) => !files.includes(file)).map((file) => `${file} is missing`),
  ];
}

export function textProblems(file: string, text: string): string[] {
  return [...new Set([...text.matchAll(privateLink)].map(([found]) => `${file} names ${found}`))];
}

/** `source` is relative to the workspace, as in `packages/setup/src/cli.ts`. */
export function sourceProblem(source: string): string | undefined {
  const library = /(?:^|\/)node_modules\/(?!\.pnpm\/)((?:@[^/]+\/)?[^/]+)\/(?!.*\/node_modules\/)/.exec(source)?.[1];
  if (library) return libraries.includes(library) ? undefined : `the bundle holds the library ${library}, which is not in the list`;
  const [folder, name, inside] = source.split('/');
  if (folder === 'packages' && name && name in allowed && inside === 'src') return undefined;
  return `the bundle holds ${source}, which is not in a public package`;
}

const run = (command: string, args: string[], cwd: string, env = {}) =>
  execFileSync(command, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

function bundleProblems(name: string, work: string): string[] {
  const folder = join(root, 'packages', name);
  if (!existsSync(join(folder, 'vite.config.ts'))) return [];
  const sources = new Set<string>();
  for (const entry of allowed[name]!.filter((file) => file.startsWith('dist/')).map((file) => file.slice(5, -3))) {
    const out = join(work, 'map', entry);
    run('pnpm', ['exec', 'vite', 'build', '--logLevel', 'warn', '--sourcemap', '--outDir', out, '--emptyOutDir'], folder, { ENTRY: entry });
    const map = JSON.parse(readFileSync(join(out, `${entry}.js.map`), 'utf8')) as { sources: string[] };
    for (const source of map.sources) sources.add(relative(root, resolve(out, source)));
  }
  if (sources.size === 0) return ['its source map names no file, so its bundle was not checked'];
  return [...sources].flatMap((source) => sourceProblem(source) ?? []);
}

export function check(name: string, packed?: string): string[] {
  const work = mkdtempSync(join(tmpdir(), 'npm-package-'));
  try {
    if (!packed) {
      run('pnpm', ['pack', '--pack-destination', work], join(root, 'packages', name));
      packed = join(work, readdirSync(work).find((file) => file.endsWith('.tgz'))!);
    }
    run('tar', ['-xzf', resolve(packed), '-C', work], work);
    const folder = join(work, 'package');
    const files = readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map((entry) => relative(folder, join(entry.parentPath, entry.name)));
    return [
      ...fileProblems(name, files),
      ...files.flatMap((file) => textProblems(file, readFileSync(join(folder, file), 'latin1'))),
      ...bundleProblems(name, work),
    ];
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The folders of the packages that npm would accept: those without `"private": true`. */
export const publishable = (): string[] =>
  readdirSync(join(root, 'packages')).filter((name) => {
    const file = join(root, 'packages', name, 'package.json');
    return existsSync(file) && (JSON.parse(readFileSync(file, 'utf8')) as { private?: boolean }).private !== true;
  });

if (import.meta.main) {
  const [name, packed] = process.argv.slice(2);
  let failed = false;
  for (const each of name ? [name] : publishable()) {
    const problems = check(each, packed);
    for (const problem of problems) console.error(`${each}: ${problem}`);
    if (problems.length > 0) failed = true;
    else console.log(`${each}: only public files`);
  }
  if (failed) process.exit(1);
}
