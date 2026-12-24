# Operating fimidx realtime

For on-call and for anyone sizing a deployment. Design and behavior live in
[realtime.md](./realtime.md); this file is what to watch, what the numbers are
and what to do when something breaks.

Everything here was measured or exercised on one development machine against
local Mongo and Redis. There is no staging environment yet (the staging deploy
and staging load and failover tests were deferred). Treat the capacity figures
as a floor to plan from, and repeat the load test in `load.test.ts` on the real
hardware before putting a customer on it.

## What runs

| Process | Start | Ports | Needs |
| --- | --- | --- | --- |
| Socket node (several) | `pnpm start` in `fimidx-realtime` | 4141 sockets, 4142 admin (`/livez`, `/readyz`, `/metrics`) | Mongo, Redis |
| Webhook worker (one or more) | `pnpm start:webhooks` | 4143 (`/healthz`, `/readyz`, `/metrics`) | Mongo, Redis |
| Control plane | `ixtb-nextjs` | web | Mongo, Redis |

Redis holds all live state, so any node can die. Mongo holds keys, rules and
quotas (cached by nodes for 30 seconds and pushed on change) and the daily usage
history. Redis keys all start with `REDIS_KEY_PREFIX` (`rt:` after it); examples
below write it as `<prefix>`.

Alert rules are in [`fimidx-realtime/ops/alerts.yml`](../../fimidx-realtime/ops/alerts.yml)
and are checked against the code by `src/__tests__/alerts.test.ts`: every metric,
label value and runbook link in them has to exist.

## Capacity and overload

### Measured on one node

One uWebSockets node process, one room that every connection has joined, server
publishes of about 200 bytes (`src/__tests__/load.test.ts`; rerun with
`REALTIME_LOAD=1 REALTIME_LOAD_SIZES=1000,5000 pnpm test src/__tests__/load.test.ts`).
A development Mac with the load generator, Mongo and Redis on the same machine.

| Connections | Publishes | Delivered | Deliveries/s | Latency p50 / p99 | Node CPU (one core) | RSS |
| --- | --- | --- | --- | --- | --- | --- |
| 1,000 | 50/s | 500k of 500k | 48k | 18 / 107 ms | 29% | 165 MB |
| 5,000 | 10/s | 500k of 500k | 49k | 3 / 11 ms | 31% | 240 MB |
| 10,000 | 10/s | 1.0M of 1.0M | 100k | 1 / 5 ms | 48% | 243 MB |
| 10,000 | 20/s | 2.0M of 2.0M | 186k | 162 / 536 ms | 85% | 273 MB |
| 10,000 | 40/s | 4.0M of 4.0M | 176k | 353 / 998 ms | 84% | 248 MB |

What to take from it:

- **Fan-out is the limit, not connections.** One node delivered about 100k
  messages a second with a 5 ms p99, and topped out near 180k, after which
  latency climbs but nothing is lost. Plan for no more than 100k deliveries a
  second per node: `members in the room x publishes per second`, summed over
  rooms.
- **Idle connections are cheap**: about 10 to 30 KB each, on top of about 135 MB
  for the process. 10,000 connections tested; 50,000 (the default cap,
  `REALTIME_MAX_CONNECTIONS_PER_NODE`) is extrapolated to roughly 1 GB. The test
  machine can't open many more than 16k loopback connections to one port, so
  confirm 30k to 50k on real hardware with several load generators.
- **Connecting**: 10,000 sockets authenticated and joined in 3 to 5 seconds with
  200 in flight. Clients that reconnect together after a restart are limited by
  `REALTIME_UPGRADES_PER_IP_PER_10S` and `REALTIME_MAX_UNAUTHENTICATED_PER_NODE`
  (see the limits table in realtime.md), so a proxy that hides client IPs needs
  `REALTIME_TRUST_PROXY=true` or these will refuse real users. Set
  `REALTIME_TRUSTED_PROXY_HOPS` to the number of proxies that append to
  `X-Forwarded-For` (2 for Cloudflare then fimiproxy); the node reads the client
  that many entries from the right, so client-supplied entries are ignored.
  Clients that reach fimiproxy without going through Cloudflare can still pick
  their address unless the origin only accepts Cloudflare IPs.
- Nothing was dropped at any rate tested. The node never reordered or lost a
  message, and the load test fails if any delivery is missing.

### Sizing a fleet

