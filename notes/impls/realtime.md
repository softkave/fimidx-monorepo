# fimidx realtime (`fimidx-realtime`)

Implementation notes for the realtime socket server. The plan of record lives
outside the repo; this file records decisions, base commits and how to run
things locally.

## Branches and base commits

Work happens in the `fimidx-realtime-worktree` git worktree, next to the main
checkout. Each phase is a stacked branch created from the previous phase tip.

| Branch              | Base                                      |
| ------------------- | ----------------------------------------- |
| `feat/realtime-p0`  | `main` @ `c45f31ee372fae43401d49bdded321829039a523` |
| `feat/realtime-p1a` | `feat/realtime-p0` @ `6dfae93`            |
| `feat/realtime-p1b` | `feat/realtime-p1a` @ `bcec30e`           |

## Fixed along the way

- `getObjModel()` recompiled the Mongoose model on every call, which started
  a background index build each time. About 25 `createDefaultStorage()` calls
  exhausted the Mongo pool (`maxPoolSize: 25`) and later queries waited
  forever. It now reuses the model registered on the connection.

## Known pre-existing test failures

- `fimidx-core` `runSymbolication.test.ts` (2 tests) seeds a local cache entry
  for a `/tmp` folder that never exists while the upload is not marked
  ingested, so `ensureLocalSourceMap` tries to ingest it and fails with ENOENT.
  Not related to realtime work.
- Tests that touch fimidara or `/tmp` need network and filesystem access
  outside the workspace; they fail inside a restricted sandbox.

## Local ports (worktree)

The worktree uses its own ports so it can run beside the main checkout.

| Service                    | Main checkout | Worktree |
| -------------------------- | ------------- | -------- |
| ixtb-nextjs (`next dev`)   | 3000          | 3041     |
| fimidx-node-server         | 4040          | 4041     |
| fimidx-realtime (sockets)  | -             | 4141     |
| fimidx-realtime (admin)    | -             | 4142     |

## Local dependencies

- Mongo: the existing forerunner replica set from `MONGO_URI` in each
  package's ignored env files. Worktree databases use a `-rtwt` suffix and test
  runs add a per-run suffix (see "Test isolation").
- Redis: the shared local server at `redis://127.0.0.1:6379` (`REDIS_URL`).
  Never flush it. All realtime keys and channels are prefixed with
  `REDIS_KEY_PREFIX` (`<env>:<runId>:` in tests).

Check both before running tests:

```bash
cd fimidx-core && pnpm check:deps
```

## Wire protocol (`fimidx.realtime.v1`)

- Schemas: `fimidx-core/src/definitions/realtimeProtocol.ts`.
- Codecs and limits: `fimidx-core/src/realtime/codec.ts`.
- Frozen examples: `fimidx-core/src/realtime/protocolExamples.ts`, pinned by
  the snapshot in `src/realtime/__tests__/__snapshots__/codec.test.ts.snap`.
  A snapshot change is a protocol change: bump the subprotocol instead of
  editing v1 frames.
- Text frames are capped at 16 KiB before auth and 1 MiB after, with JSON
  nesting depth at most 32. Per-room `maxPayloadBytes` applies to the
  serialized `data` after decoding.
- Binary frames: `opcode (1 byte) | LEB128 roomIndex | payload`. Opcodes:
  1 Yjs, 2 awareness, 3 app. Room indexes are per connection; never broadcast
  a frame containing one connection's index to a shared topic.
- Client events may not start with `server.` or `fimidx.`; those names are
  reserved for backend publishes.
- Sequences and epochs are strings. Ephemeral messages have no `seq`.
