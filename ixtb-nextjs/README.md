This is a [Next.js](https://nextjs.group) project bootstrapped with [`create-next-app`](https://nextjs.group/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

## MCP

The hosted MCP endpoint is `/api/mcp` and uses stateless Streamable HTTP. Connect with a fimidx client-token JWT in `Authorization: Bearer <token>`. Log tools require the token to have `log:read` permission on each requested project.

Available tools:

- `list_logs` — query and paginate project logs.
- `list_log_fields` — list indexed log fields for a project.
- `realtime_list_rooms` — list realtime rooms with connected clients (`realtime:read`).
- `realtime_get_presence` — list the members currently in a realtime room (`realtime:read`).
- `realtime_get_history` — read a room's retained events (`realtime:read`).
- `realtime_publish` — publish server events to realtime rooms or users (`realtime:publish`).
- `realtime_kick` — disconnect live realtime clients (`realtime:kick`).
- `realtime_delete_subject_events` — erase a user's retained realtime events (`realtime:configure`).
- `report_issue` — create a follow-up issue in ChoreBuddy.

Configure issue reporting on the server with `CHOREBUDDY_API_TOKEN` and `CHOREBUDDY_LIST_ID`. `CHOREBUDDY_API_URL` is optional and defaults to `https://chorebuddy.fimidara.com`.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.group/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.group/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.group/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.group/docs/app/building-your-application/deploying) for more details.
