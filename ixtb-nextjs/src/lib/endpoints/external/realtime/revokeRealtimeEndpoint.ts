import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { revokeRealtime } from "./realtimeOperations";

export const revokeRealtimeEndpoint: NextMaybeAuthenticatedEndpointFn<
  void
> = async ({ req, session }) => {
  await revokeRealtime({
    caller: session,
    via: "api",
    input: await req.json(),
  });
};
