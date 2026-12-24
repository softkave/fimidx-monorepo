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
| `feat/realtime-p2a` | `feat/realtime-p1b` @ `5a6d42f`           |
| `feat/realtime-p3`  | `feat/realtime-p2a` @ `6f0aa87`           |

## Fixed along the way

- `getObjModel()` recompiled the Mongoose model on every call, which started
  a background index build each time. About 25 `createDefaultStorage()` calls
  exhausted the Mongo pool (`maxPoolSize: 25`) and later queries waited
  forever. It now reuses the model registered on the connection.

## Known pre-existing test failures

- `fimidx-core` `runSymbolication.test.ts` (2 tests, plus the fimidara
  `ensureLocalSourceMap` integration test) seeds a local cache entry
  for a `/tmp` folder that never exists while the upload is not marked
  ingested, so `ensureLocalSourceMap` tries to ingest it and fails with ENOENT.
  Not related to realtime work.
- Tests that touch fimidara or `/tmp` need network and filesystem access
  outside the workspace; they fail inside a restricted sandbox.
- `ixtb-nextjs` `src/app/api/mcp/__tests__/route.test.ts` (3 tests: the
  authenticated POST, GET and DELETE transport cases) fail on the base commit
  too.

## Permissions

Backends call the control plane with a fimidx client token; end users never
see it. Realtime adds four actions, checked with
`checkPermissionForClientTokenOrUser`:

| Action | Allows |
| --- | --- |
| `realtime:publish` | server publishes |
| `realtime:read` | active rooms, presence, history |
| `realtime:kick` | kick and revoke |
| `realtime:configure` | signing keys and room rules |

Grants on the project or on its org (including `*`) both count, and they are
OR'd: a `granted: false` atom on a project does not override an org-wide
grant. That is how every fimidx permission works today, so give tokens
project-scoped grants when they should not reach sibling projects.

## Control plane API (`ixtb-nextjs`)

Request schemas and response types live in
`fimidx-core/src/definitions/realtimeApi.ts`. Every request names a concrete
`projectId`; the reserved org ID is rejected, so org-wide tokens must say
which project they act on. Unknown or other-project IDs return 404.

| Route | Method | Permission |
| --- | --- | --- |
| `/api/realtime/keys` | POST add, DELETE remove | `realtime:configure` |
| `/api/realtime/keys/fetch` | POST | `realtime:configure` |
| `/api/realtime/keys/update` | POST (`{projectId, keyId, update}`) | `realtime:configure` |
| `/api/realtime/rules` | POST add, DELETE remove | `realtime:configure` |
| `/api/realtime/rules/fetch` | POST | `realtime:configure` |
| `/api/realtime/rules/update` | POST (`{projectId, ruleId, update}`) | `realtime:configure` |

Every write takes the per-project policy lock and publishes
`policy.invalidate`, so nodes drop cached keys and rules at once (and within
30 seconds even if they miss it). Key rotation: add the new key (up to 10 may
be active), switch signers to it, disable the old one, then delete it.