1. Fan-out per node <= 100k deliveries a second at the busiest hour.
2. Connections per node <= 40k (alert) and memory under 2 GB (alert).
3. Keep **one node's worth of spare** per rolling deploy: while a node drains,
   its sockets reconnect to the rest, so the others must hold their own load plus
   `connections / (nodes - 1)` more. Three nodes is the practical minimum.
4. Redis is shared by every node: it executes every publish script and carries
   every room channel. Watch `realtime_redis_rtt_seconds`; if it climbs
   alongside load, scale Redis before nodes.
5. Daily project quotas (see [Rate limits and quotas](#rate-limits-and-quotas))
   are the protection against one project using the fleet.

### Overload symptoms

- `RealtimeEventLoopLag`: lag above 250 ms for five minutes means the node is
  CPU bound. Latency has already grown by then. Add nodes, or find the one room
  with a huge member list and a high publish rate (the Rooms page lists active
  rooms with their member counts).
- `RealtimeConnectionsRejected`: upgrades refused. `realtime_upgrade_rejections_total`
  carries a `reason`: `node_full` (connection cap, add nodes), `upgrade_rate` and
  `unauthenticated_limit` (reconnect storm or a proxy hiding client IPs),
  `not_ready` (the node is draining or lost Redis), `origin` (a project's allowed
  origins are wrong or the site changed domain), `policy_unavailable` (see
  [Policy store outage](#policy-store-outage)), `subprotocol` (a client isn't
  sending `fimidx.realtime.v1`).
- `RealtimeMemoryHigh` with a flat connection count points at retained buffers,
  often slow consumers (see below). Capture a heap snapshot if you can, then
  drain the node and replace it.

## Node down or not ready

Alerts: `RealtimeNodeDown`, `RealtimeNodeNotReady`, `RealtimeFleetCapacityLow`,
`RealtimeCrashedNodesCleaned`.

1. `curl -s :4142/readyz`. `draining` means someone is deploying or stopped it
   with SIGTERM. `not ready` means Redis or the control subscription is down;
   go to [Redis trouble](#redis-trouble).
2. Process gone: look at the last log lines and the exit code. Exit 0 is a
   drain. A signal 9 with `RealtimeCrashedNodesCleaned` firing afterwards is an
   OOM kill or someone's `kill -9`.
3. Clients are fine either way. A drained node closes sockets with 1012 in
   batches (`REALTIME_DRAIN_BATCH_SIZE` per `REALTIME_DRAIN_BATCH_INTERVAL_MS`),
   and a crashed node's sockets drop with 1006. The SDK reconnects and resumes
   from its last sequence number, so nobody sees a gap or a duplicate
   (`chaos.test.ts` rolls and crashes nodes under load to prove it).
4. A crashed node leaves leases behind. Connection slots free after
   `REALTIME_CONNECTION_LEASE_MS` (90 s). Until then a user with a per-user limit
   of 1 can see 4429 on reconnect and the SDK backs off. Room membership and
   presence for the dead node are cleaned by the next live node's maintenance
   pass (`realtime_dead_nodes_cleaned_total` ticks); `member.left` webhooks fire
   from that cleanup.
5. Start a replacement. Nodes are stateless; nothing needs restoring.
6. If every node is down, clients keep retrying with bounded backoff and resume
   when one returns. The control plane still accepts server publishes: they land
   in Redis (history and webhooks keep working) but live delivery waits for
   nodes.

**Rolling deploy**: SIGTERM the node; `/readyz` goes 503 immediately, so the load
balancer stops routing to it, and the node closes its sockets in batches and
exits 0 when they are gone. Give the process a grace period of at least
`connections / REALTIME_DRAIN_BATCH_SIZE x REALTIME_DRAIN_BATCH_INTERVAL_MS`
(about 20 s for 50k with the defaults) before escalating to SIGKILL. Start the
replacement, wait for `/readyz` 200, then move to the next node. One node at a
time.

## Redis trouble

Alerts: `RealtimeRedisOutage`, `RealtimeRedisPingFailing`, `RealtimeRedisSlow`,
`RealtimeMembershipRepairs`.

What the node does on its own:

- Either Redis connection down: `/readyz` goes 503 at once so the load balancer
  stops sending new connections; open sockets stay.
- Still down after `REALTIME_REDIS_OUTAGE_CLOSE_MS` (10 s): sockets close with
  1012 and clients retry with backoff.
- When Redis returns: policy cache is dropped, every connection is rechecked
  against revocations that were missed, and members get `resync_required`
  (`redis-recovered`) because live messages during the outage are gone. The SDK
  turns that into a resume from history when the room keeps history, otherwise
  the app refetches its snapshot.

What you do:

1. Find out whether it's Redis (`redis-cli PING`, provider status, failover in
   progress) or the network path from one node
   (`realtime_redis_rtt_seconds` on every node: one bad node vs all).
2. Failover to a replica loses the writes since the last replication. Effects:
   a few acknowledged publishes missing from history (resume then reports a gap
   and the client resyncs), usage undercounted by up to the replication lag,
   revocations written just before the failover not applied. Re-issue important
   revocations (`/api/realtime/revoke`) after a failover.
3. If Redis was **flushed or replaced empty** (the worst case): rooms lose their
   epoch, so resumes become `epoch` resyncs, as designed. Presence is rebuilt as
   nodes reconcile (`realtime_membership_repairs_total` rises). Connection slots
   rebuild on the next lease renewal. Revocations are lost: re-issue any that
   matter. Webhook retries and dead letters are lost.
4. **Slow, not down**: `RealtimeRedisSlow` plus rising event-loop lag means
   publish scripts queue behind something. Look for a huge room, a slow
   `KEYS`/`SCAN` from another tool, or a saturated Redis CPU (`redis-cli --latency`).
   Never run `FLUSHALL` or `FLUSHDB` on a shared instance.
5. After recovery, check `RealtimeNodeNotReady` clears and
   `increase(realtime_redis_outages_total[10m])` stops growing.

## Slow consumers

Alerts: `RealtimeSlowConsumers`, `RealtimeJoinBufferOverflows`.

- A socket whose outbound buffer passes `REALTIME_MAX_BACKPRESSURE_BYTES` (1 MiB)
  is closed (`realtime_backpressure_closes_total`). The client reconnects and
  resumes. A few per hour is mobile networks; a sustained burst usually means one
  room is publishing much faster than its members read, often a presence storm or
  an app sending large payloads every frame.
- `realtime_backpressure_drains_total` shows sockets that caught up. Closes without
  drains point at one bad receiver.
- Find the room: the room inspector shows size and recent history. Cut the cause
  (the rule's `maxPayloadBytes` and `publishRatePerSec`), or tell the
  customer. Don't raise the backpressure limit as a fix; memory per slow socket
  grows by that amount.
- `realtime_join_buffer_overflows_total`: a join took so long that more than
  1,000 live messages piled up behind its history replay, so the member gets a
  snapshot resync instead. Fine occasionally; frequent means very hot rooms with
  large history reads.

## Connection churn and auth failures

Alerts: `RealtimeAbnormalCloseSpike`, `RealtimeAuthFailures`.

- Abnormal closes are 1006 on an authenticated socket: the network, a proxy idle
  timeout or a node crash. Check `realtime_connections_closed_total` by `code`,
  and whether it follows one node, one deploy or one client version. A proxy
  or load balancer idle timeout shorter than the node's 32 s idle timeout (it
  pings automatically to keep sockets alive) looks exactly like this.
- Auth failures carry a `reason`. Token problems (bad signature, wrong audience,
  expired, wrong key id) mean the app's token route is broken or minting with the
  wrong key; compare `kid` with the project's keys page, and check the app server
  clock (tokens allow 30 s of skew). `timeout` means sockets that never sent
  `auth`, usually a client bug or a scanner. `refresh_forbidden` means refreshes
  that changed identity.
- Close codes the SDK treats as final: 4401, 4403, 4404, 4409. A burst of 4403 is
  often a deliberate mass kick or a rule or grant change; the project's audit
  log records every kick, revoke, publish and configuration change.
- Known abuse: kick and revoke by `sub`, `jti` or pattern with
  `/api/realtime/kick` and `/api/realtime/revoke` (permission `realtime:kick`).
  Revocations apply on every node within a second through the control channel and
  survive node restarts in Redis.
- **Signing key leaked**: add a new key, switch the app's token route to it,
  then disable the old key on the Keys page and delete it. Nodes notice through
  the control channel (within the 30 s policy cache at worst), and connections
  that were authenticated with the old key are closed at their next recheck.
  Tokens live 15 minutes at most, so nothing minted with it outlasts that.

## Rate limits and quotas

Alerts: `RealtimeRateLimiting`, `RealtimeQuotaDenials`.

- `realtime_rate_limited_total{scope}`: `connection_publish`,
  `connection_bytes`, `connection_presence`, `connection_history`, `queue`
  (too many pending frames), and Redis bucket scopes such as user or project.
  One client over its own limit is its problem; the same `scope` across many
  users at once means a deploy of a chatty client. Clients get `rate_limited`
  with `retryAfterMs` and the SDK honors it.
- `realtime_quota_denials_total{kind}` is a project hitting an operator-set
  quota: `daily_publishes`, `daily_connection_minutes`, `max_connections`.
  Look at it with:

  ```sh
  pnpm quota get <projectId>          # in fimidx-realtime
  ```

  and the project's Usage page. To raise the limit right away (it takes effect on
  every node in about a second, no restart):

  ```sh
  pnpm quota set <projectId> --daily-publishes 2000000 --max-connections 5000
  ```

  `set` replaces the whole quota, so repeat the other limits you want to keep;
  `pnpm quota clear <projectId>` returns to platform defaults. A value of 0
  blocks (`dailyPublishes` 0 stops all publishing; `dailyConnectionMinutes` 0 and
  `maxConnections` 0 refuse new connections).
- Daily limits reset at 00:00 UTC. A denied publish gets `quota_exceeded` with
  `retryAfterMs` until then, and isn't counted. Open connections are never cut
  off by `dailyConnectionMinutes`.
- Expect overshoot across nodes of about `nodes x rate x (REALTIME_QUOTA_CACHE_MS +
  REALTIME_USAGE_FLUSH_MS)`. A quota is a spend cap, not a transaction; leave
  headroom if a hard number matters.

## Usage pipeline

Alerts: `RealtimeUsageFlushFailing`, `RealtimeUsageSyncFailing`.

Nodes flush counters to Redis every 10 s (`REALTIME_USAGE_FLUSH_MS`); one node
copies each day's totals to Mongo every minute (`REALTIME_USAGE_SYNC_MS`, guarded
by a Redis lock). The Usage page reads today's numbers from Redis and older days
from Mongo, so a failing sync doesn't blank anything: it only means history
older than Redis's retention can't be refreshed.

- Flush failing: usage and **daily quotas undercount** while it lasts, because
  they read the same counters. Usually it's Redis; see [Redis trouble](#redis-trouble).
  A crash loses at most one flush interval of counts.
- Sync failing: check Mongo health and `rt:usage:days` index. A stuck lock clears
  itself after its TTL. After fixing Mongo the next successful sync backfills the
  days Redis still holds.

## Webhook delivery

Alerts: `RealtimeWebhookWorkerDown`, `RealtimeWebhookWorkerErrors`,
`RealtimeWebhookDeadEvents`, `RealtimeWebhookFailureRate`.

Events are appended to the Redis stream `<prefix>rt:wh` by the same scripts that
change membership; the worker delivers them at least once.

- **No worker**: the stream grows to its cap (about 50,000 entries) and then
  discards the oldest, so a worker outage longer than that loses events. Start a
  worker; it drains from where the group left off. Pending entries held by a dead
  worker are reclaimed by another after 10 minutes.
- **A receiver failing** (`failed` results): the worker retries with backoff
  (1 s doubling to 5 min, 8 attempts). Nothing to do on our side; tell the
  customer. Events are not lost until the 8th attempt.
- **`blocked`**: the destination resolved to a private, loopback or metadata
  address, or isn't https. Those go straight to the dead list. Fix the rule URL.
- **Dead events** (`result="dead"`): kept in `<prefix>rt:wh:dead` (capped).
  Inspect with `redis-cli XRANGE <prefix>rt:wh:dead - + COUNT 20`; each entry
  keeps the original stream entry. There is no automatic replay. The
  customer reconciles from the history API (`rooms/history`) or their own state.
  Per-project recent results (status code, error, attempt) are in
  `<prefix>rt:wh:log:<projectId>`.
- Duplicates are expected after a worker dies mid-delivery; receivers dedupe on
  `events[].id`.
- Worker metrics are on its own port: `realtime_webhook_events_total{result}`
  (`delivered`, `retry`, `dead`, `no_target`), `realtime_webhook_deliveries_total{result}`
  (`ok`, `failed`, `blocked`) and `realtime_webhook_worker_errors_total`.
  Worker errors are the loop itself failing (Redis or Mongo), not a customer
  endpoint.

## Policy store outage

No dedicated alert; it shows up as `realtime_upgrade_rejections_total{reason="policy_unavailable"}`
(inside `RealtimeConnectionsRejected`) and Mongo's own alerts.

Keys, rules and quotas come from Mongo through a 30 s cache. When Mongo is
unreachable and a project's cache entry has expired, the node **fails closed**
for new connections: it answers 503 `policy_unavailable` rather than guessing at
an old policy. Connections that are already open keep working and keep receiving
messages: periodic grant rechecks that can't read policy are skipped instead of
closing everyone (`chaos.test.ts`). Targeted changes made during the outage
(kick, revoke, key change) still take effect, because they are delivered over
Redis, but a control-driven recheck that can't load policy closes the affected
connection with 1012 so it re-authenticates once Mongo is back.

When Mongo returns, new connections succeed within one cache refresh. No restart
needed. SDK clients retry with backoff the whole time.

## Other operational tasks

- **Erase a user's history** (privacy request): dashboard "Erase a user's
  history" on the Rooms page, `POST /api/realtime/subjects/delete-events`, or the
  `realtime_delete_subject_events` MCP tool. Needs `realtime:configure` and is
  audited. It removes events the user published, from every room that still
  holds them; webhooks already delivered are the customer's to delete.
- **Stop a project immediately**: set its quota to zero (`pnpm quota set <projectId>
  --max-connections 0 --daily-publishes 0`) so nothing new connects or publishes,
  then clear the rooms with `/api/realtime/kick` and `roomPattern: "*:*"`
  (members leave every room; the sockets themselves stay open but empty).
  Undo with `pnpm quota clear <projectId>`.
- **Look inside a room**: Rooms page (members, presence, recent events) or
  `rooms/presence` and `rooms/history` over REST and MCP.

## Chaos coverage

Tests that kill or degrade real parts, run by `pnpm test` in `fimidx-realtime`.
Shared Mongo and Redis are never flushed; each run owns its Mongo database and
Redis prefix.

| Scenario | Where | What it proves |
| --- | --- | --- |
| Rolling restart, replacement and `kill -9` of nodes under publish load, behind a TCP balancer, 12 SDK subscribers | `chaos.test.ts` | Every subscriber sees every event exactly once, in order, with no resync; connection slots settle after leases lapse |
| Policy store down | `chaos.test.ts` | Open connections keep their messages; new ones are refused; recovery without restart |
| Redis subscriber connection lost briefly | `lifecycle.test.ts` | Resubscribe, missed revocations applied, members told to resync |
| Redis down past the outage window | `lifecycle.test.ts` | Sockets close with 1012, node ready again after Redis returns |
| Drain | `lifecycle.test.ts` | Jittered batches, 1012, slots released |
| SIGTERM and SIGKILL of node processes | `lifecycle.test.ts` | Graceful exit 0; crashed slots held until lease expiry |
| Crashed node's presence and membership | `presence.test.ts`, `webhooks.test.ts` | Dead node's members removed after the lease, `member.left` and `room.vacated` still reported |
| Webhook worker crashes and receiver failures | `webhooks.test.ts` | Redelivery after a worker dies with stable IDs, two workers never double-deliver, dead letters after the last attempt |
| Daily quota under sustained load on two nodes | `quotas.test.ts` | Overshoot bounded; usage equals what was accepted |
| Slow consumers and rate limits | `limits.test.ts` | Slow consumers closed without stalling other members; `retryAfterMs` hints |

Not covered, and worth a game day on real infrastructure: Redis failover under
load with real replication lag, a network partition between one node and Redis,
a Mongo outage while rules change, and load balancer behavior with 50k
connections draining at once.

## Alerts and what to expect

| Alert | Severity | First look |
| --- | --- | --- |
| `RealtimeNodeDown`, `RealtimeNodeNotReady`, `RealtimeFleetCapacityLow` | page | [Node down or not ready](#node-down-or-not-ready) |
| `RealtimeRedisOutage`, `RealtimeRedisPingFailing` | page | [Redis trouble](#redis-trouble) |
| `RealtimeEventLoopLag` | page | [Capacity and overload](#capacity-and-overload) |
| `RealtimeWebhookWorkerDown` | page | [Webhook delivery](#webhook-delivery) |
| Everything else | ticket or info | Section named by the alert's `runbook` annotation |

To check the rules parse and still match the code: `pnpm test src/__tests__/alerts.test.ts`.
To lint them with Prometheus itself: `promtool check rules fimidx-realtime/ops/alerts.yml`.
Metric cardinality is bounded: no label carries project, room, user or
connection IDs, so the node's `/metrics` stays a few KB however many tenants it
serves.
