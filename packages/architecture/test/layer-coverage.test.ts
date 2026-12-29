import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkArchitecture } from "#src/cruise.ts";
import { resolveArchitecture } from "#src/definition.ts";
import { measureLayerGaps } from "#src/layer-coverage.ts";
import {
  compareLayerGaps,
  formatLayerGaps,
  LAYER_GAPS_FILE,
  parseLayerGaps,
} from "#src/layer-gaps.ts";

const boundary = (from: string, ...to: string[]) => ({
  name: `${from.replaceAll("/", "-")}-rule`,
  comment: "for the test",
  from,
  to,
});

function gapsOf(definition: unknown, ...modules: string[]) {
  return measureLayerGaps(resolveArchitecture(definition), modules);
}

describe("measureLayerGaps", () => {
  const layered = { boundaries: [boundary("domain", "server")] };

  it("asks nothing of a workspace that declares no boundaries", () => {
    expect(gapsOf({}, "src/index.ts")).toBeUndefined();
  });

  it("finds a module beside the layers and one in an unnamed directory", () => {
    expect(
      gapsOf(layered, "src/domain/a.ts", "src/index.ts", "src/util/b.tsx"),
    ).toEqual({
      unassignedModules: ["src/index.ts", "src/util/b.tsx"],
      openLayers: [],
    });
  });

  it("assigns the module of the same name beside a layer's directory", () => {
    expect(gapsOf(layered, "src/domain.ts")?.unassignedModules).toEqual([]);
    expect(gapsOf(layered, "src/domains.ts")?.unassignedModules).toEqual([
      "src/domains.ts",
    ]);
  });

  it("leaves out tests, declarations, generated code and other files", () => {
    expect(
      gapsOf(
        layered,
        "src/index.test.ts",
        "src/page.spec.tsx",
        "src/__tests__/helper.ts",
        "src/env.d.ts",
        "src/generated/client.ts",
        "src/data.json",
      )?.unassignedModules,
    ).toEqual([]);
  });

  it("assigns an owned module, whose importers are all named", () => {
    const owner = { name: "entry", comment: "entry point", module: "index" };

    expect(gapsOf({ ...layered, owners: [owner] }, "src/index.ts")).toEqual({
      unassignedModules: [],
      openLayers: [],
    });
  });

  it("reads layer paths from the package root with several source roots", () => {
    expect(
      gapsOf(
        {
          sourceRoots: ["tools", "tests"],
          boundaries: [boundary("tools", "tests/e2e")],
        },
        "tools/a.ts",
        "tests/e2e/b.ts",
        "tests/c.ts",
      )?.unassignedModules,
    ).toEqual(["tests/c.ts"]);
  });

  it("reports a layer that is only a target while another layer may import it", () => {
    const definition = {
      boundaries: [
        boundary("domain", "server", "lib"),
        boundary("lib", "domain"),
      ],
    };

    // `lib` may import `server`, and no rule starts at `server`.
    expect(gapsOf(definition, "src/server/a.ts", "src/lib/b.ts")).toEqual({
      unassignedModules: [],
      openLayers: ["server"],
    });
  });

  it("does not close a target that others may still import types from", () => {
    const definition = {
      boundaries: [
        { ...boundary("domain", "cli"), typeImports: "exempt" },
        boundary("lib", "cli"),
      ],
    };

    expect(gapsOf(definition, "src/cli/a.ts")?.openLayers).toEqual(["cli"]);
  });

  it("keeps a parent layer open when only a directory in it has a rule", () => {
    const definition = {
      boundaries: [
        boundary("league/api", "server"),
        boundary("server", "cli"),
        boundary("cli", "league"),
      ],
    };

    expect(
      gapsOf(definition, "src/league/a.ts", "src/league/api/b.ts")?.openLayers,
    ).toEqual(["league"]);
  });

  it("accepts a target that every other layer is forbidden to import", () => {
    const definition = {
      boundaries: [boundary("domain", "cli"), boundary("lib", "cli", "domain")],
    };

    expect(gapsOf(definition, "src/cli/a.ts")?.openLayers).toEqual([]);
  });

  it("accepts a nested layer inside a restricted one, and the reverse", () => {
    const definition = {
      boundaries: [
        boundary("domain", "modules", "lib/a"),
        boundary("modules/x", "domain"),
        boundary("lib", "domain"),
      ],
    };

    expect(
      gapsOf(definition, "src/modules/x/a.ts", "src/lib/a/b.ts")?.openLayers,
    ).toEqual([]);
  });
});

