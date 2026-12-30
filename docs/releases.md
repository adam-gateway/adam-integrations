# How a release works

1. Merge a pull request whose title starts with `feat:` or `fix:`. release-please then opens or updates one release pull request.
2. Merge that one. It makes a tag `<package>-v<version>` for each package that changed.
3. The tag runs `release-npm.yml`. It tests the packed package in the real tool and stages the version on npm.
4. A maintainer approves it on [npmjs.com](https://www.npmjs.com), under Staged Packages, with their second factor. Now it is public.

There is no npm token. npm trusts the workflow `release-npm.yml` of this repository (OIDC), and each version carries a provenance statement that names the commit it was built from. This needs a public repository and GitHub's own machines ([npm's documentation](https://docs.npmjs.com/trusted-publishers), read 2026-12-30).

## A new package

npm can trust a workflow only for a package that exists. So an owner of the npm organization runs this once, with the package's folder name:

```sh
tools/npm-first-time.sh <package>
```

It reserves the name with an empty version 0.0.0, which nobody may approve, and sets up the trust. Release the first version within two days, because npm forgets a trust that nothing has used by then.
