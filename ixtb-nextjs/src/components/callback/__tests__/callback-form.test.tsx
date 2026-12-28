// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ICallback } from "fimidx-core/definitions/callback";
import { CallbackForm } from "../callback-form";

const api = vi.hoisted(() => ({
  addCallback: vi.fn(),
  updateCallback: vi.fn(),
  push: vi.fn(),
  mutate: vi.fn(),
  copy: vi.fn(),
  complete: vi.fn(),
}));
vi.mock("fimidx-core/common/index", () => ({ getClientConfig: () => ({}) }));
vi.mock("@/src/lib/clientApi/callback", () => api);
vi.mock("@/src/lib/clientHooks/useRouter", () => ({ useRouter: () => api }));
vi.mock("swr", () => ({ mutate: api.mutate }));
vi.mock("../../ui/date-picker", () => ({
  DateTimePicker: ({ onChange }: { onChange: (value: string) => void }) => (
    <button type="button" onClick={() => onChange("2030-01-01T12:00")}>
      Set date
    </button>
  ),
}));

const callback = {
  id: "cb",
  name: "Notify",
  url: "https://example.com/hook",
  timeout: new Date("2030-01-01T12:00Z"),
} as ICallback;
let root: Root;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: api.copy },
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function click(label: string) {
  const button = Array.from(document.querySelectorAll("button")).find(
    (b) => b.textContent === label
  );
  await act(async () => button!.click());
}

async function submit(mode: "create" | "rotate" | "edit") {
  const saved =
    mode === "edit" ? callback : { ...callback, signingSecret: "test-secret" };
  api.addCallback.mockResolvedValue({ callback: saved });
  api.updateCallback.mockResolvedValue({ callback: saved, success: true });
  await act(async () =>
    root.render(
      <CallbackForm
        orgId="org"
        projectId="project"
        callback={mode === "create" ? undefined : callback}
        onSubmitComplete={api.complete}
      />
    )
  );
  if (mode === "create") {
    await click("Set date");
    for (const key of ["name", "url"] as const) {
      const input = document.querySelector(`input[name="${key}"]`)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )!.set!.call(input, callback[key]);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
  } else if (mode === "rotate") {
    await act(async () =>
      document
        .querySelector<HTMLInputElement>('input[type="checkbox"]')!
        .click()
    );
  }
  await act(async () => document.querySelector("form")!.requestSubmit());
}

it("waits for acknowledgement before navigating after creation", async () => {
  await submit("create");
  expect(api.addCallback).toHaveBeenCalledOnce();
  expect(api.push).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("test-secret");
  await click("Reveal");
  expect(document.body.textContent).toContain("test-secret");
  await click("Hide");
  expect(document.body.textContent).not.toContain("test-secret");
  await click("Copy secret");
  expect(api.copy).toHaveBeenCalledWith("test-secret");
  await click("I’ve saved the secret");
  expect(api.push).toHaveBeenCalledOnce();
  expect(api.complete).toHaveBeenCalledWith(callback);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("allows manual copying after rotation if clipboard access fails", async () => {
  api.copy.mockRejectedValue(new Error("denied"));
  await submit("rotate");
  expect(api.updateCallback.mock.calls[0][1].update.rotateSigningSecret).toBe(
    true
  );
  expect(api.complete).not.toHaveBeenCalled();
  expect(api.mutate).not.toHaveBeenCalled();
  await click("Copy secret");
  expect(document.body.textContent).toContain("test-secret");
  await click("I’ve saved the secret");
  expect(api.complete).toHaveBeenCalledWith(callback);
  expect(document.body.textContent).not.toContain("test-secret");
});

it("completes ordinary edits immediately", async () => {
  await submit("edit");
  expect(api.complete).toHaveBeenCalledWith(callback);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
