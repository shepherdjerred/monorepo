import { expect, test, vi } from "vitest";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { LocalJobsSeatbeltTarget } from "#src/node/seatbelt-target.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";
import { useTempDirFactory } from "#src/test-helpers.ts";

const makeTempDir = useTempDirFactory("iris-runner-stop-");

test("stop waits for a run's last write, so the store can close", async () => {
  const config = await loadDaemonConfig({
    irisHome: await makeTempDir(),
    fixtureMode: true,
  });
  await ensureIrisDirectories(config);
  const store = new FileSqliteSessionStore(config);
  await store.initialize();
  const target = new LocalJobsSeatbeltTarget(config);
  const runner = new FreeHandGatewayRunner({ config, store, target });
  const session = store.getSession("home");
  if (session === null) throw new Error("home session missing");

  await runner.startAssistantTurn({
    session,
    parentUserMessageId: "msg-user",
    modelId: "fixture-model",
  });

  const save = store.saveSessionMeta.bind(store);
  const gate = Promise.withResolvers<undefined>();
  let finished = 0;
  const saving = vi
    .spyOn(store, "saveSessionMeta")
    .mockImplementation(async (meta) => {
      await gate.promise;
      await save(meta);
      finished += 1;
    });

  const stopping = runner.stop();
  await vi.waitFor(() => {
    expect(saving).toHaveBeenCalled();
  });
  gate.resolve(undefined);
  await stopping;

  expect(finished).toBe(saving.mock.calls.length);
  expect(runner.getActiveStreamId("home")).toBeNull();
  store.close();
});
