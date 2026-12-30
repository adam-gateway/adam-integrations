# Another for Kilo Code

A plugin for [Kilo Code](https://kilo.ai), the coding agent for VS Code and the terminal. You sign in to [Another](https://another.camer.digital) in the browser or with an API key. The plugin fetches the list of models and calls them through the Responses API.

## Use it in VS Code

1. Open Kilo Code's settings and choose Global Config. Add the plugin to the file, and save it:

   ```jsonc
   {
     "plugin": ["@adam-gateway/kilo"]
   }
   ```

2. Reload the window: press Ctrl+Shift+P, or Cmd+Shift+P on a Mac, and choose "Developer: Reload Window".

3. In the Kilo Code panel, open the list of models, type "another" and choose one.

4. Write your first message. A page opens in your browser. Check that it shows the same code as the answer in Kilo Code, then approve and send your message again.

## Use it in the terminal

```sh
kilo plugin @adam-gateway/kilo --global
kilo auth login -p another
```

Choose "Sign in with your browser", then start `kilo` and type `/models`.

## Use an API key

A script or a server has no browser, so use a key there. In the Another app, open You, then Settings. Under For developers, choose API keys and make a key. Leave "Call the models" ticked. Then set `ANOTHER_API_KEY`, or paste the key in `kilo auth login -p another`.

```sh
kilo run -m another/deepseek-v4.1-flash "Explain this repository"
```

[More about API keys](https://docs.another.camer.digital/en/api-keys).

## What it does

- **Models.** It reads the public model list, and sends no key with that call. It lists the models that answer in text and call tools, with their limits, prices and levels of thinking. Without a connection, it uses the last list it saw.
- **Calls.** Every call is `POST /responses`, streamed. A turn sends only what is new and names the answer before it (`previous_response_id`). It sends the list of tools only when it changed, and every call goes out compressed. Answers come back in our compact format, which is much smaller than the usual stream. A tool call arrives whole, so Kilo Code shows a long file once the model has written all of it.
- **Sign-in.** The browser gives Kilo Code a token that opens the models and nothing else in your account. It ends after a few minutes, and the plugin renews it. The renewed token is in `~/.local/share/another-kilo`, in a file that only you can read.

## What Another keeps

To send only what is new, the gateway has to hold the conversation. It keeps your prompts, the code and tool results that Kilo Code sends, and the answers, for 60 days. Then it deletes them. The calls that name a session or sum it up are not kept.

## Settings

Give options next to the plugin's name:

```jsonc
{
  "plugin": [["@adam-gateway/kilo", { "baseURL": "http://localhost:8080/openai/v1" }]]
}
```

| Option | Default | What |
|---|---|---|
| `baseURL` | `https://api.another.camer.digital/openai/v1` | Another address, such as a server on your machine. It must use `https`, except on `localhost` |
| `issuer` | `https://idp.another.camer.digital` | The sign-in server. With another `baseURL`, the browser sign-in works only when you set this too |
| `name` | `Another` | What the tool calls the gateway |
| `id` | `another` | The provider's id, as in `another/<model>` |
| `clientId` | `another-tools` | Your client at the sign-in server |

## Use another Adam gateway

The plugin works with any [Adam gateway](https://github.com/adam-gateway/adam-gateway). Name yours in the options. Its key goes in `ADAM_GATEWAY_API_KEY`, which Another never gets:

```json
{
  "plugin": [["@adam-gateway/kilo", { "id": "mine", "name": "Mine", "baseURL": "https://ai.example.com/openai/v1", "issuer": "https://id.example.com" }]]
}
```
