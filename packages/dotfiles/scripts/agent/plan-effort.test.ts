import { expect, test } from "vitest";
import { register } from "../../dot_local/share/claude-mods/plan-effort/hooks/register.ts";

type Hook = Parameters<Parameters<typeof register>[0]>[1];
type Step = Parameters<Hook>[1];

async function sent(mode: string | undefined, step: Step) {
  const hooks: Hook[] = [];
  register((_event, hook) => hooks.push(hook));
  const requests: Step[] = [];
  const engine = { state: { get: () => Promise.resolve({ value: mode }) } };
  for (const hook of hooks) {
    const response = hook(engine, step, async function* (request) {
      requests.push(request);
      yield await Promise.resolve("chunk");
      return "result";
    });
    expect(await response.next()).toEqual({ done: false, value: "chunk" });
    expect(await response.next()).toEqual({ done: true, value: "result" });
  }
  expect(requests).toHaveLength(1);
  return requests[0]?.effort;
}

test.each([
  ["plan", { effort: "medium" }, "xhigh"],
  ["plan", { effort: "low" }, "xhigh"],
  ["plan", { effort: "max" }, "max"],
  ["plan", {}, undefined],
  ["plan", { effort: "medium", agentId: "a1" }, "medium"],
  ["bypassPermissions", { effort: "medium" }, "medium"],
  ["auto", { effort: "high" }, "high"],
  [undefined, { effort: "medium" }, "medium"],
])("in %s mode %o sends effort %s", async (mode, step, effort) => {
  expect(await sent(mode, step)).toBe(effort);
});
