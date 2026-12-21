import { generateKeyPairSync } from "node:crypto";
import type { IClientToken } from "fimidx-core/definitions/clientToken";
import { kByTypes } from "fimidx-core/definitions/other";
import { kId0 } from "fimidx-core/definitions/system";
import {
  addClientToken,
  addGroup,
  addProject,
} from "fimidx-core/serverHelpers/index";
import { v7 as uuidv7 } from "uuid";

export const testBy = `user_${uuidv7()}`;

export function publicKey() {
  const { publicKey } = generateKeyPairSync("ed25519");
  return publicKey.export({ format: "jwk" }).x as string;
}

function asSession(clientToken: IClientToken) {
  return {
    clientToken,
    getBy: () => ({ by: clientToken.id, byType: kByTypes.clientToken }),
  } as never;
}

/** Calls an endpoint as `clientToken` with a JSON `body`. */
export function call<T>(
  endpoint: (params: never) => Promise<T>,
  clientToken: IClientToken,
  body: unknown,
) {
  return endpoint({
    req: { json: async () => body },
    ctx: { params: Promise.resolve({}) },
    session: asSession(clientToken),
  } as never);
}

/** "ok", an HTTP status, or "invalid" for schema errors. */
export function outcome(promise: Promise<unknown>) {
  return promise.then(
    () => "ok",
    (error: { statusCode?: number; name?: string }) =>
      error.statusCode ?? (error.name === "ZodError" ? "invalid" : error),
  );
}

/** An org with projects A and B, and a way to mint project tokens. */
export async function seedRealtimeTestOrg() {
  const { group } = await addGroup({
    args: { projectId: kId0, name: `org ${uuidv7()}`, description: "" },
    by: testBy,
    byType: kByTypes.user,
    groupId: kId0,
  });
  const orgId = group.id;
  const [projectA, projectB] = (
    await Promise.all(
      ["a", "b"].map((name) =>
        addProject({
          args: { orgId, name: `${name} ${uuidv7()}`, description: "" },
          by: testBy,
          byType: kByTypes.user,
        }),
      ),
    )
  ).map(({ project }) => project.id);

  /** A token holding `actions` on `target` (project A by default). */
  const token = async (actions: string[], target = projectA) =>
    (
      await addClientToken({
        args: {
          projectId: target === orgId ? kId0 : target,
          groupId: orgId,
          name: `token ${uuidv7()}`,
          description: "",
          permissions: actions.map((action) => ({ action, target })),
        },
        by: testBy,
        byType: kByTypes.user,
      })
    ).clientToken as IClientToken;

  return { orgId, projectA, projectB, token };
}
