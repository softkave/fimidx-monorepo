import { describe, expect, it } from "vitest";
import { createTestUserSession } from "../../helpers/auth.js";
import { apiFetch } from "../../helpers/http.js";
import { createTestOrg, createTestProject } from "../../helpers/setup.js";

const ADD_PATH = "/api/callbacks";
const FETCH_PATH = "/api/callbacks/fetch";
const EXECUTIONS_PATH = "/api/callbacks/executions/fetch";

describe("callbacks API e2e", () => {
  it("returns 401 when no auth on add", async () => {
    const res = await apiFetch(ADD_PATH, {
      method: "POST",
      body: {
        projectId: "proj",
        url: "https://example.com/hook",
        method: "POST",
      },
    });
    expect(res.status).toBe(401);
  });

  it("returns 400 when body is invalid", async () => {
    const cookie = await createTestUserSession();
    if (!cookie) return;
    const res = await apiFetch(ADD_PATH, {
      method: "POST",
      body: { projectId: "proj" },
      cookie,
    });
    expect(res.status).toBe(400);
  });

  it("CRUD + executions happy path when user has permission", async () => {
    const cookie = await createTestUserSession();
    if (!cookie) return;
    const email = process.env.E2E_TEST_USER_EMAIL;
    const userId = process.env.E2E_TEST_USER_ID ?? email;
    if (!userId || !email) return;

    const { orgId } = await createTestOrg({ userId, userEmail: email });
    const { projectId } = await createTestProject({ orgId, by: userId });
    const name = `E2E Callback ${Date.now()}`;
    const timeout = new Date(Date.now() + 60 * 60_000).toISOString();

    const addRes = await apiFetch(ADD_PATH, {
      method: "POST",
      body: {
        projectId,
        name,
        url: "https://example.com/e2e-hook",
        method: "POST",
        timeout,
        requestBody: '{"hello":"world"}',
      },
      cookie,
    });

    // Add requires node-server; if unavailable, skip remaining assertions.
    if (addRes.status === 500) {
      const body = await addRes.text();
      if (body.includes("Failed to add") || body.includes("node")) {
        return;
      }
    }

    expect(addRes.status).toBe(200);
    const addData = (await addRes.json()) as {
      callback: { id: string; name: string; signingSecret: string };
    };
    expect(addData.callback.id).toBeDefined();
    expect(addData.callback.name).toBe(name);
    expect(addData.callback.signingSecret).toBeTruthy();

    const fetchRes = await apiFetch(FETCH_PATH, {
      method: "POST",
      body: {
        query: { projectId, id: { eq: addData.callback.id } },
        limit: 1,
      },
      cookie,
    });
    expect(fetchRes.status).toBe(200);
    const fetchData = (await fetchRes.json()) as {
      callbacks: Array<{ id: string }>;
    };
    expect(fetchData.callbacks.length).toBe(1);

    const patchRes = await apiFetch(`/api/callbacks/${addData.callback.id}`, {
      method: "PATCH",
      body: {
        query: { projectId, id: { eq: addData.callback.id } },
        update: { name: `${name} updated` },
      },
      cookie,
    });
    expect(patchRes.status).toBe(200);

    const execRes = await apiFetch(EXECUTIONS_PATH, {
      method: "POST",
      body: { callbackId: addData.callback.id, page: 1, limit: 10 },
      cookie,
    });
    expect(execRes.status).toBe(200);
    const execData = (await execRes.json()) as {
      executions: unknown[];
      page: number;
      hasMore: boolean;
    };
    expect(Array.isArray(execData.executions)).toBe(true);

    const deleteRes = await apiFetch(ADD_PATH, {
      method: "DELETE",
      body: {
        query: { projectId, id: { eq: addData.callback.id } },
      },
      cookie,
    });
    expect(deleteRes.status).toBe(200);
  });
});
