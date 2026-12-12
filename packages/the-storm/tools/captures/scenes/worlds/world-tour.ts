import {
  defineCaptureScene,
  type CaptureContext,
} from "@shepherdjerred/mc-harness/capture/define.ts";
import { fixtureAim } from "@shepherdjerred/mc-harness/capture/camera.ts";
import shots from "#captures/presentations/worlds/world-tour.ts";
import { presentation } from "#captures/presentations/lookup.ts";
import { assertLanding } from "@shepherdjerred/mc-harness/capture/landing.ts";
import { CaptureTransport } from "@shepherdjerred/mc-harness/capture/transport.ts";
import { z } from "zod";

const blockPosition = z.object({
  x: z.number().int(),
  y: z.number().int(),
  z: z.number().int(),
});
const acrossDirections = {
  EAST: [1, 0],
  WEST: [-1, 0],
  SOUTH: [0, 1],
  NORTH: [0, -1],
} as const;
const gates = z
  .object({
    serverGates: z.array(
      z.object({
        id: z.string(),
        origin: blockPosition,
        across: z.enum(["EAST", "WEST", "SOUTH", "NORTH"]),
        sign: blockPosition,
        destinations: z.array(z.object({ label: z.string() })).min(1),
      }),
    ),
  })
  .parse(
    Bun.YAML.parse(
      await Bun.file(
        new URL(
          "../../../../server/owned/plugins/TheStorm/stargates.yml",
          import.meta.url,
        ),
      ).text(),
    ),
  );
const gate = gates.serverGates.find(
  (candidate) => candidate.id === "welcome-world-gate",
);
if (!gate) throw new Error("Missing authored welcome world gate");
const skylands = gate.destinations.findIndex(
  (destination) => destination.label === "Skylands",
);
if (skylands === -1)
  throw new Error("The welcome gate has no Skylands destination");
const destinations = gate.destinations.slice(0, skylands + 1);

const { origin, sign } = gate;
const [acrossX, acrossZ] = acrossDirections[gate.across];
const [frontX, frontZ] = [acrossZ, -acrossX];
const selector: [number, number, number] = [sign.x, sign.y, sign.z];
// Both controls are on the front face, equally far from the center of the ring.
const button: [number, number, number] = [
  2 * (origin.x + frontX) - sign.x,
  sign.y,
  2 * (origin.z + frontZ) - sign.z,
];
const interior: [number, number, number] = [origin.x, origin.y + 1, origin.z];

function facePoint(
  x: number,
  y: number,
  blockZ: number,
  distance: number,
): [number, number, number] {
  return [x + 0.5 + frontX * distance, y, blockZ + 0.5 + frontZ * distance];
}

async function control(
  context: CaptureContext,
  position: [number, number, number],
  standing: [number, number, number],
) {
  const block = await context.block(position);
  await context.teleport(standing, 0, 0);
  await context.lookAt(fixtureAim(position, block));
}
async function waitClosed(context: CaptureContext) {
  const deadline = performance.now() + 20_000;
  while (performance.now() < deadline) {
    if ((await context.block(interior)) === "minecraft:air") return;
    await Bun.sleep(100);
  }
  throw new Error("Welcome gate did not close");
}
export default defineCaptureScene({
  name: "welcome-gate-and-landmarks",
  description:
    "Visit Skylands through the World Gate, then photograph Spawn landmarks",
  bounds: { min: [-112, -20, -212], max: [140, 50, 60] },
  staging: [-2.5, 0, -2.5],
  inspectors: [],
  setup: async (context) => {
    await context.command("minecraft:time set 6000");
    await context.command("minecraft:weather clear");
    await context.command(`minecraft:gamemode survival ${context.name}`);
    await context.command(`minecraft:clear ${context.name}`);
    await context.action("hotbar", { slot: 8 });
    await context.action("clear-overlays");
  },
  run: async (context) => {
    await control(context, selector, facePoint(sign.x, origin.y, sign.z, 1));
    for (const destination of destinations) {
      await context.use();
      await context.feedback(`Destination: ${destination.label}.`);
    }
    await context.action("chat-open");
    await context.capture(presentation(shots, "welcome-gate-selection"));
    await context.action("close");
    await control(
      context,
      button,
      facePoint(button[0], origin.y, button[2], 1),
    );
    await context.use();
    await context.feedback("World gate open to Skylands.");
    await context.teleport(
      facePoint(origin.x - acrossX, origin.y + 1, origin.z - acrossZ, 4),
      0,
      0,
    );
    await context.lookAt(facePoint(origin.x, origin.y + 3, origin.z, 0));
    await context.action("clear-overlays");
    await context.capture(presentation(shots, "welcome-stargate"));
    await waitClosed(context);
    // The button is within reach from the portal approach; stage before the clip.
    await control(context, button, facePoint(origin.x, origin.y, origin.z, 2));
    await context.record(
      presentation(shots, "welcome-gate"),
      async () => {
        await context.step("open", async () => {
          await context.use();
          await context.feedback("World gate open to Skylands.");
        });
        await context.lookAt(facePoint(origin.x, origin.y + 2, origin.z, 0));
        await context.step("travel", async () => {
          // Stop walking at the world transition instead of carrying movement off the arrival island.
          for (let attempt = 0; attempt < 20; attempt++) {
            const state = await context.status();
            if (state.connected && state.world === "minecraft:skylands") break;
            await context.action("move", {
              buttons: ["forward", "jump"],
              ticks: 3,
            });
          }
          await context.action("release-inputs");
          await context.waitFor(
            "Skylands arrival",
            (s) =>
              s.connected &&
              s.world === "minecraft:skylands" &&
              s.screen === "",
          );
        });
        await context.lookAt([0, 82, 0]);
      },
      6,
    );
    await context.action("clear-overlays");
    const overlook: [number, number, number] = [15.5, 129, 30.5];
    await assertLanding(
      new CaptureTransport(context.target, "Verify imported Skylands overlook"),
      "skylands",
      overlook,
    );
    await context.command(
      `minecraft:execute in minecraft:skylands run minecraft:tp ${context.name} ${overlook.join(" ")}`,
    );
    await context.waitFor(
      "Skylands island overlook",
      (s) =>
        s.connected &&
        s.world === "minecraft:skylands" &&
        s.position.every(
          (v, i) => Math.abs(v - (overlook[i] ?? Infinity)) < 0.2,
        ),
    );
    await context.lookAt([10, 114, -20]);
    await context.capture(presentation(shots, "skylands"));
    await context.command(
      `minecraft:execute in minecraft:overworld run minecraft:tp ${context.name} 68.5 69 66.5`,
    );
    await context.waitFor(
      "return to main map",
      (s) => s.connected && s.world === "minecraft:overworld",
    );
    // Stay west of the trader and windmill porch so neither fills the town view.
    await context.teleport([64.5, 69, 66.5], 0, 0);
    await context.lookAt([-15, 73, 30]);
    await context.capture(presentation(shots, "spawn-town"));
    await context.teleport([146.5, 68, -88.5], 0, 0);
    await context.lookAt(
      fixtureAim([143, 69, -89], await context.block([143, 69, -89])),
    );
    await context.capture(presentation(shots, "historic-market-shop"));
  },
});
