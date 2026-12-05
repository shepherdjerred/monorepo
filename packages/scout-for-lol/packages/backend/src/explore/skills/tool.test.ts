import { enabledExploreSkills } from "#src/explore/skills/registry.ts";
import { createLoadSkillExecutor } from "#src/explore/skills/tool.ts";
import type { ToolTracker } from "#src/reports/ai/scoutql-tools.ts";
import { describe, expect, test } from "vitest";

function harness(options?: { clash?: boolean }) {
  const clash = options?.clash === true;
  const tracked: string[] = [];
  const loaded: string[] = [];
  const track: ToolTracker = async (toolName, work) => {
    tracked.push(toolName);
    return await work();
  };
  const execute = createLoadSkillExecutor({
    skills: enabledExploreSkills({ clash, surface: "web" }),
    context: { surface: "web" },
    track,
    onLoaded: (name) => loaded.push(name),
  });
  return { execute, tracked, loaded };
}

describe("load_skill executor", () => {
  test("returns an enabled skill's rendered instructions", async () => {
    const { execute, tracked, loaded } = harness();
    const result = await execute("visualization");
    expect(result.ok).toBe(true);
    expect(result.instructions?.length).toBeGreaterThan(0);
    expect(tracked).toEqual(["load_skill"]);
    expect(loaded).toEqual(["visualization"]);
  });

  test("a capability-gated skill is refused with the available list", async () => {
    const { execute, loaded } = harness();
    const result = await execute("clash");
    expect(result.ok).toBe(false);
    expect(result.instructions).toBeNull();
    expect(result.message).toContain("Available skills:");
    expect(result.message).toContain("visualization");
    expect(loaded).toEqual([]);
  });

  test("the same skill loads once its capability exists", async () => {
    const { execute } = harness({ clash: true });
    const result = await execute("clash");
    expect(result.ok).toBe(true);
    expect(result.instructions).toContain("get_clash_schedule");
  });

  test("a hallucinated name is refused without echo into the throw path", async () => {
    const { execute } = harness();
    const result = await execute("definitely-not-a-skill");
    expect(result.ok).toBe(false);
    expect(result.message).toContain("definitely-not-a-skill");
  });
});
