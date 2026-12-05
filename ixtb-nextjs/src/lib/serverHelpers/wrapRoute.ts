import { AssertionError } from "assert";
import { randomUUID } from "node:crypto";
import { OwnError, OwnServerError } from "fimidx-core/common/error";
import { NextRequest } from "next/server";
import { AnyFn, AnyObject } from "softkave-js-utils";
import { ZodError } from "zod";
import { ixtbConsoleLogger } from "../common/ixtb-loggers";

export interface IRouteContext {
  params: Promise<AnyObject>;
}

const kRequestIdHeader = "x-request-id";
const kSafeRequestIdPattern = /^[a-zA-Z0-9._:-]{1,128}$/;

function requestIdFor(req: NextRequest): string {
  const incoming = req.headers.get(kRequestIdHeader)?.trim();
  return incoming && kSafeRequestIdPattern.test(incoming)
    ? incoming
    : randomUUID();
}

function withRequestId(response: Response, requestId: string): Response {
  const headers = new Headers(response.headers);
  headers.set(kRequestIdHeader, requestId);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function statusForError(error: unknown): number {
  if (OwnServerError.isOwnServerError(error)) return error.statusCode;
  if (OwnError.isOwnError(error)) return 500;
  if (error instanceof ZodError || error instanceof AssertionError) return 400;
  return 500;
}

export const wrapRoute =
  <TRequest extends NextRequest>(
    routeFn: AnyFn<[TRequest, IRouteContext], Promise<AnyObject | void>>
  ) =>
  async (req: TRequest, ctx: IRouteContext) => {
    const startedAt = Date.now();
    const requestId = requestIdFor(req);
    try {
      let result = await routeFn(req, ctx);
      result = result || {};
      return withRequestId(Response.json(result, { status: 200 }), requestId);
    } catch (error) {
      const status = statusForError(error);
      ixtbConsoleLogger.error({
        message: "Error in wrapRoute",
        errorMessage: error instanceof Error ? error.message : "Unknown error",
        error,
        requestId,
        method: req.method,
        path: new URL(req.url).pathname,
        status,
        durationMs: Date.now() - startedAt,
      });

      if (OwnServerError.isOwnServerError(error)) {
        return withRequestId(
          Response.json(
            { message: error.message, name: "OwnServerError" },
            { status: error.statusCode }
          ),
          requestId
        );
      } else if (OwnError.isOwnError(error)) {
        return withRequestId(
          Response.json(
            { message: error.message, name: "OwnError" },
            { status: 500 }
          ),
          requestId
        );
      } else if (error instanceof ZodError) {
        const formattedErrors = error.format();
        return withRequestId(
          Response.json(
            { message: formattedErrors, name: "ZodError" },
            { status: 400 }
          ),
          requestId
        );
      } else if (error instanceof AssertionError) {
        return withRequestId(
          Response.json(
            { message: error.message, name: "AssertionError" },
            { status: 400 }
          ),
          requestId
        );
      }

      return withRequestId(
        Response.json(
          { message: "Internal Server Error", name: "UnknownError" },
          { status: 500 }
        ),
        requestId
      );
    }
  };
