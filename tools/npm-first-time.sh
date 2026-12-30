#!/usr/bin/env bash
# Once per package, by an owner of the npm organization: npm can trust a workflow only for a package that exists. This makes npm
# reserve each name (it shows a placeholder 0.0.0-stage), then trusts release-npm.yml to stage versions of it.
# Merge the release within two days: npm forgets a trust that nothing used by then.
set -euo pipefail
npm() { npx --yes npm@12.2.3 "$@"; }
npm whoami >/dev/null 2>&1 || npm login
empty=$(mktemp -d)
trap 'rm -rf "$empty"' EXIT
for one in ${@:-opencode pi kilo setup tasks}; do
  package=@adam-gateway/$one
  if ! npm view "$package" name >/dev/null 2>&1; then
    printf '{"name":"%s","version":"0.0.0","description":"Reserved. The first version follows.","license":"MIT"}\n' "$package" >"$empty/package.json"
    (cd "$empty" && npm stage publish --access public)
  fi
  npm trust github "$package" --file release-npm.yml --repo adam-gateway/adam-integrations --allow-stage-publish --yes
  sleep 2
done
echo 'Done. On npmjs.com, never approve the staged versions 0.0.0: they are empty. Reject them once the first real version is public.'
