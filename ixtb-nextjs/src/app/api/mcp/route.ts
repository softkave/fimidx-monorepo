import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { getClientTokenById } from "fimidx-core/serverHelpers/index";
import {
  getJWTSecret,
  type IEncodeClientTokenJWTContent,
} from "fimidx-core/serverHelpers/clientToken/encodeClientTokenJWT";
import jwt from "jsonwebtoken";
import { createFimidxMcpServer } from "@/src/lib/serverHelpers/mcp/tools";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function unauthorized(): Response {
  return Response.json(
    {
      jsonrpc: "2.0",
      error: { code: -32001, message: "Unauthorized" },
      id: null,
    },
    {
      status: 401,
      headers: {
        "WWW-Authenticate": 'Bearer realm="fimidx"',
      },
    }
  );
}

async function handleMcpRequest(request: Request): Promise<Response> {
  const authorization = request.headers.get("authorization");
  const rawToken = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!rawToken) return unauthorized();

  let jwtContent: IEncodeClientTokenJWTContent;
  try {
    jwtContent = jwt.verify(rawToken, getJWTSecret()) as IEncodeClientTokenJWTContent;
  } catch {
    return unauthorized();
  }

  let clientToken;
  try {
    clientToken = await getClientTokenById({
      id: jwtContent.id,
      projectId: jwtContent.projectId,
      groupId: jwtContent.groupId,
    });
  } catch {
    return unauthorized();
  }

  if (
    clientToken.projectId !== jwtContent.projectId ||
    clientToken.groupId !== jwtContent.groupId
  ) {
    return unauthorized();
  }

  const server = createFimidxMcpServer({
    clientToken,
    userId: clientToken.createdBy,
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}

export const POST = handleMcpRequest;
export const GET = handleMcpRequest;
export const DELETE = handleMcpRequest;
