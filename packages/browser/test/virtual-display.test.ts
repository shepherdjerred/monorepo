import { expect, test } from "vitest";
import { startVirtualDisplay } from "#server/virtual-display.ts";

const script = (source: string): string[] => ["bun", "-e", source];

test("resolves the display the server reports and stops it", async () => {
  const display = await startVirtualDisplay(
    script(`console.log("104"); setInterval(() => {}, 1000);`),
  );
  expect(display.display).toBe(":104");
  await display.stop();
  await expect(display.exited).resolves.not.toBe(0);
});

test("fails when the display server exits before it is ready", async () => {
  await expect(startVirtualDisplay(script("process.exit(3);"))).rejects.toThrow(
    /did not start .*exit code 3/u,
  );
});

test("fails when the display server never becomes ready", async () => {
  await expect(
    startVirtualDisplay(script("setInterval(() => {}, 1000);"), 500),
  ).rejects.toThrow("did not start within 500 ms");
});
