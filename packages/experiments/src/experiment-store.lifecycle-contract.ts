import type { StoreHarness } from "@shepherdjerred/test-postgres/contract";
import { expect } from "vitest";
import type { ExperimentStore, ExperimentWrite } from "./store.ts";

type Harness = StoreHarness<ExperimentStore>;
type RunWrite = (
  harness: Harness,
  command: ExperimentWrite,
) => ReturnType<ExperimentStore["write"]>;

const plan = {
  change: "Warm the Turbo remote cache before PR verify",
  hypothesis: "Cold PR pipelines finish sooner",
  scope: "Woodpecker verify on pull requests",
  successCriteria: "p50 verify time drops by 10%",
  measurementMethod: "toolkit ci timings over 50 PR pipelines",
};

export function createLifecycleContractCase(runWrite: RunWrite) {
  return {
    title:
      "[state] tracks evidenceCount and lastEvidenceAt across list and find and transfers owner via handoff",
    async run(harness: Harness): Promise<void> {
      const draft = await runWrite(harness, {
        kind: "create",
        input: {
          requestId: crypto.randomUUID(),
          title: "Evidence and handoff contract",
          owner: "claude:session-1",
          reviewDate: "2026-11-28",
          plan,
        },
      });
      const started = await runWrite(harness, {
        id: draft.id,
        command: {
          kind: "start",
          input: {
            requestId: crypto.randomUUID(),
            expectedRevision: draft.revision,
          },
        },
      });
      expect(started.evidenceCount).toBe(0);
      expect(started.lastEvidenceAt).toBeNull();

      harness.clock.advance(1000);
      const firstAt = harness.clock.iso();
      const ev1 = await runWrite(harness, {
        id: started.id,
        command: {
          kind: "evidence",
          input: {
            requestId: crypto.randomUUID(),
            expectedRevision: started.revision,
            note: "First measurement",
          },
        },
      });
      expect(ev1.evidenceCount).toBe(1);
      expect(ev1.lastEvidenceAt).toBe(firstAt);

      harness.clock.advance(1000);
      const secondAt = harness.clock.iso();
      const ev2 = await runWrite(harness, {
        id: started.id,
        command: {
          kind: "evidence",
          input: {
            requestId: crypto.randomUUID(),
            expectedRevision: ev1.revision,
            note: "Second measurement",
          },
        },
      });
      expect(ev2.evidenceCount).toBe(2);
      expect(ev2.lastEvidenceAt).toBe(secondAt);

      const handedOff = await runWrite(harness, {
        id: started.id,
        command: {
          kind: "handoff",
          input: {
            requestId: crypto.randomUUID(),
            expectedRevision: ev2.revision,
            toOwner: "claude:session-2",
            note: "Rotating owner before session end",
          },
        },
      });
      expect(handedOff.owner).toBe("claude:session-2");
      expect(handedOff.evidenceCount).toBe(2);
      expect(handedOff.lastEvidenceAt).toBe(secondAt);
      expect(handedOff.timeline.at(-1)).toMatchObject({
        kind: "handoff",
        fromOwner: "claude:session-1",
        toOwner: "claude:session-2",
        note: "Rotating owner before session end",
      });

      const [listed] = await harness.store.list(
        { q: "claude:session-2" },
        "2026-11-28",
      );
      expect(listed).toMatchObject({
        id: started.id,
        owner: "claude:session-2",
        evidenceCount: 2,
        lastEvidenceAt: secondAt,
      });
      const { find } = harness.store;
      expect(await find(started.id, "2026-11-28")).toMatchObject({
        owner: "claude:session-2",
        evidenceCount: 2,
        lastEvidenceAt: secondAt,
      });
    },
  };
}