All of these are defined in `fimidx-mfdoc/src/realtime` and generated into
`fimidx-js` (`FimidxEndpoints.realtime`) with `pnpm gen:public:js-sdk` in
`fimidx-mfdoc`. `realtimeSdk.integration.test.ts` in ixtb drives the generated
SDK through the real route handlers over HTTP. `npm run verify:pack` in
`fimidx-js` (needs network) installs the packed tarball into a scratch app and
checks Node imports, an esbuild browser bundle (and that
`fimidx/realtime/server` can't be bundled for browsers) and `nodenext` types.

Server actions (all POST, helpers in
`fimidx-core/src/serverHelpers/realtime/realtimeActions.ts`):

| Route | Permission | Body |
| --- | --- | --- |
| `/api/realtime/publish` | `realtime:publish` | `{projectId, messages: [{room \| toUsers, event, data?, id?, excludeConnectionId?, ephemeral?}]}`, up to 100 |
| `/api/realtime/rooms/fetch` | `realtime:read` | `{projectId, pattern?, cursor?, limit?}` (1–500, default 100) |
| `/api/realtime/rooms/presence` | `realtime:read` | `{projectId, room}`; the rule needs `presence` and not `broadcastOnly` |
| `/api/realtime/rooms/history` | `realtime:read` | `{projectId, room, before?, limit?}` (1–500, default 50); the rule needs `history` |
| `/api/realtime/subjects/delete-events` | `realtime:configure` | `{projectId, sub}`; erases the user's retained events, audited |
| `/api/realtime/kick` | `realtime:kick` | `{projectId, room?, roomPattern?, sub?, connectionId?, jti?, code?, reason?}` |
| `/api/realtime/revoke` | `realtime:kick` | `{projectId, jti? \| sub?, roomPattern?}` |

- Publish returns one result per target room (`toUsers` expands to
  `user:<sub>` rooms). Each room still needs a matching rule, which sets the
  payload cap and history. Server events may use the reserved `server.` and
  `fimidx.` prefixes. Message `id`s dedupe per caller (`token:<id>` or
  `user:<id>`), so retries return the first `seq`, and a reused id with
  different content is a `publish_conflict`.
- Kick filters intersect and need at least one. With `room`/`roomPattern` the
  connection only leaves those rooms (`left` with the code); otherwise it is
  closed. Codes are app-defined 4500–4999 (default 4500). Kicks don't stop
  reconnects; revoke as well for that.
- Active rooms come from the membership registry in
  `fimidx-core/src/realtime/membership.ts`: each node records its joins in
  Redis under a node lease (`connectionLeaseMs`). When a node dies, a live
  node removes its members once the lease lapses. A node that lost its lease
  or saw Redis recover reconciles from its local state. Counts are therefore
  exact for live nodes and stale for at most one lease after a crash.
- The REST routes and MCP tools share
  `ixtb-nextjs/src/lib/endpoints/external/realtime/realtimeOperations.ts`
  (authorize, audit, run). A client token's own permissions decide, even
  when MCP also passes its creator's user ID.

- Presence and history reads return the same shapes as the socket
  (`members`; `items`, `hasMore`, `gap`, `epoch`, `headSeq`). A room with no
  matching rule is a 404, and one whose rule lacks the feature a 400. History
  pages are capped by the rule's `maxLength` and hidden past its retention,
  exactly like socket reads. Neither read is audited (like active rooms);
  both need `realtime:read`, so `configure` alone doesn't reveal content.
- Deleting a subject's events covers every room in the project and leaves a
  gap where each event was (`gap: true` in later reads). Retained events
  only: connected clients keep what they received. Needs `realtime:configure`
  because it is destructive and not a moderation step like kick.

MCP tools (`/api/mcp`): `realtime_list_rooms`, `realtime_get_presence` and
`realtime_get_history` (`realtime:read`), `realtime_publish`
(`realtime:publish`), `realtime_kick` (`realtime:kick`) and
`realtime_delete_subject_events` (`realtime:configure`).
Projects resolve like the log tools (`projectId`, `orgName` + `projectName`,
or `project` slug). Publishes from MCP and REST with the same token share one
dedupe scope. Revoke is REST-only for now.

Audit: every publish, kick, revoke and subject deletion that passes authorization writes a
`realtimeAudit` obj (`fimidx-core/src/serverHelpers/realtime/realtimeAudit.ts`)
with `action`, `via` (`api` or `mcp`), `userId`, `clientTokenId`, the outcome
and error message, and a request summary. Publish summaries keep room or
recipient count, event, id and ephemeral plus per-status result counts, never
`data`. Denied calls aren't recorded. A failed audit write is logged and
doesn't fail an action that already ran. Read with `getRealtimeAuditEvents`
(newest first); there is no route or page for it yet.

Dashboard: Project → Realtime (`/app/orgs/:orgId/projects/:projectId/realtime/keys`
and `/rules`). Forms validate with the same zod endpoint schemas as the API
(`components/realtime/realtimeFormValues.ts`) and map issues onto fields;
server errors (duplicate key, overlapping rule, permissions) show as toasts.
Checked in the browser against a throwaway DB: validation, add/disable/delete
rotation, rule overlap 409 and a non-member's 404 ("Member not found").

`ixtb-nextjs` unit tests now get a per-run Mongo DB and Redis prefix (like
`fimidx-realtime`) and run files serially, because some integration tests
delete org-wide data.

## Local ports (worktree)

The worktree uses its own ports so it can run beside the main checkout.

| Service                    | Main checkout | Worktree |
| -------------------------- | ------------- | -------- |
| ixtb-nextjs (`next dev`)   | 3000          | 3041     |
| fimidx-node-server         | 4040          | 4041     |
| fimidx-realtime (sockets)  | -             | 4141     |
| fimidx-realtime (admin)    | -             | 4142     |
| realtime sample app        | -             | 4410     |

## Local dependencies

- Mongo: the existing forerunner replica set from `MONGO_URI` in each
  package's ignored env files. Worktree databases use a `-rtwt` suffix and test
  runs add a per-run suffix (see "Test isolation").
- Redis: the shared local server at `redis://127.0.0.1:6379` (`REDIS_URL`).
  Never flush it. All realtime keys and channels are prefixed with
  `REDIS_KEY_PREFIX` (`<env>:<runId>:` in tests).
- TLS Redis (`rediss://`, production): `REDIS_TLS_CA_FILE` for a private CA,
  `REDIS_TLS_CERT_FILE` and `REDIS_TLS_KEY_FILE` when the server requires
  client certificates, and `REDIS_TLS_REJECT_UNAUTHORIZED` (default `true`).
  Put the password in the URL (`rediss://:<password>@host:port`). Every Redis
  client (nodes, webhook worker, ixtb) goes through `createRedisClient`.

Check both before running tests:

```bash
cd fimidx-core && pnpm check:deps
```

Docker Desktop's macOS file sharing sometimes returns EPERM when WiredTiger
opens a newly created collection or index file. A secondary that hits this
while replicating aborts with exit code 14; with two members down, tests fail
with "buffering timed out". `docker start` the exited
`fimidx-mongo-test-mongod-*` containers (non-destructive; they catch up from
the oplog), then rerun `pnpm check:deps`.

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

## Running a node

Alerts, measured capacity, chaos coverage and incident runbooks are in
[realtime-operations.md](./realtime-operations.md); the Prometheus rules are
`fimidx-realtime/ops/alerts.yml`. `realtime_event_loop_lag_seconds` is the p99
of the last 10 seconds, not of the process lifetime.

- Admin port: `/livez` (process up), `/readyz` (503 while draining, before the
  control channel is subscribed, or while either Redis connection is down) and
  `/metrics` (Prometheus text; labels never carry project, room, user or
  connection IDs).
- SIGTERM/SIGINT drain: stop listening, become unready, close sockets with
  1012 in jittered batches (`REALTIME_DRAIN_BATCH_SIZE`,
  `REALTIME_DRAIN_BATCH_INTERVAL_MS`), release connection slots, exit 0.
- Redis outage: the node becomes unready at once. If Redis is still down after
  `REALTIME_REDIS_OUTAGE_CLOSE_MS` (10s), sockets close with 1012. On recovery
  it drops cached policy, rechecks every connection (applying revocations it
  missed) and sends `resync_required {reason: "redis-recovered"}` to every
  member, because room messages during the outage were lost.
- Crashes: per-user and per-project connection slots are Redis leases renewed
  every third of `REALTIME_CONNECTION_LEASE_MS` (90s), so a dead node's slots
  free themselves within one lease.

Containers aren't built yet. When they are: the pinned uWebSockets.js Linux
binaries need glibc >= 2.38, so use a Debian trixie base (e.g.
`node:24-trixie-slim`), not bookworm (glibc 2.36), and build from the repo
root because the node depends on workspace packages.

### Usage

Daily per-project totals (UTC days), for quotas and future billing:
`connectionMs`, `connections` (authenticated opens), `peakConnections`,
`messagesIn`/`bytesIn` (frames after auth), `messagesOut`/`bytesOut` (frames
sent to authenticated sockets) and `publishes` (accepted socket and server
publishes, not duplicates or errors).

- Each node counts in memory (`RealtimeUsageMeter` in
  `fimidx-core/src/realtime/usage.ts`) and adds its deltas to a Redis hash per
  project-day every `REALTIME_USAGE_FLUSH_MS` (10s) and when draining. A crash
  loses at most one interval; a failed flush is retried. Connection time is
  split at midnight. Peak connections come from the cluster-wide project
  connection slots, kept as a max.
- Server publishes (`publishRealtimeServerMessages`) add to `publishes`
  directly.
- Every `REALTIME_USAGE_SYNC_MS` (60s) one node (Redis lock) copies today's
  and yesterday's totals to Mongo `realtimeUsage` objs, one per project-day;
  stopping nodes sync too. Redis totals are the source and expire after 8
  days, so copying again is safe. Read with `getRealtimeUsage`.
- `POST /api/realtime/usage/fetch` (`realtime:read`, `{projectId, fromDay?,
  toDay?}`, default last 30 UTC days) feeds the Usage page and the SDK's
  `getUsage`. It reads days Redis still holds straight from Redis, so today
  is live instead of one sync old, and older days from the store; an index
  entry whose totals have expired never blanks a stored day. Days with no
  usage are omitted. Totals are per project; the endpoint takes the project
  from the request and authorizes `realtime:read` on it.

### Dashboard

`/app/orgs/:org/projects/:project/realtime/{keys,rules,rooms,usage}`.

- Rooms: active rooms (filter by pattern, page with cursors), refreshed every
  5s. Selecting a room opens an inspector with presence (members, tab counts,
  state) and history (newest first, "Load older" pages back; "events are
  missing" when `gap`). Rooms whose rule lacks presence or history show the
  server's message. Below the list, "Erase a user's history" calls the
  subject-deletion endpoint behind a confirmation (needs `realtime:configure`).
- Usage: 7, 30 or 90 days, totals plus a per-day table, refreshed every 30s.
- All reads go through the same REST endpoints as the SDK and MCP, so
  permissions and project isolation are enforced server-side; the page only
  carries the project ID of its URL. Pure formatting and merging lives in
  `components/realtime/realtimeInspector.ts` (unit tested).

### Presence

A room has presence when its rule sets `presence` (and not `broadcastOnly`)
and the token grants `presence` on it. Both are required to announce yourself,
to receive `presence.diff` frames and to get `presence` in `joined`.

- Records live in a Redis hash per room (`roomPresence`), one per connection:
  `{s: sub, i: info, st: state, t: ms}`. `info` always comes from the token;
  clients only set `state` (`presence.set`, max 4 KiB, 5 per second per
  connection with a burst of 10).
- Members are grouped per user. A second tab is an `updates` entry with more
  `connectionIds`, not a new join. A user's `state` is the most recently set
  among their tabs. Leaves are per connection, with the user's remaining member
  in `updates`.
- Every change runs in one Lua script that also publishes the diff on the room
  channel (`fimidx.presence.diff` envelope, no sequence), so diffs are ordered
  with each other and published atomically with the change. Diffs are not
  history and are never replayed; `joined.presence` is the snapshot, and a
  rejoin replaces it.
- The membership scripts (`leave`, dead-node cleanup, `release`) remove the
  connection's presence and publish its leave diff, so a crashed node's members
  disappear once its lease expires (`REALTIME_CONNECTION_LEASE_MS`). A node that
  lost its lease re-announces its local presence after reconciling.
- SDK: `room.presence` (sorted by `sub`, undefined without access),
  `room.onPresence(cb)` and `room.setPresence(state)`, which is re-sent after a
  reconnect.
- Known gap: reducing a token's `presence` grant on refresh doesn't hide
  existing presence until the member leaves the room.

### History

Opt-in per rule (`history: {maxLength, retentionSec}`). A socket reads it with
`history {room, before?, limit}` after joining; both the rule and a `history`
grant are required (`history_unavailable` when the rule has none).

- Storage: one Redis stream per room with explicit `<seq>-0` IDs, written by the
  publish script (`MAXLEN`, a time index for trimming by age, idle expiry).
  Ephemeral events are never stored. Reads also hide entries older than the
  rule's *current* retention, so shrinking it takes effect immediately.
- Pages come back oldest first; `before` is an exclusive sequence and pages back.
  `limit` is capped by the rule's `maxLength` and a page by 512 KiB (`hasMore`
  is set when the cap cuts a page short). Reads are limited to 5 per second per
  connection.
- `gap: true` means events in the returned range are missing: a subject's events
  were deleted, or the newest event isn't the room's latest (history lost,
  restarted, or everything expired). Plain trimming from the old end is not a
  gap. Callers that need a contiguous record (resume) must resync from their
  snapshot when `gap` is set.
- Subject deletion: when a client publishes into a history room the script adds
  `<room>\0<seq>` to a per-subject sorted set (`subjectIndex`). Deleting by `sub`
  (`deleteRealtimeSubjectEvents`) `XDEL`s those entries in every room of the
  project, in batches, and is safe to repeat while the subject still publishes.
  Server publishes have no subject and are never indexed. The index holds at
  most 200k entries per subject and 7 days; entries trimmed from the stream
  linger in it until then (deleting them is a no-op). The publish script now
  touches a key outside the room's hash tag, so Redis Cluster isn't supported;
  use a single primary or Sentinel.
- SDK: `room.history({before?, limit?})` resolves `{items, hasMore, gap}`.

### Resume

A rejoining socket sends `join {room, resumeFrom: {epoch, seq}}` and the server
replays what it missed instead of forcing a snapshot reload.

- Order: subscribe and buffer live messages, read the room watermark, read the
  retained events after the cursor through the watermark, send `joined
  {resumed: true}`, the replayed `message` frames in order, then drain the buffer
  (skipping seq ≤ the watermark). The client sees each event once, in order.
- Fallback: any failure sends the normal `joined` followed by
  `resync_required {reason}`. Reasons: `epoch` (room history was reset),
  `ahead` (cursor is past the room), `history_unavailable` (no history on the
  rule or no `history` grant), `gap` (an event in the range was deleted,
  trimmed or is missing), `expired` (past the rule's retention), `too_large`
  (more than 1000 events or 4 MiB), `overflow` (more than
  `joinBufferEnvelopes` live messages arrived during the join, default 1000).
  Metrics: `realtime_resumes_total{result}` and
  `realtime_join_buffer_overflows_total`.
- SDK: a reconnect sends the room's cursor automatically. The cursor only moves
  as events arrive, so a resumed join emits no `onResync`; a refused resume
  emits the server's reason (a room without history now reports
  `history_unavailable` rather than `reconnect`).
- Replay is the room's stored events, so it includes the client's own earlier
  publishes (identify them by `from`). Ephemeral events and exclusions are not
  replayed.

### Webhooks

A rule with a `webhookUrl` and `webhookEvents` gets signed batches of events.
Socket nodes never make HTTP calls; they append events to one Redis stream and
a separate worker delivers them.

- Events: `room.occupied`, `room.vacated`, `member.joined`, `member.left`
  (written by the same Lua scripts that change membership, so a crashed node's
  cleanup still produces `member.left` and `room.vacated`), and opt-in
  `client.event` (written by the publish script for client publishes only; not
  server publishes or ephemeral ones; data over 32 KiB is sent as
  `data: null, truncated: true`). `broadcastOnly` rules have no `member.*`
  events. Member events carry `connectionId`, `sub`, token `info` and `meta`.
  Which events a connection emits is fixed when it joins.
- Stream: `rt:wh`, capped at about 50k entries; a worker that is down longer
  loses the oldest. Group `webhooks`; retries wait in `rt:wh:retry`, attempt
  counts in `rt:wh:att`, given-up entries in `rt:wh:dead`, and the last 500
  results per project in `rt:wh:log:<projectId>`.
- Delivery: `POST` of `{id, events: [{id, type, projectId, room, ts, data}]}`
  with `x-fimidx-timestamp`, `x-fimidx-signature` (the callbacks HMAC; verify
  with `verifyCallbackSignature` using method `POST` and the exact URL),
  `x-fimidx-delivery-id` and `x-fimidx-delivery-attempt`. Up to 50 events or
  512 KiB per request, in stream order per rule. Not ordered across rules or
  across retries.
- At least once. An entry is acknowledged only after a 2xx. If a worker dies
  after the receiver answered, another reclaims it after 10 minutes and sends it
  again. `events[].id` is the stream ID and never changes, so receivers must
  dedupe on it; `id`/`x-fimidx-delivery-id` is stable for the same batch.
- Retries: any non-2xx, timeout or network error, with backoff 1s, 2s, 4s ...
  capped at 5 minutes, up to 8 attempts, then the entry moves to `rt:wh:dead`.
  Blocked destinations go straight to the dead stream.
- Safety: https only and no private, loopback, link-local or metadata
  addresses, checked at connect time (defeats DNS rebinding); redirects are not
  followed; 10 second timeout. `REALTIME_WEBHOOK_ALLOW_PRIVATE=true` relaxes
  this for development only.
- Secrets: generated when a rule gets a URL; returned once by add or update
  (`webhookSecret`) and when `rotateWebhookSecret: true` is sent; never by
  reads. Workers cache rule targets for 15 seconds, so a rotation or removed
  URL applies within that time; events for a rule with no URL are dropped.
- Run: `pnpm start:webhooks` (admin port `REALTIME_WEBHOOK_ADMIN_PORT`, default
  4143, `/healthz` and `/metrics`). Metrics: `realtime_webhook_events_total{result}`,
  `realtime_webhook_deliveries_total{result}`.

### React hooks

`fimidx/realtime/react` (source `fimidx-js/src/realtime/react/index.ts`). `react`
is an optional peer dependency (`>=18`): no other entry point imports it, which
the tests check in the built output and by loading `fimidx`, `fimidx/realtime`
and `fimidx/realtime/server` with `react` made unresolvable.
`scripts/verify-pack.mjs` also installs the tarball without react, then with it,
and type-checks and bundles the hooks.

- `<RealtimeProvider client>` (the app creates and closes the client),
  `useRealtimeClient`, `useRealtimeStatus`.
- `useRealtimeRoom(name | null, {events?})` joins on mount and leaves when the
  last component using that room unmounts. Rooms are shared per client and
  name, and a leave waits one microtask so StrictMode's double effects and
  component swaps don't cost a leave and rejoin. It returns null on the server,
  on the first render and for a null name. The first component to join a name
  decides its `events`.
- `useRealtimeRoomState(room)`, `useRealtimeEvent(room, event, handler)` (typed;
  the latest handler always runs without resubscribing), `useRealtimeMessages`,
  `useRealtimeResync`, `useRealtimeLeft`, `usePresence(room)`,
  `usePresenceState(room, state)` (re-sends only when the value changes).
- Tests: `fimidx-realtime/src/__tests__/react.test.ts` (jsdom, real nodes).

### Sample app

`fimidx-realtime/sample/` is a browser chat on the SDK: a token route built
with `createRealtimeTokenRoute`, the built `fimidx/realtime` files served as
ESM, and a page that joins `chat:<room>`.

```bash
cd fimidx-realtime
pnpm sample:seed  # once: key + `chat:*` rule for a throwaway project in the dev DB
pnpm dev          # realtime node on 4141
pnpm sample       # http://127.0.0.1:4410
```

The seed writes the private key to `sample/.env.sample.local` (ignored, mode
600) and prints only the project ID and `kid`. Delete that file to seed a new
project. The token route trusts the name the page sends, which is fine for a
demo only.

### Limits

| Limit | Scope | Env (default) | On breach |
| --- | --- | --- | --- |
| Upgrades per IP per 10s | node | `REALTIME_UPGRADES_PER_IP_PER_10S` (60) | HTTP 429 |
| Connections | node | `REALTIME_MAX_CONNECTIONS_PER_NODE` (50k) | HTTP 503 |
| Unauthenticated sockets | node, IP | `REALTIME_MAX_UNAUTHENTICATED_PER_NODE`/`_PER_IP` | HTTP 429 |
| Connections | user, project (Redis) | `REALTIME_MAX_CONNECTIONS_PER_USER`/`_PER_PROJECT` | close 4429 |
| Inbound bytes/s | connection | `REALTIME_CONNECTION_BYTES_PER_SEC` (1 MiB, 2x burst) | frame dropped, one `rate_limited` error per second |
| Publishes/s | connection, per rule | rule `publishRatePerSec` | `rate_limited` error with `retryAfterMs` |
| Messages/s and bytes/s | user, project (Redis, atomic) | `REALTIME_USER_MESSAGES_PER_SEC`, `REALTIME_USER_BYTES_PER_SEC`, `REALTIME_PROJECT_MESSAGES_PER_SEC`, `REALTIME_PROJECT_BYTES_PER_SEC` | `rate_limited` error with `retryAfterMs` |
| Pending frames | connection | 64 | close 4429 |
| Rooms | connection | 100 | `room_limit` error |
| Outbound buffer | connection | `REALTIME_MAX_BACKPRESSURE_BYTES` (1 MiB) | uWS closes the slow consumer |

User and project buckets are consumed in one Lua call, all-or-nothing, so a
denial by one doesn't spend the others.

### Project quotas

The table above holds platform defaults. An operator can override them per
project; project members can't (a project's own `realtime:configure` can't
raise its limits). Stored as one `realtimeQuota` obj per project
(`fimidx-core/src/serverHelpers/realtime/realtimeQuota.ts`), loaded through the
policy cache like keys and rules, so nodes pick a change up on the control
channel at once or within the 30s TTL. A null field keeps the default.

