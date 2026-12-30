# Another for OpenCode

A plugin for [OpenCode](https://opencode.ai) 2, the coding agent for the terminal. You sign in to [Another](https://another.camer.digital) in the browser or with an API key. The plugin fetches the list of models and calls them through the Responses API.

## Use it

1. Install the plugin:

   ```sh
   opencode plugin add @adam-gateway/opencode
   ```

2. Sign in, and choose "Sign in with your browser":

   ```sh
   opencode auth login another
   ```

   Check that the page shows the same code as your terminal, then approve.

3. Start `opencode`, type `/models` and pick a model under Another.

## Use an API key

A script or a server has no browser, so use a key there. In the Another app, open You, then Settings. Under For developers, choose API keys and make a key. Leave "Call the models" ticked. Then set `ANOTHER_API_KEY`, or paste the key in `opencode auth login another`.

[More about API keys](https://docs.another.camer.digital/en/api-keys).

## What it does

- **Models.** It reads the public model list at start and every hour, and sends no key with that call. It lists the models that answer in text and call tools, with their limits and prices. Without a connection, it uses the last list it saw.
- **Thinking levels.** Each level of a model is a variant, written after a `#`, such as `another/<model>#low`.
- **Calls.** Every call is `POST /responses`, streamed. A turn sends only what is new and names the answer before it (`previous_response_id`). It sends the list of tools only when it changed, and every call goes out compressed. Answers come back in our compact format, which is much smaller than the usual stream. A tool call arrives whole, so OpenCode shows a long file once the model has written all of it.
- **Sign-in.** The browser gives OpenCode a token that opens the models and nothing else in your account. It ends after a few minutes, and the plugin renews it.
- **Limits.** Past the limit of calls a minute, OpenCode waits and tries again by itself. An empty balance or a revoked key ends the turn with a message that says so.

## What Another keeps

To send only what is new, the gateway has to hold the conversation. It keeps your prompts, the code and tool results that OpenCode sends, and the answers, for 60 days. Then it deletes them. The calls that name a session or sum it up are not kept.

## Options

| Option | Default | What |
|---|---|---|
| `baseURL` | `https://api.another.camer.digital/openai/v1` | Another address, such as a server on your machine. It must use `https`, except on `localhost` |
| `issuer` | `https://idp.another.camer.digital` | The sign-in server. With another `baseURL`, the browser sign-in shows only when you set this too |
| `name` | `Another` | What the tool calls the gateway |
| `id` | `another` | The provider's id, as in `another/<model>` |
| `clientId` | `another-tools` | Your client at the sign-in server |

In `~/.config/opencode/opencode.json`:

```json
{
  "plugins": [{ "package": "@adam-gateway/opencode", "options": { "baseURL": "http://127.0.0.1:3010/openai/v1" } }]
}
```

## OpenCode 1

The plugin loads only in OpenCode 2, which the official installer gives you.

## Use another Adam gateway

The plugin works with any [Adam gateway](https://github.com/adam-gateway/adam-gateway). Name yours in the options. Its key goes in `ADAM_GATEWAY_API_KEY`, which Another never gets:

```json
{
  "plugins": [{ "package": "@adam-gateway/opencode", "options": { "id": "mine", "name": "Mine", "baseURL": "https://ai.example.com/openai/v1", "issuer": "https://id.example.com" } }]
}
```
