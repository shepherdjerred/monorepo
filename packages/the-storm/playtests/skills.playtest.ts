import { defineScenario } from "@shepherdjerred/mc-harness/playtest/define.ts";

// Verifies the /skills and /title player commands execute cleanly on storm-dev
// without errors or unhandled exceptions.
export default defineScenario({
  name: "storm skills: skills and title commands respond cleanly",
  description:
    "An actor runs /skills text, /skills mining, /skills top, /skills gifts, and /title list on storm-dev",
  requires: {
    profiles: ["storm-dev"],
    plugins: ["TheStorm"],
  },
  actors: {
    adventurer: { at: { x: 0, y: -60, z: 0 }, gameMode: "SURVIVAL" },
  },
  timeoutMs: 60_000,
  async run({ actors: { adventurer }, step, expect }) {
    const commands = [
      "/skills text",
      "/skills mining",
      "/skills top",
      "/skills gifts",
      "/title list",
    ];

    for (const cmd of commands) {
      await step(`actor runs ${cmd}`, async () => {
        const result = await adventurer.command(cmd);
        expect.that(`${cmd} succeeded`, result.ok, result.detail);
        await expect
          .event({ type: "command", player: "adventurer", text: cmd })
          .within(2000);
      });
    }
  },
});
