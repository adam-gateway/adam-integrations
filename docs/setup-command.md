# Work on the setup command

`packages/setup` sets up Claude Code, Codex, OpenCode and Zed on our gateway. It holds the same thing twice: the npx command `@adam-gateway/setup` (`src/`) and the bash script `setup.sh`, for people without Node.js. Its [README](../packages/setup/README.md) is public.

```sh
pnpm --filter @adam-gateway/setup test        # the command and the script, side by side
pnpm --filter @adam-gateway/setup test:real   # the packed command, then the real Claude Code and Codex
```

`test:real` downloads both tools and talks to a stand-in for the gateway. The tests answer for OpenCode with `test/opencode-stand-in.ts`. To try the real one, install `@opencode/cli` in a new folder and put it on the path. Then run the command with a new `HOME` and a made-up key.

## Change a setting

1. Change it in `src/claude.ts` or `src/codex.ts`, and in `setup.sh`. A test fails when the two write different settings.
2. Change the guide on the website, which shows the same settings to copy.
3. After the release is public on npm, take it over in [Another's website](https://github.com/skyengpro/another-landing#use-it), which names the two commands. It hands out that copy, and a test there compares the two.

## How an undo works

- **Claude Code:** `~/.another-setup/claude-changes.json` lists each change and what stood there before. An undo puts back only what still is as we left it.
- **Codex:** the file keeps the person's comments, so it is edited line by line. Our lines end with `# another-setup`, and their lines in the way start with `#another-setup#`. Codex adds its own tables at the end of the file, so there is no block with an end mark: an undo would take those tables along. A `[desktop]` or `[agents]` table that we started stays when something of theirs is in it.

- **OpenCode:** its own commands add and remove the plugin and the sign-in. `~/.another-setup/opencode.json` says which of them came from us; the rest stays.
- **Zed:** the file has comments, so `jsonc-parser` edits it. `jq` cannot keep comments, so `setup.sh` leaves Zed to the npx command.

## Rules that are easy to break

- **`setup.sh` runs in the bash 3.2 and the awk of macOS.** Nobody has tried it on a real Mac yet. The tests passed with bash 3.2.57 and the original awk on Linux (2026-12-29).
- **The desktop apps don't see a shell's PATH.** So the settings hold the whole address of Node.js.
- **Codex's desktop app hides the levels None and Max** until `enabled-reasoning-efforts` under `[desktop]` names them. OpenAI's reference doesn't list this setting. The owner saw both levels in the app on Linux (2026-12-30).
- **A token lasts five minutes, and both tools keep one for four.** The program that hands it out renews a token with less than 250 seconds left.
- **The server takes each refresh token once.** Programs that ask at the same moment take turns with a lock file.
- **The script gets jq from its project when the computer has none.** The version and its sha256 are in `setup.sh`; change them together.

- **OpenCode needs `--standalone`** for a sign-in: its background server does not know a plugin that came after it started. `opencode reload` tells it.
- **`opencode plugin list` is empty with `--standalone`**, because it answers before the plugins are loaded. So we read `opencode debug config --standalone`, which prints the settings files (OpenCode 2.7.0, tried 2026-12-31).
- **OpenCode signs in on its own**, because the server takes each refresh token once.
- **Zed's OpenCode comes from Zed's registry**, and reads the same settings and sign-in as any other. Without OpenCode on the computer, the command runs it from npm to set it up.

## Related

- [Releases](releases.md).
