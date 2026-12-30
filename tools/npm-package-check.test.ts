import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowed, fileProblems, publishable, sourceProblem, textProblems } from './npm-package-check.ts';

test('a file outside the list fails, and so does a missing one', () => {
  assert.deepEqual(fileProblems('pi', allowed.pi!), []);
  assert.deepEqual(fileProblems('pi', [...allowed.pi!, 'src/index.ts']), ['src/index.ts is not in the list of files']);
  assert.deepEqual(fileProblems('pi', allowed.pi!.slice(1)), ['LICENSE is missing']);
  assert.equal(fileProblems('new-one', []).length, 1);
});

test('a link to a private repository fails', () => {
  assert.deepEqual(textProblems('C.md', 'https://github.com/skyengpro/private-one/issues/1'), ['C.md names github.com/skyengpro/private-one']);
  assert.deepEqual(textProblems('R.md', 'npx @adam-gateway/setup, https://github.com/skyengpro/another-landing'), []);
});

test('a bundle may hold public packages and listed libraries only', () => {
  assert.equal(sourceProblem('packages/opencode/src/sign-in.ts'), undefined);
  assert.equal(sourceProblem('node_modules/.pnpm/smol-toml@1.9.1/node_modules/smol-toml/dist/index.js'), undefined);
  assert.match(sourceProblem('tools/commit-lint.ts') ?? '', /not in a public package/);
  assert.match(sourceProblem('node_modules/.pnpm/react@19.3.1/node_modules/react/index.js') ?? '', /library react/);
});

test('every package has a list, and every list a package', () => {
  assert.deepEqual(publishable().sort(), Object.keys(allowed).sort());
});
