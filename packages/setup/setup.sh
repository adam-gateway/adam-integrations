#!/usr/bin/env bash
# Sets up Claude Code, Codex and OpenCode on Another's models, on macOS and Linux, without Node.js.
#
#   curl -fsSL https://another.camer.digital/integrations/setup.sh | bash
#   curl -fsSL https://another.camer.digital/integrations/setup.sh | bash -s -- claude
#   curl -fsSL https://another.camer.digital/integrations/setup.sh | bash -s -- undo
#
# It changes ~/.claude/settings.json, ~/.codex/config.toml and, with OpenCode's own commands, OpenCode's settings. It keeps your own settings there, and `undo` puts them back.
# Everything else it writes is in ~/.another-setup. `npx @adam-gateway/setup` does the same, and each can undo the other.
# It must run in the bash 3.2 and the awk of macOS.

set -euo pipefail
umask 077
export LC_ALL=C

ISSUER=${ANOTHER_ISSUER:-https://idp.another.camer.digital}
FOLDER=$HOME/.another-setup
SIGN_IN=$FOLDER/sign-in.json
CHANGES=$FOLDER/claude-changes.json
HELPER=$FOLDER/token.sh
# There when the npx command has set up a gateway other than Another.
GATEWAY=$FOLDER/gateway.json
OPENCODE_STATE=$FOLDER/opencode.json
PLUGIN=@adam-gateway/opencode
# The plugin's name until 0.5.1. Both bring the same models, so only one may stay.
OLD_PLUGIN=@vymalo/opencode-another
OUR_CREDENTIAL=cred_anothersetup
CLAUDE=${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json
CODEX=${CODEX_HOME:-$HOME/.codex}/config.toml
JQ_VERSION=1.8.1
TEMP=
HIDING=
KEY=

say() { printf '%s\n' "$*"; }
fail() { printf '%s\n' "$*" >&2; exit 1; }
clean() {
  [ -z "$HIDING" ] || stty echo </dev/tty
  [ -z "$TEMP" ] || rm -rf "$TEMP"
}

help() {
  cat <<'TEXT'
Sets up Claude Code, Codex and OpenCode on Another's models.

  setup.sh                   asks which ones
  setup.sh claude            only Claude Code
  setup.sh codex             only Codex
  setup.sh opencode          only OpenCode
  setup.sh claude opencode   these two
  setup.sh undo              puts your settings back and signs out

For Zed, use: npx @adam-gateway/setup zed

It asks if you want to sign in with the browser or use an API key.

  --key    use an API key, without that question.
           It asks for the key, or takes it from ANOTHER_API_KEY.
TEXT
}

# The script itself may come through the standard input, so questions go to the terminal.
ask() {
  { : </dev/tty; } 2>/dev/null || fail "This needs a terminal to ask you something. Name what to set up (claude, codex, opencode), and put a key in ANOTHER_API_KEY."
  if [ "${2:-}" = hidden ]; then
    # Hide first, then ask: a quick paste must not be seen.
    HIDING=yes
    stty -echo </dev/tty
    printf '%s' "$1" >/dev/tty
    IFS= read -r REPLY </dev/tty
    stty echo </dev/tty
    HIDING=
    printf '\n' >/dev/tty
  else
    printf '%s' "$1" >/dev/tty
    IFS= read -r REPLY </dev/tty
  fi
}

# Writes the standard input over a file in one step. A link stays a link, and a file keeps its rights.
replace() {
  local target=$1 link draft
  while [ -L "$target" ]; do
    link=$(readlink "$target")
    case $link in /*) target=$link ;; *) target=$(dirname "$target")/$link ;; esac
  done
  mkdir -p "$(dirname "$target")"
  draft=$target.$$.new
  if [ -e "$target" ]; then cp -p "$target" "$draft"; fi
  cat >"$draft"
  mv -f "$draft" "$target"
}

# For a file that is empty again: it goes, but where the person has a link, the link and its file stay.
empty() {
  if [ -L "$1" ]; then printf '%s' "${2:-}" | replace "$1"; else rm "$1"; fi
}

# jq reads and writes JSON. Where it is missing, take the project's own build, and only the one we know.
find_jq() {
  if command -v jq >/dev/null 2>&1; then
    JQ=$(command -v jq)
    return
  fi
  JQ=$FOLDER/jq
  [ ! -x "$JQ" ] || return 0
  local build sum got
  case $(uname -s)-$(uname -m) in
    Linux-x86_64) build=linux-amd64 sum=020468de7539ce70ef1bceaf7cde2e8c4f2ca6c3afb84642aabc5c97d9fc2a0d ;;
    Linux-aarch64 | Linux-arm64) build=linux-arm64 sum=6bc62f25981328edd3cfcfe6fe51b073f2d7e7710d7ef7fcdac28d4e384fc3d4 ;;
    Darwin-x86_64) build=macos-amd64 sum=e80dbe0d2a2597e3c11c404f03337b981d74b4a8504b70586c354b7697a7c27f ;;
    Darwin-arm64) build=macos-arm64 sum=a9fe3ea2f86dfc72f6728417521ec9067b343277152b114f4e98d8cb0e263603 ;;
    *) fail "This needs the program jq. Install it, then run this again." ;;
  esac
  say "Getting the small program jq, which reads settings files ..."
  curl -fsSL -o "$TEMP/jq" "https://github.com/jqlang/jq/releases/download/jq-$JQ_VERSION/jq-$build" || fail "jq could not be downloaded. Install it, then run this again."
  if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$TEMP/jq"); else got=$(shasum -a 256 "$TEMP/jq"); fi
  [ "${got%% *}" = "$sum" ] || fail "The jq that was downloaded is not the one we know, so it was not used. Install jq, then run this again."
  chmod 700 "$TEMP/jq"
  JQ=$TEMP/jq
}

# ---- Claude Code: JSON. The same rules as src/claude.ts.

CLAUDE_WANTED='[
  [["env", "ANTHROPIC_BASE_URL"], "https://api.another.camer.digital/anthropic"],
  [["env", "ANTHROPIC_DEFAULT_OPUS_MODEL"], "kimi-k3.1-pro"],
  [["env", "ANTHROPIC_DEFAULT_FABLE_MODEL"], "kimi-k3.1-pro"],
  [["env", "ANTHROPIC_DEFAULT_SONNET_MODEL"], "deepseek-v4.1-flash"],
  [["env", "ANTHROPIC_DEFAULT_HAIKU_MODEL"], "hy4.1-flash"],
  [["env", "ANTHROPIC_DEFAULT_MODEL"], "sonnet"],
  [["env", "CLAUDE_CODE_MAX_CONTEXT_TOKENS"], "1000000"],
  [["env", "CLAUDE_CODE_ATTRIBUTION_HEADER"], "0"],
  [["env", "CLAUDE_CODE_API_KEY_HELPER_TTL_MS"], "240000"],
  [["apiKeyHelper"], $helper],
  [["model"], "sonnet"],
  [["modelPicker"], {
    "options": [
      {"model": "sonnet", "label": "Claude Sonnet (via DeepSeek V4.1 Flash 1214)"},
      {"model": "opus", "label": "Claude Opus (via Kimi K3.1 Pro)"},
      {"model": "fable", "label": "Claude Fable (via Kimi K3.1 Pro)"},
      {"model": "haiku", "label": "Claude Haiku (via Hy4.1 Flash)"}
    ],
    "replaceBuiltInOptions": true
  }]
]'

CLAUDE_RULES='
def undo($changes):
  reduce $changes[] as $c (.;
    getpath($c.path) as $now
    | if $c | has("added") then
        if ($now | type) == "array" then setpath($c.path; $now | map(select(. != $c.added))) else . end
      elif $now == $c.value then
        if $c | has("before") then setpath($c.path; $c.before) else delpaths([$c.path]) end
      else . end)
  | reduce (["permissions", "deny"], ["permissions"], ["env"]) as $p (.;
      if (getpath($p) | . == {} or . == []) then delpaths([$p]) else . end);
def had($p): getpath($p) as $v | if $v == null then {} else {before: $v} end;
def change($p; $v): .changes += [{path: $p, value: $v} + (.settings | had($p))] | .settings |= setpath($p; $v);
def set_up($wanted):
  {settings: ., changes: []}
  | reduce $wanted[] as $w (.; change($w[0]; $w[1]))
  | reduce ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_CUSTOM_HEADERS", "ANTHROPIC_MODEL", "ANTHROPIC_SMALL_FAST_MODEL",
            "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_USE_VERTEX") as $name (.;
      if .settings.env[$name] == null then . else
        .changes += [{path: ["env", $name]} + (.settings | had(["env", $name]))] | .settings |= delpaths([["env", $name]])
      end)
  | if (.settings.permissions.defaultMode | . == null or . == "auto") then change(["permissions", "defaultMode"]; "default") else . end
  | if ((.settings.permissions.deny // []) | index("WebSearch")) then . else
      .settings.permissions.deny = ((.settings.permissions.deny // []) + ["WebSearch"])
      | .changes += [{path: ["permissions", "deny"], added: "WebSearch"}]
    end;
'

read_claude() {
  if [ -s "$CLAUDE" ]; then
    "$JQ" -e 'if type == "object" then . else error("no object") end' "$CLAUDE" 2>/dev/null ||
      fail "$CLAUDE is not valid JSON, so nothing was changed. Correct it, then run this again."
    "$JQ" -e '((.env // {}) | type == "object") and ((.permissions // {}) | type == "object" and ((.deny // []) | type == "array"))' "$CLAUDE" >/dev/null 2>&1 ||
      fail "$CLAUDE has settings that Claude Code does not take, so nothing was changed. Correct \"env\" or \"permissions\", then run this again."
  else
    say '{}'
  fi
}

plan_claude() {
  # In a file, not an argument: it can hold a key the person had there, and other programs see arguments.
  if [ -s "$CHANGES" ]; then cat "$CHANGES"; else say '[]'; fi >"$TEMP/claude.earlier"
  read_claude >"$TEMP/claude.now"
  "$JQ" --slurpfile earlier "$TEMP/claude.earlier" --arg helper "\"$HELPER\"" \
    "$CLAUDE_RULES undo(\$earlier[0]) | set_up($CLAUDE_WANTED)" "$TEMP/claude.now" >"$TEMP/claude.new"
}

apply_claude() {
  if [ -s "$CLAUDE" ] && [ ! -s "$CHANGES" ]; then cp "$CLAUDE" "$FOLDER/claude-settings.before.json"; fi
  # The way back first: without it, a stop between the two writes could not be undone.
  "$JQ" -c .changes "$TEMP/claude.new" | replace "$CHANGES"
  "$JQ" .settings "$TEMP/claude.new" | replace "$CLAUDE"
}

undo_claude() {
  [ -s "$CHANGES" ] || return 0
  if [ -e "$CLAUDE" ]; then
    find_jq
    read_claude >"$TEMP/claude.now"
    "$JQ" --slurpfile earlier "$CHANGES" "$CLAUDE_RULES undo(\$earlier[0])" "$TEMP/claude.now" >"$TEMP/claude.new"
    if [ "$("$JQ" length "$TEMP/claude.new")" = 0 ]; then empty "$CLAUDE" '{}'; else replace "$CLAUDE" <"$TEMP/claude.new"; fi
  fi
  say "Claude Code has your own settings again."
}

# ---- Codex: TOML, line by line. The same rules as src/codex.ts.

codex_without_ours() {
  awk '
    BEGIN { tag = " # another-setup"; aside = "#another-setup# "; top = 1 }
    { sub(/\r$/, ""); line[NR] = $0; if (ends($0)) ours = 1 }
    function ends(s) { return length(s) >= length(tag) && substr(s, length(s) - length(tag) + 1) == tag }
    END {
      for (i = 1; i <= NR; i++) {
        s = line[i]
        if (ends(s)) {
          if (s ~ /^[ \t]*\[/) started = s ~ /^\[(agents|desktop)\]/ ? substr(s, 1, length(s) - length(tag)) : ""
          continue
        }
        if (index(s, aside) == 1) { print substr(s, length(aside) + 1); continue }
        if (s ~ /^[ \t]*\[/) { top = 0; started = "" }
        if (started != "" && s ~ /[^ \t]/) { print started; started = "" }
        if (ours && top && s ~ /^model(_provider)? = "(another|deepseek-v4\.1-flash|deepseek-v4\.1-flash-light|kimi-k3\.1-pro|hy4\.1-flash)"$/) continue
        print s
      }
    }' "$1"
}

codex_with_ours() {
  local levels=no desktop=no q="[\"']?" b='[[:blank:]]*'
  if grep -Eq "^$b(${q}desktop$q${b}[.]$b)?${q}enabled-reasoning-efforts$q$b=" "$1"; then levels=yes; fi
  if grep -Eq "^$b${q}desktop$q${b}[.=]" "$1"; then desktop=yes; fi
  COMMAND=$HELPER LEVELS=$levels DESKTOP=$desktop awk '
    function mine(s) { print s " # another-setup" }
    function count(s, mark,   n, at) { n = 0; while ((at = index(s, mark)) > 0) { n++; s = substr(s, at + 3) } return n }
    # Their list of levels with "none" and "max" added, or nothing when it has both already or is written in another way.
    function with_all(s,   start, list) {
      if (s !~ /^[ \t]*["\047]?enabled-reasoning-efforts["\047]?[ \t]*=[ \t]*\[[^]#]*\][ \t]*$/ || (s ~ /["\047]none["\047]/ && s ~ /["\047]max["\047]/)) return ""
      start = substr(s, 1, index(s, "[")); list = substr(s, index(s, "[") + 1)
      sub(/\][ \t]*$/, "", list); sub(/[ \t]*,?[ \t]*$/, "", list)
      if (s !~ /["\047]none["\047]/) list = list (list == "" ? "" : ", ") "\"none\""
      if (s !~ /["\047]max["\047]/) list = list (list == "" ? "" : ", ") "\"max\""
      return start list "]"
    }
    function text(s) { gsub(/\\/, "\\\\", s); gsub(/"/, "\\\"", s); return "\"" s "\"" }
    BEGIN {
      has_levels = ENVIRON["LEVELS"] == "yes"; has_desktop = ENVIRON["DESKTOP"] == "yes"
      every_level = "enabled-reasoning-efforts = [\"none\", \"low\", \"medium\", \"high\", \"xhigh\", \"ultra\", \"persistent\", \"max\"]"
      table = "top"; quote = ""; double = "\"\"\""; single = "\047\047\047"
      mine("model = \"deepseek-v4.1-flash\""); mine("model_provider = \"another\""); mine("web_search = \"disabled\"")
    }
    {
      header = quote == "" && $0 ~ /^[ \t]*\[/
      agents = header && $0 ~ /^[ \t]*\[agents\]/
      desktop = header && $0 ~ /^[ \t]*\[[ \t]*["\047]?desktop["\047]?[ \t]*\]/
      if (header) table = $0 ~ /^[ \t]*\[model_providers\.another[].]/ ? "ours" : agents ? "agents" : desktop ? "desktop" : "other"
      levels = quote == "" && table == "desktop" ? with_all($0) : ""
      aside = table == "ours" || levels != ""
      if (quote == "" && table == "top" && $0 ~ /^[ \t]*(model|model_provider|web_search|profile|model_catalog_json|model_context_window|model_auto_compact_token_limit)[ \t]*=/) aside = 1
      if (quote == "" && table == "agents" && $0 ~ /^[ \t]*max_concurrent_threads_per_session[ \t]*=/) aside = 1
      print (aside && $0 != "" ? "#another-setup# " : "") $0
      if (agents) { mine("max_concurrent_threads_per_session = 3"); has_agents = 1 }
      if (levels != "") mine(levels)
      if (desktop) { if (!has_levels) mine(every_level); has_desktop = 1 }
      if (quote != "") { if (count($0, quote) % 2) quote = "" }
      else if (count($0, double) % 2) quote = double
      else if (count($0, single) % 2) quote = single
    }
    END {
      mine("[model_providers.another]")
      mine("name = \"Another\"")
      mine("base_url = \"https://api.another.camer.digital/openai/v1\"")
      mine("model_catalog_url = \"https://api.another.camer.digital/openai/v1/models/codex.json\"")
      mine("wire_api = \"responses\"")
      mine("stream_max_retries = 30")
      mine("[model_providers.another.auth]")
      mine("command = " text(ENVIRON["COMMAND"]))
      mine("args = []")
      mine("timeout_ms = 20000")
      mine("refresh_interval_ms = 240000")
      mine("[model_providers.another.capabilities]")
      mine("remote_compaction = \"unsupported\"")
      if (!has_agents) { mine("[agents]"); mine("max_concurrent_threads_per_session = 3") }
      if (!has_desktop && !has_levels) { mine("[desktop]"); mine(every_level) }
    }' "$1"
}

plan_codex() {
  if [ -e "$CODEX" ]; then cat "$CODEX" >"$TEMP/codex.now"; else : >"$TEMP/codex.now"; fi
  codex_without_ours "$TEMP/codex.now" >"$TEMP/codex.own"
  codex_with_ours "$TEMP/codex.own" >"$TEMP/codex.new"
}

apply_codex() {
  if [ -s "$CODEX" ] && ! grep -q '# another-setup' "$CODEX"; then cp "$CODEX" "$FOLDER/codex-config.before.toml"; fi
  replace "$CODEX" <"$TEMP/codex.new"
}

undo_codex() {
  { [ -e "$CODEX" ] && grep -q '# another-setup' "$CODEX"; } || return 0
  codex_without_ours "$CODEX" >"$TEMP/codex.own"
  if [ -s "$TEMP/codex.own" ]; then replace "$CODEX" <"$TEMP/codex.own"; else empty "$CODEX"; fi
  say "Codex has your own settings again."
}

# ---- The sign-in: the OAuth 2.0 device grant (RFC 8628).

# The forms hold secrets, so curl reads them from its standard input: arguments are visible to other programs.
post() { curl -sS --max-time 10 -H 'accept: application/json' --data-binary @- "$1"; }

field() { "$JQ" -r --arg name "$2" '.[$name] // empty | tostring' <<<"$1" 2>/dev/null || true; }

open_page() {
  if [ "$(uname -s)" = Darwin ]; then open "$1" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then (xdg-open "$1" >/dev/null 2>&1 &) || true
  fi
}

prefers_key() {
  # Without a terminal nobody can answer, and the browser needs no answer.
  { [ -t 1 ] && { : </dev/tty; } 2>/dev/null; } || return 1
  ask $'How do you want to sign in?\n  1  With your browser\n  2  With an API key\nYour choice [1]: '
  case $REPLY in '' | 1) return 1 ;; 2) return 0 ;; *) fail "Answer 1 or 2." ;; esac
}

ask_key() {
  REPLY=${ANOTHER_API_KEY:-}
  [ -n "$REPLY" ] || ask 'Your API key (it is not shown): ' hidden
  KEY=$(printf '%s' "$REPLY" | tr -d ' \t\r\n')
  case $KEY in '' | *[!!-~]*) fail "That is not an API key. You make one in the app, under Settings." ;; esac
}

sign_in() {
  if [ -z "$KEY" ]; then
    if [ -s "$SIGN_IN" ] && [ -z "$(field "$(cat "$SIGN_IN")" key)" ] && "$HELPER" >/dev/null 2>&1; then
      say "You are already signed in. To use an API key instead, add --key."
      return
    fi
    if prefers_key; then ask_key; fi
  fi
  if [ -n "$KEY" ]; then
    KEY=$KEY "$JQ" -nc '{key: env.KEY}' | replace "$SIGN_IN"
    return
  fi
  local answer device url code wait left error
  answer=$(printf 'client_id=another-tools&scope=offline_access' | post "$ISSUER/device_authorization") || fail "The sign-in server cannot be reached. Try again."
  device=$(field "$answer" device_code) url=$(field "$answer" verification_uri_complete) code=$(field "$answer" user_code)
  wait=$(field "$answer" interval) left=$(field "$answer" expires_in)
  wait=${wait:-5} left=${left:-600}
  { [ -n "$device" ] && [ -n "$code" ]; } || fail "The sign-in did not start. Try again."
  case $url in "$ISSUER"/*) ;; *) fail "The sign-in page is not on the sign-in server." ;; esac
  say "Your browser opens to sign you in. The page must show this code: $code"
  say "If it does not open, go to $url"
  open_page "$url"
  left=$((SECONDS + left))
  while [ "$SECONDS" -lt "$left" ]; do
    sleep "$wait"
    # A lost connection is not a refusal: ask again.
    answer=$(DEVICE=$device "$JQ" -nj '"grant_type=urn:ietf:params:oauth:grant-type:device_code&client_id=another-tools&device_code=" + (env.DEVICE | @uri)' |
      post "$ISSUER/token" 2>/dev/null) || continue
    if [ -n "$(field "$answer" refresh_token)" ]; then
      "$JQ" -c '{access: .access_token, refresh: .refresh_token, expires: ((now + (.expires_in // 300)) * 1000 | floor)}' <<<"$answer" | replace "$SIGN_IN"
      say "You are signed in."
      return
    fi
    error=$(field "$answer" error)
    case $error in
      authorization_pending) ;;
      slow_down) wait=$((wait + 5)) ;;
      access_denied) fail "The sign-in was refused in the browser." ;;
      expired_token) break ;;
      *) fail "The sign-in failed. Try again." ;;
    esac
  done
  fail "The sign-in was not approved in time. Try again."
}

# The program that Claude Code and Codex run to get the key or a fresh token. The same rules as src/sign-in-store.ts.
write_helper() {
  {
    printf '#!/usr/bin/env bash\n'
    printf 'ISSUER=${ANOTHER_ISSUER:-https://idp.another.camer.digital}\nSIGN_IN=%q\nJQ=%q\n' "$SIGN_IN" "$JQ"
    cat <<'TEXT'
# Prints the person's key or a fresh token, and nothing else.
set -u
umask 077
export LC_ALL=C
AGAIN='Run: curl -fsSL https://another.camer.digital/integrations/setup.sh | bash'
fail() { printf 'Another: %s\n' "$*" >&2; exit 1; }
# Prints the key, or a token that lasts longer than this many seconds.
lasting() { "$JQ" -rj --argjson left "$1" 'if .key then .key elif .expires / 1000 - $left > now then .access else empty end' "$SIGN_IN" 2>/dev/null; }
[ -s "$SIGN_IN" ] || fail "you are not signed in. $AGAIN"
TOKEN=$(lasting 250)
[ -z "$TOKEN" ] || { printf '%s' "$TOKEN"; exit 0; }
# The server takes each refresh token once, so the programs that ask take turns.
LOCK=$SIGN_IN.lock
until (set -C; : >"$LOCK") 2>/dev/null; do
  [ -d "$(dirname "$LOCK")" ] || fail "you are not signed in. $AGAIN"
  if [ "$(uname -s)" = Darwin ]; then AT=$(stat -f %m "$LOCK" 2>/dev/null); else AT=$(stat -c %Y "$LOCK" 2>/dev/null); fi
  if [ -n "$AT" ] && [ $(($(date +%s) - AT)) -gt 15 ]; then rm -f "$LOCK"; else sleep 0.1; fi
done
trap 'rm -f "$LOCK"' EXIT
TOKEN=$(lasting 250)
[ -z "$TOKEN" ] || { printf '%s' "$TOKEN"; exit 0; }
ANSWER=$("$JQ" -j '"grant_type=refresh_token&client_id=another-tools&refresh_token=" + (.refresh | @uri)' "$SIGN_IN" |
  curl -sS --max-time 10 -H 'accept: application/json' --data-binary @- "$ISSUER/token" 2>/dev/null)
NEW=$("$JQ" -c 'select(.access_token and .refresh_token) | {access: .access_token, refresh: .refresh_token, expires: ((now + (.expires_in // 300)) * 1000 | floor)}' <<<"$ANSWER" 2>/dev/null)
if [ -n "$NEW" ]; then
  printf '%s\n' "$NEW" >"$SIGN_IN.$$" && mv -f "$SIGN_IN.$$" "$SIGN_IN"
  "$JQ" -rj .access <<<"$NEW"
  exit 0
fi
TOKEN=$(lasting 5)
[ -z "$TOKEN" ] || { printf '%s' "$TOKEN"; exit 0; }
case $ANSWER in *invalid_grant*) fail "your sign-in has ended. $AGAIN" ;; esac
fail "the sign-in server cannot be reached. Try again."
TEXT
  } | replace "$HELPER"
  chmod 700 "$HELPER"
}

# From the home folder, so that a project's own settings play no part.
opencode_run() { (cd "$HOME" && opencode "$@"); }

# Runs one of OpenCode's commands with our words for a failure; what it prints is in REPLY.
opencode_do() {
  REPLY=$(opencode_run "$@" 2>"$TEMP/opencode" </dev/null) || fail "OpenCode could not do \"$1 $2\". $(tail -c 600 "$TEMP/opencode")"
}

# Version 1 takes no plugin of ours.
has_opencode() {
  local version
  version=$(opencode_run --version 2>/dev/null </dev/null | sed -n 's/^[^0-9]*\([0-9][0-9]*\)\..*/\1/p')
  [ "${version:-0}" -ge 2 ]
}

# What the settings files say, plugins included. `plugin list` answers before the plugins are loaded, so it names none.
opencode_settings() { opencode_do debug config --standalone; }

opencode_credentials() {
  opencode_do auth export --standalone
  REPLY=$("$JQ" -r '.[] | select(.integrationID == "another") | .id' <<<"$REPLY")
}

opencode_sign_out() {
  opencode_credentials
  if grep -qxF -- "$1" <<<"$REPLY"; then opencode_do auth logout another "$1" --standalone; fi
}

keep_opencode() { "$JQ" -nc --argjson plugin "$1" --arg id "$2" '{plugin: $plugin} + if $id == "" then {} else {credential: $id} end' | replace "$OPENCODE_STATE"; }

# OpenCode keeps a sign-in of its own, because the token that renews a sign-in works only once.
set_up_opencode() {
  local plugin=false id='' before there
  say "Setting up OpenCode ..."
  if [ -f "$OPENCODE_STATE" ]; then
    plugin=$("$JQ" -r '.plugin' "$OPENCODE_STATE")
    id=$("$JQ" -r '.credential // empty' "$OPENCODE_STATE")
  fi
  opencode_settings
  there=$REPLY
  # An old one goes if it is ours; one that the person added stays, and does the same.
  if [[ $there != *"$OLD_PLUGIN"* ]] || [ "$plugin" = true ]; then
    if [[ $there == *"$OLD_PLUGIN"* ]]; then opencode_do plugin remove "$OLD_PLUGIN"; fi
    if [[ $there != *"$PLUGIN"* ]]; then
      opencode_do plugin add "$PLUGIN"
      plugin=true
      keep_opencode "$plugin" "$id"
    fi
  fi
  if [ -n "$KEY" ] && [ -n "$id" ]; then opencode_sign_out "$id"; fi
  opencode_credentials
  before=$REPLY
  if [ -n "$before" ]; then
    say "OpenCode is already signed in."
  else
    if [ -z "$KEY" ] && [ "$1" = alone ] && prefers_key; then ask_key; fi
    if [ -n "$KEY" ]; then
      id=$OUR_CREDENTIAL
      # Through the standard input: other programs can read the words of a command.
      printf '%s' "$KEY" | "$JQ" -Rs --arg id "$id" '[{id: $id, integrationID: "another", label: "Another", active: true, value: {type: "key", key: .}}]' |
        opencode_run auth import --standalone >/dev/null 2>"$TEMP/opencode" || fail "OpenCode did not take the key. $(tail -c 600 "$TEMP/opencode")"
    else
      if [ "$1" != alone ]; then say "OpenCode keeps its own sign-in, so your browser may open once more."; fi
      opencode_run auth login another --method browser --standalone </dev/null || fail "OpenCode is not signed in. Run this again."
      opencode_credentials
      id=$(head -n 1 <<<"$REPLY")
    fi
    keep_opencode "$plugin" "$id"
  fi
  # Tells an OpenCode that is open now.
  opencode_run reload >/dev/null 2>&1 </dev/null || true
}

undo_opencode() {
  local id plugin there
  [ -f "$OPENCODE_STATE" ] || return 0
  if ! has_opencode; then
    say "OpenCode is not on this computer any more, so its settings stay as they are."
    return 0
  fi
  find_jq
  id=$("$JQ" -r '.credential // empty' "$OPENCODE_STATE")
  # Sign out first: without the plugin, OpenCode no longer knows whose sign-in it is.
  if [ -n "$id" ]; then opencode_sign_out "$id"; fi
  if [ "$("$JQ" -r '.plugin' "$OPENCODE_STATE")" = true ]; then
    opencode_settings
    there=$REPLY
    for plugin in "$PLUGIN" "$OLD_PLUGIN"; do
      if [[ $there == *"$plugin"* ]]; then opencode_do plugin remove "$plugin"; fi
    done
  fi
  opencode_run reload >/dev/null 2>&1 </dev/null || true
  rm -f "$OPENCODE_STATE"
  say "OpenCode has your own settings again."
}

# A guess for the question's default: its program is there, or it has been started before.
on_this_computer() { command -v "$1" >/dev/null 2>&1 || { [ -n "$2" ] && [ -d "$2" ]; }; }

choose() {
  local offer='' number
  if on_this_computer claude "$(dirname "$CLAUDE")"; then offer="$offer 1"; fi
  if on_this_computer codex "$(dirname "$CODEX")"; then offer="$offer 2"; fi
  if on_this_computer opencode ''; then offer="$offer 3"; fi
  offer=${offer# }
  ask $'Set up which ones? You can name several, such as: 1 3\n  1  Claude Code\n  2  Codex\n  3  OpenCode\nYour choice'"${offer:+ [$offer]}: "
  REPLY=${REPLY//,/ }
  set -f
  # shellcheck disable=SC2086 # Several numbers, one word each.
  set -- ${REPLY:-$offer}
  set +f
  [ $# -gt 0 ] || fail "Answer with numbers from 1 to 3."
  for number; do
    case $number in 1) claude=yes ;; 2) codex=yes ;; 3) opencode=yes ;; *) fail "Answer with numbers from 1 to 3." ;; esac
  done
}

main() {
  local claude=no codex=no opencode=no undo=no
  WITH_KEY=no
  while [ $# -gt 0 ]; do
    case $1 in
      claude) claude=yes ;;
      codex) codex=yes ;;
      opencode) opencode=yes ;;
      zed) fail "This script leaves Zed alone. Use: npx @adam-gateway/setup zed" ;;
      undo) undo=yes ;;
      --key) WITH_KEY=yes ;;
      -h | --help) help; exit 0 ;;
      *) help >&2; fail "\"$1\" is not something this script knows." ;;
    esac
    shift
  done
  case $(uname -s) in Darwin | Linux) ;; *) fail "This script is for macOS and Linux. On Windows, use: npx @adam-gateway/setup" ;; esac
  TEMP=$(mktemp -d)
  trap clean EXIT
  [ ! -e "$GATEWAY" ] || fail "This computer is set up for a gateway of your own. Put that back first: npx @adam-gateway/setup undo"
  if [ "$undo" = yes ]; then
    undo_claude
    undo_codex
    undo_opencode
    if [ -f "$FOLDER/zed.json" ]; then say "For Zed, run: npx @adam-gateway/setup undo"; fi
    # The copies of the files as they were stay, in case somebody misses a line.
    rm -f "$CHANGES" "$SIGN_IN" "$HELPER" "$FOLDER/token.mjs" "$FOLDER/jq"
    say "You are signed out on this computer."
    exit 0
  fi
  if [ "$claude$codex$opencode" = nonono ]; then choose; fi
  command -v curl >/dev/null 2>&1 || fail "This needs the program curl. Install it, then run this again."
  find_jq
  # Look at the files first: nobody should sign in only to read that a file is broken.
  if [ "$claude" = yes ]; then plan_claude; fi
  if [ "$codex" = yes ]; then plan_codex; fi
  if [ "$opencode" = yes ]; then has_opencode || fail "OpenCode 2 is not on this computer, so nothing was changed. Install it from https://opencode.ai, then run this again."; fi
  mkdir -p "$FOLDER"
  if [ "$JQ" = "$TEMP/jq" ]; then
    mv "$JQ" "$FOLDER/jq"
    JQ=$FOLDER/jq
  fi
  if [ "$WITH_KEY" = yes ]; then ask_key; fi
  if [ "$claude$codex" != nono ]; then
    write_helper
    sign_in
  fi
  say
  if [ "$claude" = yes ]; then
    apply_claude
    say "Claude Code is set up. Close it if it is open, then start it: claude"
    if [ -n "${ANTHROPIC_AUTH_TOKEN:-}${ANTHROPIC_API_KEY:-}" ]; then
      say "Your terminal sets ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY, which Claude Code uses first. Remove it from your shell's settings."
    fi
  fi
  if [ "$codex" = yes ]; then
    apply_codex
    say "Codex is set up. Close it if it is open, then start it: codex"
  fi
  # OpenCode comes last: if it cannot be set up, the others are.
  if [ "$opencode" = yes ]; then
    if [ "$claude$codex" = nono ]; then set_up_opencode alone; else set_up_opencode after; fi
    say "OpenCode is set up. Close it if it is open, then start it: opencode"
  fi
  say "To put everything back: curl -fsSL https://another.camer.digital/integrations/setup.sh | bash -s -- undo"
}

# On the last line, so that a download that stops halfway runs nothing.
main "$@"
