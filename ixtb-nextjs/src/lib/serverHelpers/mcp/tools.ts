import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { fimidxConsoleLogger } from "fimidx-core/common/logger/fimidx-console-logger";
import type { IClientToken } from "fimidx-core/definitions/clientToken";
import type { GetGroupsEndpointArgs } from "fimidx-core/definitions/group";
import {
  getLogFieldsSchema,
  getLogsSchema,
  type ILog,
} from "fimidx-core/definitions/log";
import {
  numberMetaQuerySchema,
  objRecordQueryItemNumberValueSchema,
  objRecordQueryListSchema,
  objSortListSchema,
  stringMetaQuerySchema,
} from "fimidx-core/definitions/obj";
import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import {
  publishRealtimeEndpointSchema,
  realtimeServerMessageSchema,
} from "fimidx-core/definitions/realtimeApi";
import { kId0 } from "fimidx-core/definitions/system";
import {
  getGroups,
  getLogFields,
  getLogs,
  getPermissions,
  getProjects,
} from "fimidx-core/serverHelpers/index";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import {
  deleteRealtimeSubjectEvents,
  getRealtimeHistory,
  getRealtimePresence,
  kickRealtime,
  listRealtimeRooms,
  publishRealtime,
} from "@/src/lib/endpoints/external/realtime/realtimeOperations";
import { checkPermissionForClientTokenOrUser } from "@/src/lib/serverHelpers/permissions";

export type FimidxMcpActor = {
  clientToken: IClientToken;
  userId: string;
};

/** Read-only, closed-world lookups against fimidx data. */
const kReadOnlyAnnotations: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

/** Sends events to connected clients; retries with the same message id dedupe. */
const kRealtimePublishAnnotations: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

/** Disconnects live clients; repeating it has no further effect. */
const kRealtimeKickAnnotations: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
};

/** Permanently erases retained events; repeating it removes nothing more. */
const kRealtimeDeleteAnnotations: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

/** Creates a new external feedback record; each call adds another item. */
const kReportIssueAnnotations: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

type NumberMetaQuery = z.infer<typeof numberMetaQuerySchema>;

const DURATION_UNITS_MS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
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

function parseDurationToMs(since: string): number {
  const match = since.trim().match(/^(\d+)\s*(ms|s|m|h|d|w)$/i);
  if (!match) {
    throw new Error(
      `Invalid 'since' duration "${since}". Expected a relative duration like "15m", "1h", "24h", "7d", or "30s".`
    );
  }
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  return amount * DURATION_UNITS_MS[unit];
}

