import type { IClientToken } from "fimidx-core/definitions/clientToken";
import { kMemberStatus } from "fimidx-core/definitions/member";
import { kByTypes } from "fimidx-core/definitions/other";
import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import { kId0 } from "fimidx-core/definitions/system";
import {
  addClientToken,
  addGroup,
  addMember,
  addProject,
} from "fimidx-core/serverHelpers/index";
import { beforeAll, describe, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import { checkPermissionForClientTokenOrUser } from "../checkPermissionForClientTokenOrUser";

const realtime = kFimidxPermissions.realtime;
const allRealtimeActions = [
  realtime.publish,
  realtime.read,
  realtime.kick,
  realtime.configure,
];

const by = `user_${uuidv7()}`;

async function makeOrg() {
  const { group } = await addGroup({
    args: { projectId: kId0, name: `org ${uuidv7()}`, description: "" },
    by,
    byType: kByTypes.user,
    groupId: kId0,
  });
  return group.id;
}

async function makeProject(orgId: string) {
  const { project } = await addProject({
    args: { orgId, name: `project ${uuidv7()}`, description: "" },
    by,
    byType: kByTypes.user,
  });
  return project.id;
}

async function makeToken(params: {
  projectId: string;
  groupId: string;
  permissions: { action: string; target: string }[];
}) {
  const { clientToken } = await addClientToken({
    args: {
      projectId: params.projectId,
      groupId: params.groupId,
      name: `token ${uuidv7()}`,
      description: "",
      permissions: params.permissions,
    },
    by,
    byType: kByTypes.user,
  });
  return clientToken as IClientToken;
}

async function makeMember(params: {
  orgId: string;
  permissions: { action: string; target: string }[];
}) {
  const userId = `user_${uuidv7()}`;
  await addMember({
    args: {
      projectId: kId0,
      groupId: params.orgId,
      meta: {
        userId,
        status: kMemberStatus.accepted,
        statusUpdatedAt: new Date().toISOString(),
        email: `${userId}@example.com`,
        name: "member",
      },
      permissions: params.permissions,
    },
    by,
    byType: kByTypes.user,
  });
  return userId;
}

/** Resolves to "ok" or the error's status code. */
function outcome(promise: Promise<void>) {
  return promise.then(
    () => "ok" as const,
    (error: { statusCode?: number }) => error.statusCode ?? "error",
  );
}

describe("realtime permissions", () => {
  let orgA: string;
  let orgB: string;
  let projectA1: string;
  let projectA2: string;
  let projectB1: string;

  beforeAll(async () => {
    [orgA, orgB] = await Promise.all([makeOrg(), makeOrg()]);
    [projectA1, projectA2, projectB1] = await Promise.all([
      makeProject(orgA),
      makeProject(orgA),
      makeProject(orgB),
    ]);
  });

  function checkToken(
    clientToken: IClientToken,
    projectId: string,
    action: string,
  ) {
    return outcome(
      checkPermissionForClientTokenOrUser({ clientToken, projectId, action }),
    );
  }

  it("registers the four realtime permissions as selectable", async () => {
    const { kFimidxPermissionsList } =
      await import("fimidx-core/definitions/permission");
    expect(allRealtimeActions).toEqual([
      "realtime:publish",
      "realtime:read",
      "realtime:kick",
      "realtime:configure",
    ]);
    for (const action of allRealtimeActions) {
      expect(kFimidxPermissionsList).toContain(action);
    }
  });

  it("limits a project token to its granted action on its own project", async () => {
    const token = await makeToken({
      projectId: projectA1,
      groupId: orgA,
      permissions: [{ action: realtime.publish, target: projectA1 }],
    });

    expect(await checkToken(token, projectA1, realtime.publish)).toBe("ok");
    for (const action of [realtime.read, realtime.kick, realtime.configure]) {
      expect(await checkToken(token, projectA1, action)).toBe(403);
    }
    expect(await checkToken(token, projectA2, realtime.publish)).toBe(403);
    expect(await checkToken(token, projectB1, realtime.publish)).toBe(403);
  });

  it("does not treat one realtime permission as another", async () => {
    for (const granted of allRealtimeActions) {
      const token = await makeToken({
        projectId: projectA1,
        groupId: orgA,
        permissions: [{ action: granted, target: projectA1 }],
      });
      for (const action of allRealtimeActions) {
        expect(await checkToken(token, projectA1, action)).toBe(
          action === granted ? "ok" : 403,
        );
      }
    }
  });

  it("applies an org-wide grant to every project in that org only", async () => {
    const token = await makeToken({
      projectId: kId0,
      groupId: orgA,
      permissions: [{ action: realtime.read, target: orgA }],
    });

    expect(await checkToken(token, projectA1, realtime.read)).toBe("ok");
    expect(await checkToken(token, projectA2, realtime.read)).toBe("ok");
    expect(await checkToken(token, projectA1, realtime.kick)).toBe(403);
    expect(await checkToken(token, projectB1, realtime.read)).toBe(403);
  });

  it("lets a project wildcard cover realtime on that project and nowhere else", async () => {
    const token = await makeToken({
      projectId: projectA1,
      groupId: orgA,
      permissions: [{ action: kFimidxPermissions.wildcard, target: projectA1 }],
    });

    for (const action of allRealtimeActions) {
      expect(await checkToken(token, projectA1, action)).toBe("ok");
      expect(await checkToken(token, projectA2, action)).toBe(403);
      expect(await checkToken(token, projectB1, action)).toBe(403);
    }
  });

  it("checks members the same way", async () => {
    const userId = await makeMember({
      orgId: orgA,
      permissions: [{ action: realtime.configure, target: projectA1 }],
    });
    const check = (projectId: string, action: string) =>
      outcome(
        checkPermissionForClientTokenOrUser({ userId, projectId, action }),
      );

    expect(await check(projectA1, realtime.configure)).toBe("ok");
    expect(await check(projectA1, realtime.kick)).toBe(403);
    expect(await check(projectA2, realtime.configure)).toBe(403);
    // Not a member of org B at all.
    expect(await check(projectB1, realtime.configure)).toBe(404);
  });
});
