# Work on the Pi extension

The extension is `packages/pi`, on npm as `@adam-gateway/pi`. Its [README](../packages/pi/README.md) is public.

```sh
pnpm --filter @adam-gateway/pi test        # the provider, with a stand-in for Pi
pnpm --filter @adam-gateway/pi test:real   # the packed extension in a real Pi, with a stand-in for the gateway
```

`test:real` downloads Pi, so CI runs it only before a release. Run it before you change the version in `test/real.ts`.

To try your copy by hand, build it and give Pi its folder:

```sh
pnpm --filter @adam-gateway/pi build
pi install ./packages/pi
```

## What it shares with the OpenCode plugin

The model list, the sign-in and the smaller calls are the files of [`packages/opencode/src`](opencode-plugin.md). The [Kilo Code plugin](kilo-plugin.md) uses them too. A change there changes all three, so run the tests of all three. The build puts them in one file, `dist/index.js`.

release-please gives a version to the folder that a commit touches. After a change in `packages/opencode/src` that Pi needs too, touch `packages/pi` in the same commit, such as its tests.

## The models come before the provider

At its start, Pi refreshes the models of an extension twice and waits for one of the two. When the other one overtakes it, Pi looks for the model before there is a list, and says `Model "another/…" not found` (*verified* 2026-12-30 with Pi 1.12.0). So `src/index.ts` has the list before it registers the provider: the one Pi keeps in `models-store.json`, or else the gateway's. `test:real` runs a first start in each order.

## No peer dependencies

Pi's guide asks an extension to list Pi's packages as peer dependencies. This one does not: pnpm would install them here, with more than a hundred others. Pi gives its own packages to an extension in either case (*verified* 2026-12-28 with Pi 1.12.0, by `test:real`).

## Related

- [Releases](releases.md).
