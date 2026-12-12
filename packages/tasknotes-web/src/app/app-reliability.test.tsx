import { Priority, RecurrenceBasis } from "@shepherdjerred/facet-protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { EMPTY_SNAPSHOT } from "#sync/workspace-state.ts";
import type { TaskDraft } from "#workspace/task-draft.ts";
import { createDraftPersister } from "./draft-persister.ts";
import { PUBLIC_SHELL_ASSETS, workerSource } from "./offline-shell-worker.ts";
import {
  createOfflineShellController,
  type ServiceWorkerContainerLike,
} from "./offline-shell.ts";
import { WorkspaceConnection } from "./workspace-connection.tsx";
import { stableTaskKey } from "./workspace-location.ts";
import {
  executeWorkspaceCommand,
  formatMutationError,
} from "./workspace-mutations.ts";

function sampleDraft(title: string): TaskDraft {
  return {
    title,
    description: "",
    priority: Priority.P4,
    dueDate: "",
    dueTime: "",
    deadline: "",
    recurrenceRule: "",
    recurrenceBasis: RecurrenceBasis.Scheduled,
    projectId: "inbox",
    sectionId: "",
    labelIds: [],
  };
}

function noop(): void {
  // intentionally empty
}

afterEach(() => {
  vi.useRealTimers();
});

describe("enqueue error surfacing", () => {
  test("surfaces QuotaExceededError and workspace-switch errors instead of swallowing them", async () => {
    const errors: string[] = [];
    const quotaError = new Error("Storage quota exceeded");
    quotaError.name = "QuotaExceededError";

    const acceptedQuota = await executeWorkspaceCommand({
      engine: {
        enqueue: () => Promise.reject(quotaError),
        enqueueBatch: () => Promise.reject(quotaError),
      },
      command: { type: "TaskAdd", args: { title: "Big", project_id: "inbox" } },
      onError: (message) => {
        errors.push(message);
      },
    });
    expect(acceptedQuota).toBe(false);
    expect(errors[0]).toContain("Browser storage is full");

    const switchError = new Error("The active workspace changed.");
    const acceptedSwitch = await executeWorkspaceCommand({
      engine: {
        enqueue: () => Promise.reject(switchError),
        enqueueBatch: () => Promise.reject(switchError),
      },
      command: { type: "TaskDelete", args: { id: "t-1" } },
      onError: (message) => {
        errors.push(message);
      },
    });
    expect(acceptedSwitch).toBe(false);
    expect(errors[1]).toBe("The active workspace changed.");
    expect(formatMutationError(quotaError)).toContain("storage is full");
  });
});

describe("debounced draft persistence", () => {
  test("coalesces rapid edits within 350ms, flushes immediately on flush, and cancels on clear", async () => {
    vi.useFakeTimers();
    const saved: { id: string; title: string }[] = [];
    const cleared: string[] = [];
    const persister = createDraftPersister({
      delayMs: 350,
      save: (id, value) => {
        saved.push({ id, title: value.title });
        return Promise.resolve();
      },
      clear: (id) => {
        cleared.push(id);
        return Promise.resolve();
      },
    });

    persister.schedule("task-1", sampleDraft("H"));
    persister.schedule("task-1", sampleDraft("He"));
    persister.schedule("task-1", sampleDraft("Hello"));
    await vi.advanceTimersByTimeAsync(349);
    expect(saved).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(saved).toEqual([{ id: "task-1", title: "Hello" }]);

    persister.schedule("task-1", sampleDraft("Hello world"));
    await persister.flush();
    expect(saved).toEqual([
      { id: "task-1", title: "Hello" },
      { id: "task-1", title: "Hello world" },
    ]);

    persister.schedule("task-1", sampleDraft("Unsaved"));
    persister.schedule("task-1", null);
    await vi.advanceTimersByTimeAsync(500);
    expect(saved).toHaveLength(2);
    expect(cleared).toEqual(["task-1"]);
  });
});

describe("stable editor key across tempId promotion", () => {
  test("keeps the same React key before and after tmp- -> server ID promotion", () => {
    expect(stableTaskKey("tmp-123", {})).toBe("tmp-123");
    expect(stableTaskKey("srv-456", { "tmp-123": "srv-456" })).toBe("tmp-123");
    expect(stableTaskKey("srv-999", { "tmp-123": "srv-456" })).toBe("srv-999");
  });
});

describe("rejected-change UI rendering", () => {
  test("displays action label, target title, clean error, and cascade hint", () => {
    const html = renderToStaticMarkup(
      <WorkspaceConnection
        snapshot={{
          ...EMPTY_SNAPSHOT,
          phase: "ready",
          profile: {
            kind: "connected",
            key: "fixture",
            principal: {
              kind: "api_token",
              user_id: "u-1",
              actor_kind: "user",
              actor_name: "Test",
              scopes: ["read", "write"],
            },
          },
          canWrite: true,
          rejected: [
            {
              uuid: "u-1",
              command: {
                type: "TaskAdd",
                args: { title: "Ship Wave 2", project_id: "p-1" },
              },
              error: "error: missing project",
              actionLabel: "Add task",
              targetTitle: "Ship Wave 2",
              cleanError: "Missing project",
              cascadeHint:
                "1 later change depends on this item. Retrying will replay them in order; discarding will remove them too.",
              dependentCount: 1,
            },
          ],
        }}
      />,
    );
    expect(html).toContain("Add task");
    expect(html).toContain("Ship Wave 2");
    expect(html).toContain("Missing project");
    expect(html).not.toContain("error: missing project");
    expect(html).toContain("1 later change depends on this item");
  });
});

