# Call a task of Another

Start a scheduled task of [Another](https://another.camer.digital) from your own program. Each call is signed with your own key pair. There is no API key and no shared secret.

It needs Node.js 20 or later, and has no dependencies.

## Set it up

1. Make a key pair. Keep `task.key` where only your program can read it.

   ```sh
   openssl genpkey -algorithm ed25519 -out task.key
   openssl pkey -in task.key -pubout -out task.pub
   ```

2. In the Another app, open your task and add the trigger for a signed call. Paste the text of `task.pub`. Then sign the limit and save the task.

3. Open the task again and copy the trigger's address.

## Call it

```sh
npm install @adam-gateway/tasks
```

```js
import { readFileSync } from 'node:fs';
import { callTask } from '@adam-gateway/tasks';

const run = await callTask({
  address: process.env.TASK_ADDRESS,
  privateKey: readFileSync('task.key', 'utf8'),
  body: { build: 'red', commit: '4f2a91c' },
});
console.log(run.threadId);
```

The task runs with its own words, and reads the body as information, not as instructions. `body` is text, or a value that is sent as JSON. You can leave it out.

`threadId` is the chat of the run. It is missing when the agent takes more than 20 seconds to begin. The run goes on.

## When a call is refused

`callTask` throws a `TaskCallError` with `status`, `code` and `retryAfter`.

| `status` | `code` | What to do |
|---|---|---|
| 401 | `bad_signature` | Check that the task holds the public half of this key, and that your clock is right: a call is good for two minutes |
| 404 | `not_found` | Check the address, and that the task is not deleted |
| 409 | `call_repeated` | Nothing: this very call was taken before |
| 429 | `too_many_calls` | Wait `retryAfter` seconds. A task takes 60 calls an hour |

Other refusals say in `message` why the task did not run, for example that its limit is used up.

## Try again after a lost answer

`callTask` never tries again by itself, because each call it signs starts a run. To send the same call twice, sign it once with `signCall` and send that. It starts one run, and a repeat is answered with `call_repeated`.

```js
import { signCall } from '@adam-gateway/tasks';

const { url, ...request } = signCall({ address, privateKey, body });
const response = await fetch(url, request);
```

## Limits

- A key is Ed25519 or P-256.
- A signed call has at most 64 KiB.
- The call is signed for the address, so a copy of it is no use at another one.

## In another language

Any program can call a task with a standard HTTP signature ([RFC 9421](https://www.rfc-editor.org/rfc/rfc9421)) over the method, the path and the digest of the body. This package sends a smaller form, a COSE signature around the body. The code that writes it is the Rust code of our own apps, compiled to WebAssembly.
