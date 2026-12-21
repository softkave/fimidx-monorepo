import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { kickRealtime } from "./realtimeOperations";

export const kickRealtimeEndpoint: NextMaybeAuthenticatedEndpointFn<
  void
> = async ({ req, session }) => {
  await kickRealtime({ caller: session, via: "api", input: await req.json() });
};
