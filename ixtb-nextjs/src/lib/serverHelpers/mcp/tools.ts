import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getLogFieldsSchema, getLogsSchema } from "fimidx-core/definitions/log";
import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import { fimidxConsoleLogger } from "fimidx-core/common/logger/fimidx-console-logger";
import { getLogFields, getLogs } from "fimidx-core/serverHelpers/index";
import { z } from "zod";
import { v7 as uuidv7 } from "uuid";
import type { IClientToken } from "fimidx-core/definitions/clientToken";
import { checkPermissionForClientTokenOrUser } from "@/src/lib/serverHelpers/permissions";

export type FimidxMcpActor = {
  clientToken: IClientToken;
  userId: string;
};

function auditTool(actor: FimidxMcpActor, toolName: string) {
  fimidxConsoleLogger.log("MCP tool call", {
    userId: actor.userId,
    clientTokenId: actor.clientToken.id,
    toolName,
    createdAt: new Date().toISOString(),
  });
}

function textResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

function errorResult(error: unknown) {
  const message = error instanceof Error ? error.message : "Tool request failed";
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

async function requireLogRead(actor: FimidxMcpActor, projectId: string) {
  await checkPermissionForClientTokenOrUser({
    userId: actor.userId,
    clientToken: actor.clientToken,
    projectId,
    action: kFimidxPermissions.log.read,
  });
}

export function createFimidxMcpServer(actor: FimidxMcpActor) {
  const server = new McpServer({ name: "fimidx", version: "1.0.0" });

  server.registerTool(
    "list_logs",
    {
      description:
        "List logs for a project. Supports the same query, sorting, and pagination filters as the fimidx logs API. Requires log:read permission on the project.",
      inputSchema: getLogsSchema.shape,
    },
    async (args) => {
      auditTool(actor, "list_logs");
      try {
        const input = getLogsSchema.parse(args);
        await requireLogRead(actor, input.query.projectId);
        return textResult(await getLogs({ args: input }));
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "list_log_fields",
    {
      description:
        "List indexed log fields for a project, optionally filtered by path. Requires log:read permission on the project.",
      inputSchema: getLogFieldsSchema.shape,
    },
    async (args) => {
      auditTool(actor, "list_log_fields");
      try {
        const input = getLogFieldsSchema.parse(args);
        await requireLogRead(actor, input.query.projectId);
        return textResult(await getLogFields({ args: input }));
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "report_issue",
    {
      description:
        "Report a fimidx product issue for follow-up. Requires CHOREBUDDY_API_TOKEN and CHOREBUDDY_LIST_ID server configuration.",
      inputSchema: {
        title: z.string().trim().min(3).max(160),
        details: z.string().trim().min(10).max(10_000),
      },
    },
    async ({ title, details }) => {
      auditTool(actor, "report_issue");
      try {
        const token = process.env.CHOREBUDDY_API_TOKEN?.trim();
        const listId = process.env.CHOREBUDDY_LIST_ID?.trim();
        if (!token || !listId) {
          throw new Error("Issue reporting is not configured");
        }

        const response = await fetch(
          `${process.env.CHOREBUDDY_API_URL?.trim() || "https://chorebuddy.fimidara.com"}/api/v1/lists/${encodeURIComponent(listId)}/chores`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              title,
              description: `${details}\n\nReported by fimidx MCP user ${actor.userId} (client token ${actor.clientToken.id}).`,
              tagNames: ["feedback", "mcp"],
              externalId: `fimidx-mcp-issue-${uuidv7()}`,
            }),
            cache: "no-store",
          }
        );
        if (!response.ok) {
          throw new Error(`Issue report failed (${response.status})`);
        }
        const chore = (await response.json()) as { id?: string };
        if (!chore.id) throw new Error("Issue tracker returned an invalid response");
        return textResult({ ok: true, issueId: chore.id });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  return server;
}
