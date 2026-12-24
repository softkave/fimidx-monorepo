# fimidx

JavaScript SDK and CLI for [fimidx](https://dx.fimidara.com) — buffered log shipping, direct API access, and source map uploads for readable stack traces.

## Install

```bash
npm install fimidx
```

## Entry points

| Import | Use when |
|--------|----------|
| `fimidx` / `fimidx/indexIsomorphic` | Default. Loggers + endpoints (Node and browser). |
| `fimidx/indexNode` | Node-only APIs such as `uploadSourceMaps`. |
| `fimidx/indexBrowser` | Same as isomorphic; explicit browser entry. |
| `fimidx/realtime` | Realtime protocol types, close codes and the socket client (browser and Node). |
| `fimidx/realtime/server` | Server-only: realtime token signing and the Next.js token route. |

Default API base URL: `https://dx.fimidara.com/api`.

## FimidxLogger

Buffered logger that batches log entries and POSTs them to fimidx.

```ts
import {FimidxLogger} from 'fimidx';

const logger = new FimidxLogger({
  projectId: 'your-project-id',
  clientToken: 'your-client-token',
  // serverURL: 'https://dx.fimidara.com/api', // optional
  metadata: {service: 'api', env: 'production'},
});

logger.log({message: 'hello', level: 'info'});
logger.logList([{message: 'a'}, {message: 'b'}]);

// On shutdown — logs are buffered, so flush or close before exiting
await logger.flush();
// or
await logger.close(); // flush + clear pending flush timer
```

### Options (`IFimidxLoggerOptions`)

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `projectId` | `string` | required | Fimidx project ID |
| `clientToken` | `string` | required | Client token used as the API auth token |
| `serverURL` | `string` | `https://dx.fimidara.com/api` | API base URL |
| `bufferTimeout` | `number` | `1000` | Flush interval in ms |
| `maxBufferSize` | `number` | `100` | Flush when buffer reaches this size |
| `maxRetries` | `number` | `3` | Retries on transient send failures |
| `retryDelay` | `number` | `1000` | Base retry delay in ms (exponential backoff) |
| `consoleLogOnError` | `boolean` | `true` | Print failed batches to the console so logs are not lost |
| `logRemoteErrors` | `boolean` | `false` | Log remote errors during retries |
| `metadata` | `object` | — | Merged into every log entry |
| `redactFields` | `string[]` | — | Field names or dotted paths to replace before sending. A bare name (`password`) matches that key at any depth; a path (`user.email`, `items.*.token`) matches from the log root (`*` is one segment) |
| `redactValue` | `string` | `[redacted]` | Replacement used for redacted values |

```ts
const logger = new FimidxLogger({
  projectId: 'your-project-id',
  clientToken: 'your-client-token',
  redactFields: ['password', 'user.email', 'items.*.token'],
});

logger.log({
  password: 'hunter2',
  user: {email: 'ada@example.com', name: 'ada'},
  items: [{token: 'abc', id: 1}],
});
// sent as {password: '[redacted]', user: {email: '[redacted]', name: 'ada'}, items: [{token: '[redacted]', id: 1}]}
```

### Methods

- `log(entry)` / `logList(entries)` — enqueue
- `flush()` — send the current buffer
- `close()` — clear the flush timer and flush
- `setMetadata` / `getMetadata` / `mergeMetadata` — manage shared metadata
- `setRedactFields` / `getRedactFields` / `addRedactFields` — manage fields to redact

## FimidxConsoleLikeLogger

`console`-style wrapper around a `FimidxLogger`. Useful when you want `info` / `warn` / `error` (and helpers like `time`, `group`, `assert`) while still shipping to fimidx.

```ts
import {FimidxConsoleLikeLogger, FimidxLogger} from 'fimidx';

const fimidxLogger = new FimidxLogger({
  projectId: 'your-project-id',
  clientToken: 'your-client-token',
});

const consoleLogger = new FimidxConsoleLikeLogger({
  fimidxLogger,
  enableConsoleFallback: true, // also print to console (default: true)
  logToFimidx: true, // ship to fimidx (default: true)
});

consoleLogger.info('ready');
consoleLogger.error('failed', {code: 500});

await fimidxLogger.close();
```

## FimidxEndpoints

Lower-level client for direct API calls (no buffering).

```ts
import {FimidxEndpoints} from 'fimidx';

const endpoints = new FimidxEndpoints({
  authToken: 'your-client-token',
  // serverURL: 'https://dx.fimidara.com/api',
});

await endpoints.logs.ingestLogs({
  projectId: 'your-project-id',
  logs: [
    {message: 'Hello', level: 'info', timestamp: new Date()},
  ],
});
```

Also available:

- `endpoints.sourceMaps.getUploadToken(...)`
- `endpoints.sourceMaps.notifyUploadComplete(...)`

## Source map uploads (Node)

Use the Node entry to upload a folder or zip of source maps:

```ts
import {uploadSourceMaps} from 'fimidx/indexNode';

await uploadSourceMaps({
  clientToken: 'your-client-token',
  projectId: 'your-project-id',
  repo: 'my-org/my-app',
  version: '1.2.3',
  inputPath: './.next',
  // serverUrl: 'https://dx.fimidara.com/api',
  // fimidaraUrl: 'https://api.fimidara.com',
});
```

## Realtime tokens (server)

Realtime connections authenticate with short-lived Ed25519 tokens that your
backend signs locally. fimidx stores only the public key.

1. Create a key pair and register the public key with fimidx. Keep the
   private key in your server's secrets. The CLI does both, using a client
   token with `realtime:configure`; the pair is generated locally and only the
   public key is sent:

```bash
FIMIDX_CLIENT_TOKEN=... FIMIDX_PROJECT_ID=... \
  npx fimidx realtime keys create --name prod-2026-12 --env-file .env.local
```

   Or from code:

```ts
import {FimidxEndpoints} from 'fimidx';
import {createRealtimeKey} from 'fimidx/realtime/server';

const fimidx = new FimidxEndpoints({authToken: process.env.FIMIDX_CLIENT_TOKEN});
const {key, privateKey} = await createRealtimeKey(fimidx, {
  projectId,
  name: 'prod-2026-12',
});
// key.kid goes in FIMIDX_REALTIME_KID, privateKey in FIMIDX_REALTIME_PRIVATE_KEY.
```

   `generateRealtimeKeyPair()` returns a pair without registering it, if you'd
   rather paste the public key into the dashboard.

2. Expose a token route that runs your own access check and returns grants:

```ts
// app/api/realtime/token/route.ts
import {createRealtimeTokenRoute} from 'fimidx/realtime/server';

export const POST = createRealtimeTokenRoute({
  key: {
    privateKey: process.env.FIMIDX_REALTIME_PRIVATE_KEY!,
    kid: process.env.FIMIDX_REALTIME_KID!,
    projectId: process.env.FIMIDX_PROJECT_ID!,
  },
  async authorize(request, body) {
    const user = await getSignedInUser(request);
    if (!user) return new Response('Sign in', {status: 401});
    const {postId} = body as {postId: string};
    if (!(await canReadPost(user, postId))) return null; // 403
    return {
      sub: user.id,
      info: {name: user.name},
      grants: [{room: `post:${postId}`, ops: ['subscribe', 'presence']}],
    };
  },
});
```

The route responds with `{token, expiresAt}` and `Cache-Control: no-store`.
Tokens last 10 minutes by default (`ttlSec`, at most 15 minutes). Use
`mintRealtimeToken(key, claims)` directly outside Next.js. Room grants are
colon-delimited patterns where `*` matches exactly one segment.

## Realtime client

The client fetches a token from your route, keeps the socket open, rejoins
rooms after reconnecting and refreshes the token before it expires.

```ts
import {createRealtimeClient, defineRealtimeEvents} from 'fimidx/realtime';
import {z} from 'zod';

const postEvents = defineRealtimeEvents({
  'comment.added': z.object({commentId: z.string()}),
});

const client = createRealtimeClient({
  url: 'wss://realtime.example.com',
  async getToken() {
    const res = await fetch('/api/realtime/token', {
      method: 'POST',
      body: JSON.stringify({postId}),
    });
    if (res.status === 401 || res.status === 403) return null; // stop
    if (!res.ok) throw new Error(`token: ${res.status}`); // retried
    return (await res.json()).token;
  },
});

const room = client.room(`post:${postId}`, {events: postEvents});
room.on('comment.added', ({commentId}) => refetchComment(commentId));
room.onResync(() => refetchComments()); // messages may have been missed
await room.publish('comment.added', {commentId}, {queue: true});
```

Events are validated with any schema that has `parse` (zod works); invalid
payloads are dropped on receipt (and reported to `onError`) and rejected on
publish.

Connection behavior:

- `client.status` is `idle`, `connecting`, `open`, `reconnecting` or `ended`;
  subscribe with `onStatus`. `whenOpen()` waits for the next open.
- Dropped connections retry with jittered exponential backoff
  (`reconnect: {initialDelayMs, maxDelayMs, maxAttempts}`). Rate-limit closes
  wait `rateLimitedDelayMs` first.
- Revocation, kicks, bad tokens and disabled keys end the client
  (`client.endReason`) instead of retrying. So does `getToken` returning
  `null`. A thrown error counts as a failed attempt.
- An expired token reconnects immediately with a fresh one.
- `publish` rejects with a `RealtimeRequestError` (`code`, `retryable`,
  `retryAfterMs`). Offline publishes reject with `offline` unless `queue: true`,
  which holds them (`queue: {maxMessages, maxBytes, maxAgeMs}`) and resends
  them with the same ID so the server can deduplicate. Queued publishes are
  dropped with `identity_changed` if the next token is for another user.
- `ephemeral: true` events aren't sequenced or stored; `echo: true` also
  delivers to the sender.

In Node before 22, pass a WebSocket implementation: `WebSocket: (await
import('ws')).default`.

## Realtime from your server

Use a client token with the `realtime:*` permissions you need. Each room
still needs a matching rule.

```ts
import {FimidxEndpoints} from 'fimidx';

const fimidx = new FimidxEndpoints({
  authToken: process.env.FIMIDX_CLIENT_TOKEN,
});

// realtime:publish. One result per room; `toUsers` targets `user:<sub>` rooms.
const {results} = await fimidx.realtime.publish({
  projectId,
  messages: [
    {
      room: `post:${postId}`,
      event: 'server.saved',
      data: {revision},
      id: saveId,
    },
    {toUsers: [authorId], event: 'server.notify', data: {postId}},
  ],
});

// realtime:read
const {rooms, cursor} = await fimidx.realtime.getRooms({
  projectId,
  pattern: 'post:*',
});

// realtime:kick. Kick drops current connections; revoke also blocks the token.
await fimidx.realtime.kick({
  projectId,
  sub: userId,
  room: `post:${postId}`,
  code: 4501,
});
await fimidx.realtime.revoke({projectId, sub: userId, roomPattern: 'post:*'});
```

Keys and rules (`realtime:configure`) are managed with `addRealtimeKey`,
`getRealtimeKeys`, `updateRealtimeKey`, `deleteRealtimeKey` and the matching
`*RealtimeRule` methods.

Run `npm run verify:pack` before publishing; it installs the packed tarball
into a scratch app and checks the Node, browser and TypeScript entry points.

## CLI

The package ships a `fimidx` binary.

```bash
npx fimidx source-maps upload \
  --client-token "$FIMIDX_CLIENT_TOKEN" \
  --project-id "$FIMIDX_PROJECT_ID" \
  --repo "my-org/my-app" \
  --version "1.2.3" \
  --path .next
```

| Flag | Required | Description |
|------|----------|-------------|
| `--client-token` | yes | Fimidx client token |
| `--project-id` | yes | Project ID |
| `--repo` | yes | Repo identifier |
| `--version` | yes | Release / version string |
| `--path` | yes | Folder or zip of source maps |
| `--server-url` | no | Fimidx API base URL (default `https://dx.fimidara.com/api`) |
| `--fimidara-url` | no | fimidara API base URL for the file upload |

Print the CLI version with `-V` / `--cli-version` (not `--version`, which is reserved for the release id).

### Realtime keys

Manage realtime signing keys with a client token that has `realtime:configure`.
`--client-token`, `--project-id` and `--server-url` can also come from
`FIMIDX_CLIENT_TOKEN`, `FIMIDX_PROJECT_ID` and `FIMIDX_SERVER_URL`, which keeps
the token out of shell history.

```bash
npx fimidx realtime keys create --name prod-2026-12 --env-file .env.local
npx fimidx realtime keys list
npx fimidx realtime keys disable <kid-or-id>
npx fimidx realtime keys enable <kid-or-id>
npx fimidx realtime keys delete <kid-or-id>
```

- `create` generates the key pair locally and uploads only the public key.
  With `--env-file` it sets `FIMIDX_REALTIME_KID` and
  `FIMIDX_REALTIME_PRIVATE_KEY` in that file (other lines are kept, and the
  file is made readable only by you). Without it, both are printed to stdout as
  `NAME=value` lines. Also takes `--allowed-origin <origin...>`,
  `--allow-no-origin` and `--issuer`.
- `disable` stops accepting the key's tokens and closes its connections.
  `delete` refuses an active key unless you pass `--force`.

To rotate: `create` a new key, deploy your app with it, wait for old tokens to
expire (at most 15 minutes), then `disable` and `delete` the old one.

## Links

- npm: https://www.npmjs.com/package/fimidx
- Source: https://github.com/softkave/fimidx-monorepo/tree/main/fimidx-js
- App: https://dx.fimidara.com

## License

MIT
