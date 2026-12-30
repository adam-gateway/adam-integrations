#!/usr/bin/env node
// Conventional-Commits validator: the SINGLE source of truth for commit-message structure in this
// repo. Used by BOTH the local `commit-msg` hook (.githooks/commit-msg) and the CI gate
// (.github/workflows/commit-lint.yml), so the rule lives in exactly one place and can't drift.
//
// Full spec: AGENTS.md (section Commits).
//
//   node tools/commit-lint.ts --file <path>            the first line of a message file (hook)
//   node tools/commit-lint.ts --message "<line>"       one subject line (CI: the PR title)
//   node tools/commit-lint.ts --range <base> <head>    every commit between them, merges aside (CI)
//
// Exit 0 = valid (or skipped on purpose); 1 = rejected (says why); 2 = wrong use.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// feat/fix drive releases; the rest are changelog-only or hidden. Keep in sync with AGENTS.md (section Commits).
const types = 'feat fix docs style refactor perf test build ci chore revert';

// type(optional-scope)(optional !): <description>
//   scope  = lowercase kebab or dotted token (an app or package name, `deps`, `adr`…), optional
//   !      = breaking-change marker, optional
//   ": "   = mandatory separator, then a non-empty description
const shape = new RegExp(`^(${types.replaceAll(' ', '|')})(\\([a-z0-9._/-]+\\))?!?: .+`);

// Not our commits to shape: merge commits, and git's own Revert, fixup, squash and amend subjects.
const skipped = /^(Merge |Revert "|fixup! |squash! |amend! )/;

export const isValid = (subject: string): boolean => skipped.test(subject) || shape.test(subject);

/** The first line of a message file that is no comment. */
export const subjectOf = (message: string): string => message.split('\n').find((line) => /^[^#]/.test(line)) ?? '';

const help = (subject: string) => `✖ commit-lint: message is not a valid Conventional Commit.

  offending subject:
    ${subject}

  required shape:
    <type>[optional-scope][!]: <description>

  allowed <type>: ${types}
  <scope>       : optional, lowercase: a package name (opencode, setup),
                  or deps / adr / release …  e.g. feat(setup): …
  !             : optional breaking-change marker  e.g. feat(tasks)!: …

  examples:
    feat(setup): set up another tool
    fix(pi): find the model at the first start
    chore(deps): bump vite to 8.1

  why it matters: 'type' decides the version bump (feat→minor,
  fix→patch, ! / BREAKING CHANGE→major) and the CHANGELOG section.
  full spec: AGENTS.md (section Commits)`;

function one(subject: string): number {
  if (!isValid(subject)) {
    console.error(help(subject));
    return 1;
  }
  // Only a nudge: a tight subject makes a readable changelog.
  if (!skipped.test(subject) && subject.length > 100) console.error(`commit-lint: note: the subject has ${subject.length} characters (over 100); consider a shorter one.`);
  return 0;
}

function range(base: string, head: string): number {
  const lines = execFileSync('git', ['log', '--no-merges', '--format=%h%x09%s', `${base}..${head}`], { encoding: 'utf8' }).split('\n').filter(Boolean);
  let bad = 0;
  for (const line of lines) {
    const [sha, ...subject] = line.split('\t');
    const ok = isValid(subject.join('\t'));
    if (!ok) bad += 1;
    console.log(`  ${ok ? '✓' : '✗'} ${sha}  ${subject.join('\t')}`);
  }
  return bad === 0 ? 0 : 1;
}

function main([mode, first, second]: string[]): number {
  if (mode === '--file' && first !== undefined) return one(subjectOf(readFileSync(first, 'utf8')));
  if (mode === '--message' && first !== undefined) return one(first);
  if (mode === '--range' && first && second) return range(first, second);
  console.error('usage: commit-lint.ts --file <path> | --message <subject> | --range <base> <head>');
  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
