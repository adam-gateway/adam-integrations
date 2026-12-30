# Work on the Kilo Code plugin

The plugin is `packages/kilo`, on npm as `@adam-gateway/kilo`. Its [README](../packages/kilo/README.md) is public.

```sh
pnpm --filter @adam-gateway/kilo test        # the plugin, with a stand-in for Kilo Code
pnpm --filter @adam-gateway/kilo test:real   # the packed plugin in a real Kilo Code, with a stand-in for the gateway
```

`test:real` downloads Kilo Code's terminal tool, so CI runs it only before a release. The VS Code extension runs the same program. Run the test before you change the version in `test/real.ts`.

To try your copy by hand, build it and name its folder in `~/.config/kilo/kilo.jsonc`:

```jsonc
{ "plugin": ["/path/to/adam-integrations/packages/kilo"] }
```

The model list, the sign-in and the smaller calls are the files of [`packages/opencode/src`](opencode-plugin.md), as for [the Pi extension](pi-extension.md#what-it-shares-with-the-opencode-plugin). Run the tests of all three after a change there.

## Why it is not the OpenCode plugin

Kilo Code is built on OpenCode 1, and our OpenCode plugin is for OpenCode 2. These facts shape the code (*verified* 2026-12-28 with Kilo Code 7.11.3, in its source and by running it):

- **A changed credential stops every running answer.** Our tokens last five minutes, so the plugin must not store each renewal in Kilo Code. It keeps them in a file of its own (`src/sign-in-file.ts`).
- **VS Code shows no sign-in for a provider that a plugin brings.** Its settings list the provider as connected. So the first message without a sign-in opens the page and answers with its address.
- **Kilo Code never sends thinking back.** The gateway holds it, so `smallerCalls` gets `dropsThinking` and still sends only what is new.
- **The library reads `OPENAI_API_KEY` when a provider has no key.** The plugin always sets a placeholder, so that key never reaches our gateway.

## Related

- [Releases](releases.md).