type FakeWorker = {
  state: ServiceWorkerState;
  postMessage: (message: unknown) => void;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
};

type FakeRegistration = {
  waiting: FakeWorker | null;
  installing: FakeWorker | null;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
};

describe("service worker update flow", () => {
  test("precaches manifest and icons and handles SKIP_WAITING while excluding API routes", () => {
    expect(PUBLIC_SHELL_ASSETS).toContain("/facet.webmanifest");
    expect(PUBLIC_SHELL_ASSETS).toContain("/facet-192.png");
    expect(PUBLIC_SHELL_ASSETS).toContain("/facet-512.png");
    const source = workerSource("abc123", ["/", ...PUBLIC_SHELL_ASSETS]);
    expect(source).toContain("SKIP_WAITING");
    expect(source).toContain("self.skipWaiting()");
    expect(source).toContain("/facet.webmanifest");
    expect(source).toContain("url.pathname.startsWith('/api/')");
    expect(source).toContain("request.headers.has('authorization')");
  });

  test("signals update availability on updatefound/waiting and triggers SKIP_WAITING + reload on controllerchange", async () => {
    const regListeners = new Map<string, (() => void)[]>();
    const containerListeners = new Map<string, (() => void)[]>();
    const workerListeners = new Map<string, (() => void)[]>();
    const posted: unknown[] = [];

    const installingWorker: FakeWorker = {
      state: "installing",
      postMessage: (msg: unknown) => {
        posted.push(msg);
      },
      addEventListener: (type: string, fn: () => void) => {
        workerListeners.set(type, [...(workerListeners.get(type) ?? []), fn]);
      },
      removeEventListener: noop,
    };

    const registration: FakeRegistration = {
      waiting: null,
      installing: null,
      addEventListener: (type: string, fn: () => void) => {
        regListeners.set(type, [...(regListeners.get(type) ?? []), fn]);
      },
      removeEventListener: noop,
    };

    const container: ServiceWorkerContainerLike = {
      controller: { scriptURL: "/facet-sw.js" },
      register: () => Promise.resolve(registration),
      addEventListener: (type: string, fn: () => void) => {
        containerListeners.set(type, [
          ...(containerListeners.get(type) ?? []),
          fn,
        ]);
      },
      removeEventListener: noop,
    };

    let reloads = 0;
    const notifications: boolean[] = [];
    const controller = createOfflineShellController({
      enabled: true,
      container,
      reload: () => {
        reloads += 1;
      },
    });
    controller.subscribe(() => {
      notifications.push(controller.getSnapshot().updateAvailable);
    });

    expect(await controller.register()).toBe(true);
    expect(controller.getSnapshot().updateAvailable).toBe(false);

    registration.installing = installingWorker;
    for (const fn of regListeners.get("updatefound") ?? []) fn();
    installingWorker.state = "installed";
    registration.waiting = installingWorker;
    for (const fn of workerListeners.get("statechange") ?? []) fn();

    expect(controller.getSnapshot().updateAvailable).toBe(true);
    expect(notifications).toEqual([true]);

    for (const fn of containerListeners.get("controllerchange") ?? []) fn();
    expect(reloads).toBe(0);

    controller.applyUpdate();
    expect(posted).toEqual([{ type: "SKIP_WAITING" }]);
    expect(controller.getSnapshot().updateAvailable).toBe(false);
    for (const fn of containerListeners.get("controllerchange") ?? []) fn();
    for (const fn of containerListeners.get("controllerchange") ?? []) fn();
    expect(reloads).toBe(1);

    controller.destroy();
  });

  test("does not signal update on first install when no prior controller exists", async () => {
    const workerListeners = new Map<string, (() => void)[]>();
    const installingWorker: FakeWorker = {
      state: "installing",
      postMessage: noop,
      addEventListener: (type: string, fn: () => void) => {
        workerListeners.set(type, [...(workerListeners.get(type) ?? []), fn]);
      },
      removeEventListener: noop,
    };
    const registration: FakeRegistration = {
      waiting: null,
      installing: installingWorker,
      addEventListener: noop,
      removeEventListener: noop,
    };
    const container: ServiceWorkerContainerLike = {
      controller: null,
      register: () => Promise.resolve(registration),
      addEventListener: noop,
      removeEventListener: noop,
    };

    const controller = createOfflineShellController({
      enabled: true,
      container,
      reload: noop,
    });
    await controller.register();
    installingWorker.state = "installed";
    for (const fn of workerListeners.get("statechange") ?? []) fn();
    expect(controller.getSnapshot().updateAvailable).toBe(false);
    controller.destroy();
  });
});
