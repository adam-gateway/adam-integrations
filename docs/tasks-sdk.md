# Work on the package that calls tasks

The package is `packages/tasks`, on npm as `@adam-gateway/tasks`. Its [README](../packages/tasks/README.md) is public.

```sh
pnpm --filter @adam-gateway/tasks test        # signs calls, and checks them as a server does
pnpm --filter @adam-gateway/tasks test:real   # the packed package, installed by npm, against a stand-in
```

## The compiled part

`src/stream.wasm` writes the signed compact stream. It is the shared Rust codec (`adam-cose-stream`), compiled from `packages/tasks/stream`, so the format has one source. The private key never enters it: it asks Node for each signature.

The file is in git, so the tests need no Rust. After a change in `stream/`, build it and commit it:

```sh
packages/tasks/stream/build.sh
```

A release builds it again and stops when the file differs (`build.sh --check`).

## Related

- [Releases](releases.md).
- The server's side: [a signed call to a task](https://github.com/adam-gateway/adam-system/blob/main/docs/api/tasks-v1/call.md).
