import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { fakeRun, resetFakeRun } from "../lib/fake-run.ts";
import {
  isPythonScript,
  trackedPythonScripts,
  unhashedPythonScripts,
} from "./python-scripts.ts";

vi.mock("../lib/run.ts", () => import("../lib/fake-run.ts"));

beforeEach(resetFakeRun);

test("isPythonScript needs a Python shebang and no extension", () => {
  expect(isPythonScript("bin/tool", "#!/usr/bin/python3")).toBe(true);
  expect(isPythonScript("bin/tool", "#!/usr/bin/env -S python3 -I")).toBe(true);
  expect(isPythonScript("bin/tool", "#!/bin/sh")).toBe(false);
  expect(isPythonScript("bin/tool", "import python3")).toBe(false);
  expect(isPythonScript("bin/tool", undefined)).toBe(false);
  // ruff and pyright find these themselves.
  expect(isPythonScript("bin/tool.py", "#!/usr/bin/python3")).toBe(false);
  // A chezmoi template is not Python until it is rendered.
  expect(isPythonScript("bin/tool.tmpl", "#!/usr/bin/python3")).toBe(false);
});

test("trackedPythonScripts reads the shebang of extensionless files, sorted", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "python-scripts-"));
  const contents = {
    zeta: "#!/usr/bin/env python3\n",
    "named.py": "#!/usr/bin/python3\n",
    alpha: "#!/usr/bin/python3\nprint()\n",
    shell: "#!/bin/sh\n",
    empty: "",
  };
  for (const [name, content] of Object.entries(contents))
    await Bun.write(path.join(scratch, name), content);
  fakeRun.trackedFiles = [...Object.keys(contents), "deleted"].map((name) =>
    path.join(scratch, name),
  );

  const found = await trackedPythonScripts();
  await rm(scratch, { recursive: true });
  expect(found.map((file) => path.basename(file))).toEqual(["alpha", "zeta"]);
});

describe("unhashedPythonScripts", () => {
  test("accepts a script both Python tasks hash", () => {
    expect(unhashedPythonScripts(["a/bin/tool"], () => ["a/bin/*"])).toEqual(
      [],
    );
  });

  test("names each task whose inputs miss a script", () => {
    const messages = unhashedPythonScripts(["a/bin/tool", "b/new"], (task) =>
      task === "//#ruff" ? ["a/bin/*", "b/new"] : ["**", "!b/*"],
    );
    expect(messages).toEqual([
      expect.stringContaining(
        'b/new: extensionless Python script is not in the "//#pyright" inputs',
      ),
    ]);
  });
});
