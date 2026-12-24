import { addRealtimeRuleEndpoint } from "@/src/lib/endpoints/external/realtime/addRealtimeRuleEndpoint";
import { deleteRealtimeRuleEndpoint } from "@/src/lib/endpoints/external/realtime/deleteRealtimeRuleEndpoint";
import { wrapUserOrClientTokenAuthenticated } from "@/src/lib/serverHelpers/wrapAuthenticated.ts";
import { IRouteContext } from "@/src/lib/serverHelpers/wrapRoute.ts";
import { NextRequest } from "next/server";
import { AnyFn } from "softkave-js-utils";

const postEndpointFn = wrapUserOrClientTokenAuthenticated(
  async (req, ctx, session) => {
    return addRealtimeRuleEndpoint({ req, ctx, session });
  },
);

export const POST = postEndpointFn as unknown as AnyFn<
  [NextRequest, IRouteContext],
  Promise<void | Response>
>;

const deleteEndpointFn = wrapUserOrClientTokenAuthenticated(
  async (req, ctx, session) => {
    return deleteRealtimeRuleEndpoint({ req, ctx, session });
  },
);

export const DELETE = deleteEndpointFn as unknown as AnyFn<
  [NextRequest, IRouteContext],
  Promise<void | Response>
>;