| Field | Enforced on | On breach |
| --- | --- | --- |
| `maxConnections` | project connection slots (Redis) | close 4429 `project connection limit`; 0 blocks |
| `messagesPerSec`, `bytesPerSec` | project buckets in the publish Lua call | `rate_limited` with `retryAfterMs` |
| `dailyPublishes` | socket and server publishes | `quota_exceeded` error with `retryAfterMs` to 00:00 UTC; 0 blocks |
| `dailyConnectionMinutes` | new connections | close 4429 `quota exceeded`; open sockets stay |

- Set with `pnpm quota get|set|clear <projectId> [--max-connections N
  --messages-per-sec N --bytes-per-sec N --daily-publishes N
  --daily-connection-minutes N]` (`fimidx-realtime/src/quotaMain.ts`). `set`
  replaces the whole quota. The project needs a key or rule (that is how its
  group is found). Projects see their quota, and today's usage against it, on
  the Usage page and in the usage endpoint.
- Daily limits read today's Redis usage totals, the same numbers the Usage page
  shows, plus this node's unflushed counts and the publishes it admitted since
  its last read (`RealtimeQuotaGuard`, `REALTIME_QUOTA_CACHE_MS`, 2s). One
  node is exact. Across nodes the quota can be overshot by what the other
  nodes admit within one cache window plus one usage flush (10s by default),
  so treat it as a spend cap, not a transaction. Tests with 200ms windows and
  three clients on two nodes stay within 40 of a quota of 60 and afterwards
  admit nothing; usage equals exactly what was accepted (denied publishes
  aren't counted).
- Server publishes check the flushed total before the batch and stop at the
  remaining count; the REST publish result reports `quota_exceeded` for the
  rest of the batch.
- `realtime_quota_denials_total{kind}` counts denials (`daily_publishes`,
  `daily_connection_minutes`, `max_connections`). Alert on a sustained rate
  for a project that shouldn't be near its limit.

