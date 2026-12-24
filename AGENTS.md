# fimidx-monorepo's agent instructions

## Project Overview

fimidx provides dx utils for building and managing web applications. It provides logs management, objs for storage, callbacks for cron-style automations, client tokens, members, permissions for authentication and authorization, etc.

## Code Style & Conventions

- Prefer async functions over sync functions.
- Generate UUID identifiers with UUID v7 from the `uuid` package (`import {v7 as uuidv7} from 'uuid'`). Use the generated UUID as-is for correlation IDs; prefix resource IDs with their resource type using `prefixObjId` from `/fimidx-core/src/definitions/obj.ts`.
- Do not use Mongo's `_id`; use the `id` field on every collection.
- For UI work, use existing shadcn/ui components wherever they fit; compose or extend them before building custom UI.
- When adding new implementations or features to fimidx, consider whether MCP support should also be added or updated (e.g. exposing or extending tools in `ixtb-nextjs/src/lib/serverHelpers/mcp/tools.ts`, enforcing appropriate permissions, and writing clear agent-facing tool descriptions and workflows).

## Architecture

- fimidx-core implements core shared utilities across packages.
- fimidx-js implements JS SDK and CLI.
- fimidx-log-files-consumer monitors and ingests logs from log outputs like log files.
- fimidx-mfdoc implements mfdoc definitions for generating SDKs. It is used on fimidx-js for generating endpoint types and functions.
- fimidx-node-server implements an internal Node.js server for processing internal ops and calling callbacks.
- fimidx-realtime implements the multi-tenant WebSocket server (uWebSockets.js plus Redis). Its protocol, policy, publish and limit logic live in `fimidx-core/src/realtime` and `fimidx-core/src/serverHelpers/realtime`; the SDK mirror lives in `fimidx-js/src/realtime` and must stay identical to core's v1 protocol (checked by `fimidx-realtime/src/__tests__/sdk.test.ts`). Realtime publish, kick and revoke from REST or MCP go through `ixtb-nextjs/src/lib/endpoints/external/realtime/realtimeOperations.ts` so they are authorized and audited the same way. Webhooks are sent by a separate worker (`fimidx-realtime/src/webhookMain.ts`, `pnpm start:webhooks`), never by socket nodes. See `notes/impls/realtime.md`.
- fimidx-winston-transport implements a Winston transport for draining logs to fimidx.
- ixtb-nextjs implements a UI, and internal and external REST API layer for fimidx.