describe("compareLayerGaps", () => {
  const none = { unassignedModules: [], openLayers: [] };
  const some = { unassignedModules: ["src/a.ts"], openLayers: ["lib"] };

  it("passes when the record matches, or when there is nothing to record", () => {
    expect(compareLayerGaps(some, some).errors).toEqual([]);
    expect(compareLayerGaps(none, undefined).errors).toEqual([]);
    expect(compareLayerGaps(undefined, undefined).errors).toEqual([]);
  });

  it("fails new gaps and says what to do", () => {
    const { errors, advice } = compareLayerGaps(some, undefined);

    expect(errors).toEqual([
      "src/a.ts belongs to no declared layer",
      expect.stringContaining('layer "lib" has no rule about what it may'),
    ]);
    expect(advice).toContain("add an owner");
    expect(advice).toContain(`${LAYER_GAPS_FILE} only shrinks`);
  });

  it("fails stale entries, an empty record and a record without boundaries", () => {
    expect(compareLayerGaps(none, some).errors).toEqual([
      expect.stringContaining("stale entry src/a.ts"),
      expect.stringContaining('stale entry layer "lib"'),
    ]);
    expect(compareLayerGaps(none, none).errors).toEqual([
      expect.stringContaining("records nothing"),
    ]);
    expect(compareLayerGaps(undefined, some).errors).toEqual([
      expect.stringContaining("declares no boundaries"),
    ]);
  });

  it("fails an unsorted or repeated record", () => {
    const repeated = { ...some, openLayers: ["lib", "lib"] };

    expect(compareLayerGaps(some, repeated).errors).toEqual([
      expect.stringContaining("not sorted and unique"),
    ]);
  });
});

describe("checkArchitecture layer coverage", () => {
  let packageRoot = "";
  const write = async (file: string, text = "export const value = 1;\n") => {
    await mkdir(path.dirname(path.join(packageRoot, file)), {
      recursive: true,
    });
    await Bun.write(path.join(packageRoot, file), text);
  };
  const check = (definition: unknown, shrinkGaps = false) =>
    checkArchitecture({ packageRoot, definition, shrinkGaps });
  const layered = { boundaries: [boundary("domain", "server")] };

  beforeEach(async () => {
    packageRoot = await realpath(
      await mkdtemp(path.join(tmpdir(), "layer-coverage-")),
    );
    await write("tsconfig.json", "{}");
    await write("src/domain/rules.ts");
    await write("src/server/http.ts");
  });

  afterEach(async () => {
    await rm(packageRoot, { recursive: true, force: true });
  });

  it("fails a module in no layer until it is recorded", async () => {
    await write("src/stray.ts");
    const result = await check(layered);

    expect(result.errorCount).toBe(1);
    expect(result.report).toContain(
      "error layer-coverage: src/stray.ts belongs to no declared layer",
    );
    expect(result.report).toContain("In architecture.config.ts, do one of");

    await write(
      LAYER_GAPS_FILE,
      formatLayerGaps({ unassignedModules: ["src/stray.ts"], openLayers: [] }),
    );
    expect(await check(layered)).toMatchObject({ errorCount: 0, report: "" });
  });

  it("drops closed gaps with shrinkGaps, and never adds one", async () => {
    await write("src/kept.ts");
    await write("src/new.ts");
    await write(
      LAYER_GAPS_FILE,
      formatLayerGaps({
        unassignedModules: ["src/gone.ts", "src/kept.ts"],
        openLayers: ["old"],
      }),
    );
    const result = await check(layered, true);
    const file = path.join(packageRoot, LAYER_GAPS_FILE);

    expect(result.errorCount).toBe(1);
    expect(result.report).toContain("src/new.ts belongs to no declared layer");
    expect(parseLayerGaps(await readFile(file, "utf8"))).toEqual({
      unassignedModules: ["src/kept.ts"],
      openLayers: [],
    });

    await rm(path.join(packageRoot, "src/kept.ts"));
    await rm(path.join(packageRoot, "src/new.ts"));
    expect(await check(layered, true)).toMatchObject({ errorCount: 0 });
    expect(await Bun.file(file).exists()).toBe(false);
  });

  it("fails a layer that names no file", async () => {
    const result = await check({ boundaries: [boundary("domain", "sever")] });

    expect(result.report).toContain('layer "sever" matches no file');
  });

  it("accepts a layer whose files the cruise does not read", async () => {
    await write("src/styles/app.css", "body { color: inherit; }\n");
    const result = await check({
      boundaries: [
        boundary("domain", "server", "styles"),
        boundary("server", "domain"),
      ],
    });

    expect(result.errorCount).toBe(0);
  });

  it("fails a layer that holds every module", async () => {
    await write("src/lib/a.ts");
    await write("src/assets/logo.svg", "<svg />\n");
    await rm(path.join(packageRoot, "src/domain"), { recursive: true });
    await rm(path.join(packageRoot, "src/server"), { recursive: true });
    const result = await check({ boundaries: [boundary("lib", "assets")] });

    expect(result.errorCount).toBe(1);
    expect(result.report).toContain('layer "lib" holds every module');
  });
});
