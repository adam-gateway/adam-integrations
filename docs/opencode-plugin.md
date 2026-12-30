# Work on the OpenCode plugin

The plugin is `packages/opencode`, on npm as `@adam-gateway/opencode`. Its [README](../packages/opencode/README.md) is public.

```sh
pnpm --filter @adam-gateway/opencode test        # the mapping and the plugin, with a stand-in for OpenCode
pnpm --filter @adam-gateway/opencode test:real   # the packed plugin in a real OpenCode, with stand-ins for npm and the gateway
```

`test:real` downloads OpenCode, so CI runs it only before a release. Run it before you change the version in `test/real.ts`.

To try your copy by hand, put its folder in `~/.config/opencode/opencode.json`:

```json
{ "plugins": ["/path/to/adam-integrations/packages/opencode"] }
```

The plugin has no dependencies. OpenCode runs the TypeScript as it is, so there is no build step.

## Why not OpenCode 1

OpenCode 1.19.6 calls the Responses API through a library that drops a model's thinking after a tool call (*verified* 2026-12-28 by a run). The guide of one model family we serve says its models refuse the next call without it (*unverified* against our gateway).

## Related

- [The Pi extension](pi-extension.md) and [the Kilo Code plugin](kilo-plugin.md) use this plugin's model list, sign-in and smaller calls.
- [Releases](releases.md).
