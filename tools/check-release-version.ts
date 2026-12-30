// The tag `<package>-vX.Y.Z` of a release must name the version in that package's package.json, so what is
// published as `X.Y.Z` is the source of that version and no other. A package is in packages/.
// It prints `<package> <version>`, or says what is wrong and ends with 1.
//
//   node tools/check-release-version.ts <package>-vX.Y.Z
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The package and the version that `tag` names. `root` holds packages/. Throws when they don't agree. */
export function releaseOf(tag: string, root: string): { name: string; version: string } {
  const at = tag.lastIndexOf('-v');
  if (at < 1) throw new Error(`not a release tag: ${tag}`);
  const name = tag.slice(0, at);
  const version = tag.slice(at + 2);
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`not a package: ${name}`);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`not a release version: ${version}`);
  const file = `packages/${name}/package.json`;
  if (!existsSync(`${root}/${file}`)) throw new Error(`no package named ${name}`);
  const found: string = JSON.parse(readFileSync(`${root}/${file}`, 'utf8')).version;
  if (found !== version) throw new Error(`${file} says ${found}, the tag says ${version}`);
  return { name, version };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { name, version } = releaseOf(process.argv[2] ?? '', fileURLToPath(new URL('..', import.meta.url)));
    console.log(`${name} ${version}`);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
