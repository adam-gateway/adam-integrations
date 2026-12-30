# Another for Pi

An extension for [Pi](https://pi.dev), the coding agent for the terminal. You sign in to [Another](https://another.camer.digital) in the browser or with an API key. The extension fetches the list of models and calls them through the Responses API.

## Use it

1. Install the extension:

   ```sh
   pi install npm:@adam-gateway/pi
   ```

2. Start `pi` and type `/login another`. Choose "Sign in with your browser" and press Enter to open the page. Check that it shows the same code as your terminal, then approve.

3. Write your first message. To change the model, type `/model`.

## Use an API key

A script or a server has no browser, so use a key there. In the Another app, open You, then Settings. Under For developers, choose API keys and make a key. Leave "Call the models" ticked. Then set `ANOTHER_API_KEY`, or paste the key in `/login another`.

```sh
pi -p --model another/deepseek-v4.1-flash "Explain this repository"
```

[More about API keys](https://docs.another.camer.digital/en/api-keys).

## What it does

- **Models.** It reads the public model list, and sends no key with that call. It lists the models that answer in text and call tools, with their limits and prices. Without a connection, it uses the last list it saw.
- **Thinking levels.** `/thinking` offers the levels that the model has, and no others.
- **Calls.** Every call is `POST /responses`, streamed. A turn sends only what is new and names the answer before it (`previous_response_id`). It sends the list of tools only when it changed, and every call goes out compressed. Answers come back in our compact format, which is much smaller than the usual stream. A tool call arrives whole, so Pi shows a long file once the model has written all of it.
- **Sign-in.** The browser gives Pi a token that opens the models and nothing else in your account. It ends after a few minutes, and Pi renews it.

## What Another keeps

To send only what is new, the gateway has to hold the conversation. It keeps your prompts, the code and tool results that Pi sends, and the answers, for 60 days. Then it deletes them. The calls that sum up a session are not kept.

## Settings

Set these as environment variables.

| Variable | Default | What |
|---|---|---|
| `ANOTHER_API_KEY` | none | A key, instead of a sign-in |
| `ANOTHER_BASE_URL` | `https://api.another.camer.digital/openai/v1` | Another address, such as a server on your machine. It must use `https`, except on `localhost` |
| `ANOTHER_ISSUER` | `https://idp.another.camer.digital` | The sign-in server. With another `ANOTHER_BASE_URL`, the browser sign-in shows only when you set this too |

## Use another Adam gateway

The extension works with any [Adam gateway](https://github.com/adam-gateway/adam-gateway). Name yours with these variables:

| Variable | Default | What |
|---|---|---|
| `ADAM_GATEWAY_URL` | Another's | Its address, up to `/openai/v1`. The older name `ANOTHER_BASE_URL` works too |
| `ADAM_GATEWAY_API_KEY` | none | A key for it, which Another never gets |
| `ADAM_GATEWAY_ISSUER` | none | Its sign-in server. The older name `ANOTHER_ISSUER` works too |
| `ADAM_GATEWAY_CLIENT_ID` | `another-tools` | Your client at that server |
| `ADAM_GATEWAY_NAME` | `Another` | What Pi calls the gateway |
| `ADAM_GATEWAY_ID` | `another` | The provider's id, as in `another/<model>` |
