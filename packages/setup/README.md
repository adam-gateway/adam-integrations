# Set up Claude Code, Codex, OpenCode and Zed on Another

One command puts [Another](https://another.camer.digital)'s models into the coding tools you use:

```sh
npx @adam-gateway/setup
```

It asks which ones you use, and whether you want to sign in with your browser or with an API key. Then start your tool as always. The model menus of Claude Code and Codex show our models by the names you know, with the real model behind each one: "Claude Opus (via Kimi K3.1 Pro)", "GPT Sol (via DeepSeek V4.1 Flash 1214)".

You need Node.js 20 or later, and your tools already installed. OpenCode must be version 2.

Without Node.js, on macOS and Linux, a script does the same for all but Zed:

```sh
curl -fsSL https://another.camer.digital/integrations/setup.sh | bash
```

## Put everything back

```sh
npx @adam-gateway/setup undo
```

You get your own settings back, and you are signed out on this computer. What you changed after the setup stays.

## Other ways to run it

| Command | What it does |
|---|---|
| `npx @adam-gateway/setup claude` | Sets up only Claude Code |
| `npx @adam-gateway/setup codex` | Sets up only Codex |
| `npx @adam-gateway/setup opencode` | Sets up only OpenCode |
| `npx @adam-gateway/setup zed` | Sets up only Zed, with OpenCode as its agent |
| `npx @adam-gateway/setup --key` | Uses an API key, without asking if you prefer the browser. It asks for the key, or takes it from `ANOTHER_API_KEY` |

The script takes the same words: `... | bash -s -- claude`.

## Use another Adam gateway

Claude Code and Codex can use any [Adam gateway](https://github.com/adam-gateway/adam-gateway). Name its address and a model:

```sh
npx @adam-gateway/setup claude codex --gateway https://ai.example.com --model my-model
```

Add `--issuer` if it has a sign-in server for the browser. `npx @adam-gateway/setup --help` lists the other options. One computer uses one gateway at a time, so run `undo` before you change it. For OpenCode, set the gateway in [the plugin's options](https://www.npmjs.com/package/@adam-gateway/opencode).

## What it changes

- `~/.claude/settings.json`: the address, the models and their names. Claude Code's extensions for VS Code and JetBrains read this file too.
- `~/.codex/config.toml`: the same for Codex, and the desktop app shows the thinking levels None and Max. Your lines that would be in the way become comments.
- OpenCode: its own commands add our plugin, [`@adam-gateway/opencode`](https://www.npmjs.com/package/@adam-gateway/opencode), and sign it in. OpenCode keeps that sign-in itself, so your browser can open a second time.
- Zed's `settings.json`: OpenCode becomes one of its agents. Zed downloads it the first time you choose it. Your comments stay.
- `~/.another-setup`: your sign-in, the small program that keeps it fresh, and a copy of your settings files as they were.

The sign-in or key for Claude Code and Codex is in `~/.another-setup/sign-in.json`, which only your user can read. If a settings file is broken, the command stops and changes nothing.

Web search is off in Claude Code and Codex, because our models do not run it. The Claude desktop app keeps its own settings: [the guide](https://another.camer.digital/en/integrations/claude-code) shows how to set it up.

## Good to know

- Claude Code and Codex belong to their makers, Anthropic and OpenAI. They do not support other companies' models, and this package is not theirs.
- Guides, to do it by hand: [Claude Code](https://another.camer.digital/en/integrations/claude-code), [Codex](https://another.camer.digital/en/integrations/codex), [OpenCode](https://another.camer.digital/en/integrations/opencode), [Zed](https://another.camer.digital/en/integrations/zed).
