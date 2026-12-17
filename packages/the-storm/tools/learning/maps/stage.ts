import { cp, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  MapContent,
  MapScenario,
  scenarioFor,
  validateScenario,
  type MapScenario as Scenario,
} from "./scenario.ts";
import { trainingScenarioFor } from "./training-scenarios.ts";

/** Remap just the disposable match's roster; region and schematic identity stay original. */
export function controlledMap(raw: unknown, scenario: Scenario): MapContent {
  const map = MapContent.parse(raw);
  validateScenario(scenario, map);
  return MapContent.parse({
    ...map,
    teams: scenario.spawns.map((spawn) => {
      const [x, y, z] = spawn.position;
      // Map YAML requires [0, 360); the frozen scenario keeps Paper's signed yaw.
      return {
        color: spawn.team.toUpperCase(),
        spawns: [
          { x, y, z, yaw: ((spawn.yaw % 360) + 360) % 360, pitch: spawn.pitch },
        ],
      };
    }),
    bombs: map.bombs.flatMap((bomb) => {
      const side = scenario.spawns.find(
        (spawn) => spawn.sourceTeam === bomb.team,
      );
      return side === undefined
        ? []
        : [{ ...bomb, team: side.team.toUpperCase() }];
    }),
  });
}

function selectScenario(
  mapId: string,
  map: MapContent,
  ownedScenario: Scenario,
  requested?: Scenario,
): Scenario {
  validateScenario(ownedScenario, map);
  if (!isDeepStrictEqual(ownedScenario, scenarioFor(mapId)))
    throw new Error("Owned scenario differs from its neutral registry");
  if (requested === undefined) return ownedScenario;
  validateScenario(requested, map);
  if (!isDeepStrictEqual(requested, trainingScenarioFor(mapId)))
    throw new Error("Training scenario differs from its frozen catalog");
  return requested;
}

/** Private owned-content copy for one fixed map; it cannot change ordinary live rotation. */
export async function stageMap(
  source: string,
  output: string,
  mapId: string,
  options: {
    duel: boolean;
    mapTool: string;
    trainingScenario?: Scenario;
    /**
     * Makes the baked nav meshes under `source` present and exact before they
     * are copied. Git holds only their manifest, so a real caller passes
     * `ensureNavMeshes`; staging itself never starts a build or a download, and
     * unit tests pass a no-op.
     */
    ensureMeshes: (source: string) => Promise<void>;
  },
) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(mapId))
    throw new Error("Invalid map selection");
  const folder = path.join(source, "snd/maps", mapId);
  const map = MapContent.parse(
    Bun.YAML.parse(await Bun.file(path.join(folder, "map.yml")).text()),
  );
  if (map.id !== mapId)
    throw new Error("Map selection differs from folder identity");
  const ownedScenario = MapScenario.parse(
    await Bun.file(path.join(folder, "scenario.json")).json(),
  );
  const scenario = selectScenario(
    mapId,
    map,
    ownedScenario,
    options.trainingScenario,
  );
  // After every input check: a rejected request never reaches the fetch.
  await options.ensureMeshes(source);
  await mkdir(output, { recursive: false, mode: 0o700 });
  const content = path.join(output, "TheStorm");
  await mkdir(content);
  for (const entry of await readdir(source)) {
    if (entry !== "snd")
      await cp(path.join(source, entry), path.join(content, entry), {
        recursive: true,
      });
  }
  await cp(
    path.join(path.dirname(source), "Citizens"),
    path.join(output, "Citizens"),
    { recursive: true },
  );
  const rwf = path.join(content, "snd");
  await mkdir(rwf);
  for (const entry of await readdir(path.join(source, "snd"))) {
    if (entry !== "maps")
      await cp(path.join(source, "snd", entry), path.join(rwf, entry), {
        recursive: true,
      });
  }
  const selected = path.join(rwf, "maps", mapId);
  await cp(folder, selected, { recursive: true });
  if (!isDeepStrictEqual(scenario, ownedScenario))
    await Bun.write(
      path.join(selected, "scenario.json"),
      JSON.stringify(scenario, null, 2) + "\n",
    );
  if (options.duel) {
    await Bun.write(
      path.join(selected, "map.yml"),
      Bun.YAML.stringify(controlledMap(map, scenario)),
    );
    await Bun.write(
      path.join(rwf, "duel-scenario.json"),
      JSON.stringify(scenario, null, 2) + "\n",
    );
    // Original four-team goal fields must not survive inside a disposable two-team match.
    for (const action of ["bake", "verify"]) {
      const log = path.join(output, `${action}.log`);
      const child = Bun.spawn(
        ["mise", "exec", "--", options.mapTool, action, selected],
        {
          stdout: Bun.file(log),
          stderr: "pipe",
          windowsHide: true,
        },
      );
      const stderr = await new Response(child.stderr).text();
      if ((await child.exited) !== 0)
        throw new Error(`Controlled map ${action} failed: ${stderr}`);
    }
  }
  return { content, scenario, selected };
}