function parseTimestampToMs(value: string | number, label: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Invalid '${label}' timestamp: ${value}`);
    }
    return value;
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new Error(
      `Invalid '${label}' timestamp "${value}". Use an ISO-8601 date string (e.g. "2026-12-10T12:00:00Z") or epoch milliseconds.`
    );
  }
  return parsed;
}

function buildCreatedAtQuery(params: {
  since?: string;
  from?: string | number;
  to?: string | number;
  existing?: NumberMetaQuery;
  nowMs?: number;
}): NumberMetaQuery | undefined {
  const { since, from, to, existing, nowMs = Date.now() } = params;
  if (!since && from === undefined && to === undefined) {
    return existing;
  }

  const next: NumberMetaQuery = { ...(existing ?? {}) };
  if (since) {
    next.gte = nowMs - parseDurationToMs(since);
  }
  if (from !== undefined) {
    next.gte = parseTimestampToMs(from, "from");
  }
  if (to !== undefined) {
    next.lte = parseTimestampToMs(to, "to");
  }
  return next;
}

function matchesLogSearch(
  log: ILog,
  search: string,
  caseSensitive: boolean
): boolean {
  const haystack = JSON.stringify(log.data ?? {});
  if (caseSensitive) {
    return haystack.includes(search);
  }
  return haystack.toLowerCase().includes(search.toLowerCase());
}

async function listAccessibleOrgs(
  actor: FimidxMcpActor,
  params: { name?: string; page?: number; limit?: number } = {}
) {
  const groupId = actor.clientToken.groupId;
  // getGroups only applies projectId when provided, so org lookups are bounded
  // by the token's groupId instead. The core schema marks projectId required
  // for update/delete safety, so it is cast away here for this read-only query.
  const args = {
    query: {
      ...(groupId ? { id: { eq: groupId } } : {}),
      ...(params.name ? { name: { like: params.name } } : {}),
    },
    page: params.page,
    limit: params.limit,
  } as GetGroupsEndpointArgs;
  const result = await getGroups({ args });

  return {
    orgs: result.groups.map((group) => ({
      id: group.id,
      name: group.name,
      description: group.description,
      createdAt: group.createdAt,
      updatedAt: group.updatedAt,
    })),
    page: result.page,
    limit: result.limit,
    hasMore: result.hasMore,
  };
}

async function listAccessibleProjects(
  actor: FimidxMcpActor,
  params: {
    orgId?: string;
    orgName?: string;
    name?: string;
    page?: number;
    limit?: number;
  } = {}
) {
  const tokenGroupId = actor.clientToken.groupId;
  const tokenProjectId = actor.clientToken.projectId;

  if (params.orgId && tokenGroupId && params.orgId !== tokenGroupId) {
    return {
      projects: [],
      page: params.page ?? 1,
      limit: params.limit ?? 100,
      hasMore: false,
    };
  }

  const orgsResult = await listAccessibleOrgs(actor, {
    name: params.orgName,
  });

  const matchingOrgs = params.orgId
    ? orgsResult.orgs.filter((org) => org.id === params.orgId)
    : orgsResult.orgs;

  if (matchingOrgs.length === 0) {
    return {
      projects: [],
      page: params.page ?? 1,
      limit: params.limit ?? 100,
      hasMore: false,
    };
  }

  const orgNameById = new Map(matchingOrgs.map((org) => [org.id, org.name]));
  const allProjects: Array<{
    id: string;
    name: string;
    description?: string | null;
    orgId: string;
    orgName: string;
    createdAt: Date;
    updatedAt: Date;
  }> = [];

  let hasMore = false;
  for (const org of matchingOrgs) {
    const result = await getProjects({
      args: {
        query: {
          orgId: org.id,
          ...(params.name ? { name: { like: params.name } } : {}),
        },
        page: params.page,
        limit: params.limit,
      },
    });
    if (result.hasMore) hasMore = true;

    for (const project of result.projects) {
      if (
        tokenProjectId &&
        tokenProjectId !== kId0 &&
        project.id !== tokenProjectId
      ) {
        continue;
      }
      allProjects.push({
        id: project.id,
        name: project.name,
        description: project.description,
        orgId: project.orgId,
        orgName: orgNameById.get(project.orgId) ?? org.name,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      });
    }
  }

  return {
    projects: allProjects,
    page: params.page ?? 1,
    limit: params.limit ?? 100,
    hasMore,
  };
}

type ProjectSelectorInput = {
  projectId?: string;
  orgName?: string;
  projectName?: string;
  project?: string;
  query?: {
    projectId?: string;
  };
};

async function resolveProjectId(
  actor: FimidxMcpActor,
  input: ProjectSelectorInput
): Promise<string> {
  const directId = input.projectId ?? input.query?.projectId;
  if (directId) {
    return directId;
  }

  let orgName = input.orgName?.trim() || undefined;
  let projectName = input.projectName?.trim() || undefined;

  if (input.project?.trim()) {
    const slug = input.project.trim();
    const slashIdx = slug.indexOf("/");
    if (slashIdx !== -1) {
      orgName = orgName ?? slug.slice(0, slashIdx).trim();
      projectName = projectName ?? slug.slice(slashIdx + 1).trim();
    } else {
      projectName = projectName ?? slug;
    }
  }

  if (!projectName) {
    throw new Error(
      "A project identifier is required. Provide 'projectId' (or 'query.projectId'), 'orgName' + 'projectName', or 'project' (e.g. \"orgName/projectName\"). Call 'list_projects' to discover available projects."
    );
  }

  const { projects } = await listAccessibleProjects(actor, {
    orgName,
    name: projectName,
  });

  if (projects.length === 0) {
    const targetDesc = orgName ? `${orgName}/${projectName}` : projectName;
    throw new Error(
      `No accessible project matched "${targetDesc}". Call 'list_projects' or 'list_orgs' to see available projects and verify spelling.`
    );
  }

  const normalizedProject = projectName.toLowerCase();
  const normalizedOrg = orgName?.toLowerCase();
  const exactMatches = projects.filter(
    (p) =>
      p.name.toLowerCase() === normalizedProject &&
      (!normalizedOrg || p.orgName.toLowerCase() === normalizedOrg)
  );

  const candidates = exactMatches.length > 0 ? exactMatches : projects;
  if (candidates.length === 1) {
    return candidates[0].id;
  }

  const formatted = candidates
    .map((p) => `${p.orgName}/${p.name} (projectId: ${p.id})`)
    .join(", ");
  throw new Error(
    `Multiple projects matched "${orgName ? `${orgName}/${projectName}` : projectName}": ${formatted}. Specify 'projectId' or both 'orgName' and 'projectName' to disambiguate.`
  );
}

// Codex expects a single schema in JSON Schema "items". Zod tuples emit
// an array of schemas, so advertise each pair as a fixed-length array.
const mcpBounds = () =>
  z.array(objRecordQueryItemNumberValueSchema)
    .length(2)
    .pipe(numberMetaQuerySchema.shape.between.unwrap());

const mcpCreatedAt = numberMetaQuerySchema.extend({
  between: mcpBounds().optional(),
});

const [firstFilter, ...otherFilters] = objRecordQueryListSchema.element.options.map(
  (filter) =>
    filter.shape.op.value === "between"
      ? filter.extend({ value: mcpBounds() })
      : filter
);
const mcpLogsQuery = z
  .array(z.discriminatedUnion("op", [firstFilter, ...otherFilters]))
  .max(100);

const mcpListLogsInputShape = {
  projectId: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Exact project ID. Optional if 'orgName'+'projectName', 'project', or 'query.projectId' is provided."
    ),
  orgName: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Organization name to resolve the project with 'projectName' (alternative to 'projectId')."
    ),
  projectName: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Project name to resolve (optionally paired with 'orgName'; alternative to 'projectId')."
    ),
  project: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Project slug shorthand: \"orgName/projectName\" or an unambiguous \"projectName\"."
    ),
  since: z
    .string()
    .min(2)
    .optional()
    .describe(
      "Relative time-range shorthand applied to top-level 'createdAt', e.g. \"15m\", \"1h\", \"24h\", \"7d\", \"30s\"."
    ),
  from: z
    .union([z.string().min(1), z.number()])
    .optional()
    .describe(
      "Start timestamp (inclusive) applied to top-level 'createdAt'. Accepts ISO-8601 string or epoch ms."
    ),
  to: z
    .union([z.string().min(1), z.number()])
    .optional()
    .describe(
      "End timestamp (inclusive) applied to top-level 'createdAt'. Accepts ISO-8601 string or epoch ms."
    ),
  search: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Full-text substring search across the log payload ('data') without needing to know indexed field paths first."
    ),
  caseSensitive: z
    .boolean()
    .optional()
    .describe(
      "Whether 'search' is case-sensitive. Defaults to false (case-insensitive)."
    ),
  query: z
    .object({
      projectId: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Exact project ID (backwards-compatible location; optional if top-level project selector is used)."
        ),
      id: stringMetaQuerySchema.optional(),
      createdBy: stringMetaQuerySchema.optional(),
      createdAt: mcpCreatedAt.optional(),
      logsQuery: mcpLogsQuery
        .optional()
        .describe(
          "Structured filters on workspace-specific log payload fields (discover field paths with 'list_log_fields' first). Operators: eq, neq, gt, gte, lt, lte, like, in, not_in, between, exists."
        ),
    })
    .optional()
    .describe("Structured fimidx logs query object."),
  page: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("1-based page number. Defaults to 1."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .optional()
    .describe("Maximum number of logs per page. Defaults to 100."),
  sort: objSortListSchema
    .optional()
    .describe(
      "Sort order array, e.g. [{ field: \"createdAt\", direction: \"desc\" }]. Defaults to latest-first by 'createdAt' desc."
    ),
};

const mcpListLogsInputSchema = z.object(mcpListLogsInputShape);

const mcpListLogFieldsInputShape = {
  projectId: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Exact project ID. Optional if 'orgName'+'projectName', 'project', or 'query.projectId' is provided."
    ),
  orgName: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Organization name to resolve the project with 'projectName' (alternative to 'projectId')."
    ),
  projectName: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Project name to resolve (optionally paired with 'orgName'; alternative to 'projectId')."
    ),
  project: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Project slug shorthand: \"orgName/projectName\" or an unambiguous \"projectName\"."
    ),
  query: z
    .object({
      projectId: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Exact project ID (backwards-compatible location; optional if top-level project selector is used)."
        ),
      path: stringMetaQuerySchema
        .optional()
        .describe(
          "Optional filter on field path, e.g. { like: \"error\" } or { eq: \"level\" }."
        ),
    })
    .optional(),
  page: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("1-based page number. Defaults to 1."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .optional()
    .describe("Maximum number of fields per page. Defaults to 100."),
};

const mcpListLogFieldsInputSchema = z.object(mcpListLogFieldsInputShape);

const mcpProjectSelectorShape = {
  projectId: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Exact project ID. Optional if 'orgName'+'projectName' or 'project' is provided."
    ),
  orgName: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Organization name to resolve the project with 'projectName' (alternative to 'projectId')."
    ),
  projectName: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Project name to resolve (optionally paired with 'orgName'; alternative to 'projectId')."
    ),
  project: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Project slug shorthand: \"orgName/projectName\" or an unambiguous \"projectName\"."
    ),
};

const mcpRealtimeRoomPatternDescription =
  "Room pattern: ':'-separated segments where '*' matches exactly one segment, e.g. \"doc:*\" or \"doc:*:cursors\".";

export function createFimidxMcpServer(actor: FimidxMcpActor) {
  const server = new McpServer({ name: "fimidx", version: "1.0.0" });

  server.registerTool(
    "whoami",
    {
      description:
        "Inspect the current fimidx MCP client token, its org/project scope, accessible projects, and granted permissions (such as log:read). Call this first when troubleshooting permission errors or orienting in a workspace.",
      annotations: kReadOnlyAnnotations,
      inputSchema: {},
    },
    async () => {
      auditTool(actor, "whoami");
      try {
        const [{ orgs }, { projects }, permissionsResult] = await Promise.all([
          listAccessibleOrgs(actor),
          listAccessibleProjects(actor),
          getPermissions({
            args: {
              query: {
                // Same scoping as requirePermissionForClientToken.
                projectId: actor.clientToken.projectId,
                groupId: { eq: actor.clientToken.groupId },
                entity: { eq: actor.clientToken.id },
              },
              limit: 200,
            },
          }),
        ]);

        const isOrgScoped =
          !actor.clientToken.projectId || actor.clientToken.projectId === kId0;

        const permissions = permissionsResult.permissions.map((perm) => ({
          action: perm.action,
          target: perm.target,
          granted: perm.granted ?? true,
        }));

        const hasLogRead = permissions.some(
          (p) =>
            p.granted &&
            (p.action === kFimidxPermissions.log.read ||
              p.action === kFimidxPermissions.wildcard)
        );

        return textResult({
          token: {
            id: actor.clientToken.id,
            name: actor.clientToken.name ?? null,
            description: actor.clientToken.description ?? null,
            scope: isOrgScoped ? "org" : "project",
            orgId: actor.clientToken.groupId,
            projectId: isOrgScoped ? null : actor.clientToken.projectId,
          },
          org: orgs[0] ?? null,
          accessibleProjects: projects.map((p) => ({
            id: p.id,
            name: p.name,
            orgId: p.orgId,
            orgName: p.orgName,
          })),
          permissions,
          hasLogRead,
        });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "list_orgs",
    {
      description:
        "List organizations accessible to the current MCP token, optionally filtered by name. Use this to discover organization IDs and names before calling 'list_projects'.",
      annotations: kReadOnlyAnnotations,
      inputSchema: {
        name: z
          .string()
          .min(1)
          .optional()
          .describe("Optional case-insensitive substring filter on org name."),
        page: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("1-based page number. Defaults to 1."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(1000)
          .optional()
          .describe("Maximum number of orgs per page. Defaults to 100."),
      },
    },
    async (args) => {
      auditTool(actor, "list_orgs");
      try {
        return textResult(await listAccessibleOrgs(actor, args));
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "list_projects",
    {
      description:
        "List projects accessible to the current MCP token. Supports filtering by orgId, orgName, and/or project name (matching across all accessible orgs when org filters are omitted). Each returned project includes its orgId and orgName.",
      annotations: kReadOnlyAnnotations,
      inputSchema: {
        orgId: z
          .string()
          .min(1)
          .optional()
          .describe("Optional exact organization ID to filter projects by."),
        orgName: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional organization name substring filter (case-insensitive)."
          ),
        name: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional project name substring filter (case-insensitive). Searches across all accessible orgs when orgId/orgName are omitted."
          ),
        page: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("1-based page number. Defaults to 1."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(1000)
          .optional()
          .describe("Maximum number of projects per page. Defaults to 100."),
      },
    },
    async (args) => {
      auditTool(actor, "list_projects");
      try {
        return textResult(await listAccessibleProjects(actor, args));
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "list_log_fields",
    {
      description:
        "List indexed log field paths and types for a project. Call this before building structured 'logsQuery' filters in 'list_logs', because each workspace defines its own log schema (e.g. 'level' vs 'severity', 'message' vs 'msg'). Accepts projectId, orgName + projectName, or project slug (\"orgName/projectName\"). Requires log:read permission.",
      annotations: kReadOnlyAnnotations,
      inputSchema: mcpListLogFieldsInputShape,
    },
    async (args) => {
      auditTool(actor, "list_log_fields");
      try {
        const parsed = mcpListLogFieldsInputSchema.parse(args);
        const projectId = await resolveProjectId(actor, parsed);
        await requireLogRead(actor, projectId);
        const input = getLogFieldsSchema.parse({
          query: {
            projectId,
            path: parsed.query?.path,
          },
          page: parsed.page,
          limit: parsed.limit,
        });
        return textResult(await getLogFields({ args: input }));
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "list_logs",
    {
      description: [
        "List and search logs for a project (latest-first by default). Requires log:read permission.",
        "",
        "Recommended workflow:",
        "1. Discover the target project with 'list_projects' (or 'whoami' if troubleshooting access).",
        "2. For structured filtering, call 'list_log_fields' first to inspect the workspace's actual field paths and types (not every workspace uses the same field names).",
        "3. Call 'list_logs' using projectId, orgName + projectName, or project slug (\"orgName/projectName\").",
        "",
        "Quick investigation shortcuts:",
        "- Time range: pass top-level 'since' (e.g. \"15m\", \"1h\", \"24h\", \"7d\") or 'from'/'to' (ISO-8601 or epoch ms) to filter on top-level 'createdAt'.",
        "- Full-text search: pass top-level 'search' (and optional 'caseSensitive') to match across log payloads without knowing field paths first.",
        "- Default sort: results are sorted newest-first ([{ field: \"createdAt\", direction: \"desc\" }]) unless 'sort' is provided.",
        "",
        "Structured query schema (query.logsQuery):",
        "- Array of filter items: { op, field, value }",
        "- Supported ops: eq, neq, gt, gte, lt, lte, like (optional caseSensitive), in, not_in, between ([min, max]), exists (boolean).",
      ].join("\n"),
      annotations: kReadOnlyAnnotations,
      inputSchema: mcpListLogsInputShape,
    },
    async (args) => {
      auditTool(actor, "list_logs");
      try {
        const parsed = mcpListLogsInputSchema.parse(args);
        const projectId = await resolveProjectId(actor, parsed);
        await requireLogRead(actor, projectId);

        const createdAt = buildCreatedAtQuery({
          since: parsed.since,
          from: parsed.from,
          to: parsed.to,
          existing: parsed.query?.createdAt,
        });

        const sort = parsed.sort ?? [
          { field: "createdAt", direction: "desc" as const },
        ];

        const input = getLogsSchema.parse({
          query: {
            projectId,
            id: parsed.query?.id,
            createdBy: parsed.query?.createdBy,
            createdAt,
            logsQuery: parsed.query?.logsQuery,
          },
          page: parsed.page,
          limit: parsed.limit,
          sort,
        });

        const result = await getLogs({ args: input });
        if (parsed.search) {
          const caseSensitive = parsed.caseSensitive ?? false;
          return textResult({
            ...result,
            logs: result.logs.filter((log) =>
              matchesLogSearch(log, parsed.search!, caseSensitive)
            ),
          });
        }

        return textResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "realtime_list_rooms",
    {
      description:
        "List realtime rooms in a project that currently have connected clients, with a connection count per room. Rooms are only listed while someone is connected; this is not a list of every room ever used. Page with 'cursor' until it comes back null. Accepts projectId, orgName + projectName, or project slug. Requires realtime:read permission.",
      annotations: kReadOnlyAnnotations,
      inputSchema: {
        ...mcpProjectSelectorShape,
        pattern: z
          .string()
          .min(1)
          .optional()
          .describe(`Only list matching rooms. ${mcpRealtimeRoomPatternDescription}`),
        cursor: z
          .string()
          .optional()
          .describe("Cursor from the previous page's response."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe("Maximum rooms per page. Defaults to 100."),
      },
    },
    async (args) => {
      auditTool(actor, "realtime_list_rooms");
      try {
        const projectId = await resolveProjectId(actor, args);
        return textResult(
          await listRealtimeRooms({
            caller: actor,
            input: {
              projectId,
              pattern: args.pattern,
              cursor: args.cursor,
              limit: args.limit,
            },
          })
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "realtime_get_presence",
    {
      description:
        "List who is currently in a realtime room: one member per user, with that user's connection IDs, display info and presence state. The room needs a matching realtime rule with presence enabled (and not broadcastOnly). Accepts projectId, orgName + projectName, or project slug. Requires realtime:read permission.",
      annotations: kReadOnlyAnnotations,
      inputSchema: {
        ...mcpProjectSelectorShape,
        room: z.string().min(1).describe("Exact room name, e.g. \"doc:123\"."),
      },
    },
    async (args) => {
      auditTool(actor, "realtime_get_presence");
      try {
        const projectId = await resolveProjectId(actor, args);
        return textResult(
          await getRealtimePresence({
            caller: actor,
            input: { projectId, room: args.room },
          })
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "realtime_get_history",
    {
      description: [
        "Read retained events of a realtime room, oldest first. The room needs a matching realtime rule with history enabled. Requires realtime:read permission.",
        "",
        "Page back with 'before' set to the first returned item's 'seq' while 'hasMore' is true. 'gap' true means events are missing (deleted, trimmed or lost), so don't treat the range as contiguous.",
      ].join("\n"),
      annotations: kReadOnlyAnnotations,
      inputSchema: {
        ...mcpProjectSelectorShape,
        room: z.string().min(1).describe("Exact room name, e.g. \"doc:123\"."),
        before: z
          .string()
          .regex(/^(0|[1-9]\d{0,19})$/)
          .optional()
          .describe("Only events older than this sequence number. Defaults to the latest."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe("Maximum events. Defaults to 50; the rule may cap it lower."),
      },
    },
    async (args) => {
      auditTool(actor, "realtime_get_history");
      try {
        const projectId = await resolveProjectId(actor, args);
        return textResult(
          await getRealtimeHistory({
            caller: actor,
            input: {
              projectId,
              room: args.room,
              before: args.before,
              limit: args.limit,
            },
          })
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "realtime_publish",
    {
      description: [
        "Publish events to realtime rooms in a project, as the server. Connected clients in each room receive the event immediately. Requires realtime:publish permission. Every call is recorded in the project's realtime audit log.",
        "",
        "Each message sets exactly one target: 'room' (e.g. \"doc:123\") or 'toUsers' (user IDs; each user's \"user:<id>\" room). A room only accepts publishes when one of the project's realtime rules matches it, and the rule's payload size cap applies.",
        "Returns one result per target room, in order: 'published' (with epoch and seq), 'duplicate' (a retry of an earlier 'id'), 'ephemeral', or 'error' with a code. One room failing doesn't stop the others.",
        "Set 'id' to make retries safe. Set 'ephemeral' for throwaway signals that skip sequencing and history.",
      ].join("\n"),
      annotations: kRealtimePublishAnnotations,
      inputSchema: {
        ...mcpProjectSelectorShape,
        messages: z
          .array(realtimeServerMessageSchema)
          .min(1)
          .max(100)
          .describe(
            "Messages to publish: { room | toUsers, event, data?, id?, ephemeral?, excludeConnectionId? }."
          ),
      },
    },
    async (args) => {
      auditTool(actor, "realtime_publish");
      try {
        const projectId = await resolveProjectId(actor, args);
        const { messages } = publishRealtimeEndpointSchema.parse({
          projectId,
          messages: args.messages,
        });
        return textResult({
          results: await publishRealtime({
            caller: actor,
            via: "mcp",
            projectId,
            messages,
          }),
        });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "realtime_kick",
    {
      description: [
        "Disconnect live realtime clients in a project. Every filter given must match. With 'room' or 'roomPattern' the matching clients only leave those rooms; otherwise their sockets close with 'code' and 'reason'. Requires realtime:kick permission. Every call is recorded in the project's realtime audit log.",
        "",
        "Kicking doesn't stop clients from reconnecting with a token they still hold. To block that, revoke access with the realtime revoke API (by token 'jti' or user 'sub').",
        "Use 'realtime_list_rooms' first to see which rooms have connections.",
      ].join("\n"),
      annotations: kRealtimeKickAnnotations,
      inputSchema: {
        ...mcpProjectSelectorShape,
        room: z.string().min(1).optional().describe("Exact room name."),
        roomPattern: z
          .string()
          .min(1)
          .optional()
          .describe(mcpRealtimeRoomPatternDescription),
        sub: z
          .string()
          .min(1)
          .optional()
          .describe("User ID ('sub' claim) whose connections to kick."),
        connectionId: z
          .string()
          .min(1)
          .optional()
          .describe("A single connection ID."),
        jti: z
          .string()
          .min(1)
          .optional()
          .describe("Token ID ('jti' claim) whose connections to kick."),
        code: z
          .number()
          .int()
          .optional()
          .describe("Close code, 4000-4999. Defaults to 4000."),
        reason: z
          .string()
          .max(120)
          .optional()
          .describe("Short close reason shown to clients. Defaults to \"kicked\"."),
      },
    },
    async (args) => {
      auditTool(actor, "realtime_kick");
      try {
        const projectId = await resolveProjectId(actor, args);
        await kickRealtime({
          caller: actor,
          via: "mcp",
          input: {
            projectId,
            room: args.room,
            roomPattern: args.roomPattern,
            sub: args.sub,
            connectionId: args.connectionId,
            jti: args.jti,
            code: args.code,
            reason: args.reason,
          },
        });
        return textResult({ ok: true });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "realtime_delete_subject_events",
    {
      description: [
        "Permanently erase every retained realtime event a user published in a project, e.g. to honour a deletion request. Requires realtime:configure permission. Every call is recorded in the project's realtime audit log.",
        "",
        "Only retained history is erased; rooms, other users' events and future events are unaffected. Connected clients keep what they already received.",
      ].join("\n"),
      annotations: kRealtimeDeleteAnnotations,
      inputSchema: {
        ...mcpProjectSelectorShape,
        sub: z.string().min(1).describe("User ID ('sub' claim) whose events to erase."),
      },
    },
    async (args) => {
      auditTool(actor, "realtime_delete_subject_events");
      try {
        const projectId = await resolveProjectId(actor, args);
        return textResult(
          await deleteRealtimeSubjectEvents({
            caller: actor,
            via: "mcp",
            input: { projectId, sub: args.sub },
          })
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "report_issue",
    {
      description:
        "Report a fimidx product or MCP tool issue for follow-up. Use this when a fimidx API/MCP capability is broken or missing. Requires CHOREBUDDY_API_TOKEN and CHOREBUDDY_LIST_ID server configuration.",
      annotations: kReportIssueAnnotations,
      inputSchema: {
        title: z
          .string()
          .trim()
          .min(3)
          .max(160)
          .describe("Short summary of the issue."),
        details: z
          .string()
          .trim()
          .min(10)
          .max(10_000)
          .describe("Detailed reproduction steps, expected vs actual behavior."),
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
