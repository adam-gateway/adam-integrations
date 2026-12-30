import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { releaseOf } from './check-release-version.ts';
import { isValid, subjectOf } from './commit-lint.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

test('a release tag names a package and its version', () => {
  const version: string = JSON.parse(readFileSync(`${root}/packages/setup/package.json`, 'utf8')).version;
  assert.deepEqual(releaseOf(`setup-v${version}`, root), { name: 'setup', version });
});

test('a release tag that names another version, no package or no version is refused', () => {
  for (const [tag, reason] of [
    ['setup-v999.0.0', /the tag says 999\.0\.0/], ['nothing-v1.0.0', /no package named nothing/], ['setup-v1.0.0-rc1', /not a release version/],
    ['setup-v', /not a release version/], ['../x-v1.0.0', /not a package/], ['v1.0.0', /not a release tag/], ['', /not a release tag/],
  ] as const) assert.throws(() => releaseOf(tag, root), reason, tag);
});

test('a commit subject is a Conventional Commit, or one that git writes', () => {
  for (const good of ['feat: a', 'fix(setup): b', 'feat(pi)!: c', 'chore(deps/x.y_z): d', 'Merge branch x', 'Revert "feat: a"', 'fixup! anything']) assert.ok(isValid(good), good);
  for (const bad of ['', 'feat:a', 'feat: ', 'feat(PI): a', 'feature: a', 'Feat: a', 'feat (pi): a', 'update things']) assert.ok(!isValid(bad), bad);
  assert.equal(subjectOf('\n# a comment\nfix: it\n\nbody'), 'fix: it');
});
