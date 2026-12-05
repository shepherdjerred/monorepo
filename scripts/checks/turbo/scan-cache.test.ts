import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";

import { openScanCache } from "./scan-cache.ts";
import { scanSource } from "./source-graph.ts";

describe("scan cache", () => {
  test("publishes once enough scans are new, keeping only the current tree", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "unhashed-reads-cache-"));
    try {
      const environment = { CI_FORMAT_CACHE_ROOT: root };
      const scan = scanSource("a.ts", 'import "./b.ts";\n');
      const writer = await openScanCache(root, environment);
      const keys = Array.from(
        { length: 60 },
        (_, index) => `module:${String(index)}`,
      );
      for (const key of keys) writer.set(key, scan);
      await writer.publish(new Set(keys.slice(0, 55)));
      const reader = await openScanCache(root, environment);
      expect(reader.get("module:0")).toEqual(scan);
      expect(reader.get("module:59")).toBeUndefined();

      const few = await openScanCache(root, environment);
      few.set("module:extra", scan);
      await few.publish(new Set([...keys, "module:extra"]));
      const unchanged = await openScanCache(root, environment);
      expect(unchanged.get("module:extra")).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a scan depends on content alone, so it is reusable at any path", () => {
    const text =
      'import { x } from "./x.ts";\nconst data = new URL("../d.json", import.meta.url);\n';
    expect(scanSource("packages/a/src/m.ts", text)).toEqual(
      scanSource("packages/b/lib/n.ts", text),
    );
  });
});
