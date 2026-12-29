import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  createMinecraftTsmcDashboard,
  exportMinecraftTsmcDashboardJson,
  TSMC_PING_P95_QUERY,
  TSMC_UNEXPECTED_WORLD_CHANGES_QUERY,
} from "./minecraft-tsmc-dashboard.ts";
import { expectPromtoolFixturePass } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/platform/promtool-fixture.ts";

const Panel = z
  .object({
    type: z.string(),
    title: z.string(),
    gridPos: z.object({
      x: z.number(),
      y: z.number(),
      w: z.number(),
      h: z.number(),
    }),
    targets: z.array(z.object({ expr: z.string() })).optional(),
    fieldConfig: z
      .object({
        defaults: z
          .object({
            custom: z
              .object({
                thresholdsStyle: z.object({ mode: z.string() }).optional(),
              })
              .loose()
              .optional(),
          })
          .loose(),
      })
      .loose()
      .optional(),
  })
  .loose();

const panels = z.array(Panel).parse(createMinecraftTsmcDashboard().panels);
const expressions = panels.flatMap(({ targets }) =>
  (targets ?? []).map(({ expr }) => expr),
);

/** The plugin's /metrics contract; panels must not invent other families. */
const CONTRACT_METRICS = new Set([
  "thestorm_tps",
  "thestorm_mspt_milliseconds",
  "thestorm_health_sample_age_seconds",
  "thestorm_players_online",
  "thestorm_bots_online",
  "thestorm_players_max",
  "thestorm_world_players",
  "thestorm_world_loaded_chunks",
  "thestorm_world_entities",
  "thestorm_player_ping_milliseconds_bucket",
  "thestorm_player_ping_max_milliseconds",
  "thestorm_voice_connected_players",
  "thestorm_voice_active_groups",
  "thestorm_voice_connections_total",
  "thestorm_voice_groups_created_total",
  "thestorm_voice_packets_blocked_total",
  "thestorm_player_kicks_total",
  "thestorm_keepalive_timeouts_total",
  "thestorm_world_changes_total",
  "thestorm_protection_denials_total",
  "thestorm_jvm_heap_used_bytes",
  "thestorm_jvm_heap_max_bytes",
  "thestorm_jvm_gc_seconds_total",
]);

describe("TSMC game health dashboard", () => {
  test("has a stable uid and title", () => {
    const built = createMinecraftTsmcDashboard();
    expect(built.uid).toBe("tsmc-game-health");
    expect(built.title).toBe("TSMC game health");
  });

  test("reads only The Storm contract metrics and cluster pod metrics", () => {
    const used = new Set(
      expressions.flatMap((expr) => expr.match(/thestorm_\w+/gu) ?? []),
    );
    expect([...used].filter((metric) => !CONTRACT_METRICS.has(metric))).toEqual(
      [],
    );
    expect([...CONTRACT_METRICS].filter((metric) => !used.has(metric))).toEqual(
      [],
    );
    for (const expr of expressions.filter((query) =>
      query.includes("container_"),
    )) {
      expect(expr).toContain('pod="minecraft-tsmc-0"');
    }
  });

  test("draws the 50 ms tick budget on the MSPT panel", () => {
    const mspt = panels.find(({ title }) => title === "Tick time (MSPT)");
    expect(mspt?.fieldConfig?.defaults.custom?.thresholdsStyle?.mode).toBe(
      "dashed",
    );
    expect(JSON.stringify(mspt)).toContain('"value":50');
    expect(mspt?.targets?.map(({ expr }) => expr)).toEqual(
      ["avg", "p50", "p95", "max"].map(
        (stat) =>
          `thestorm_mspt_milliseconds{namespace="minecraft-tsmc",stat="${stat}"}`,
      ),
    );
  });

  test("escapes legends for Helm", () => {
    const json = exportMinecraftTsmcDashboardJson();
    expect(json).toContain(`{{ print "{{" }}world{{ print "}}" }}`);
    expect(json).not.toMatch(/\{\{world\}\}/u);
  });

  test("lays out rows and panels without grid overlap", () => {
    for (let i = 0; i < panels.length; i += 1) {
      const a = panels[i];
      if (a === undefined) continue;
      for (let j = i + 1; j < panels.length; j += 1) {
        const b = panels[j];
        if (b === undefined) continue;
        const xOverlap =
          a.gridPos.x < b.gridPos.x + b.gridPos.w &&
          b.gridPos.x < a.gridPos.x + a.gridPos.w;
        const yOverlap =
          a.gridPos.y < b.gridPos.y + b.gridPos.h &&
          b.gridPos.y < a.gridPos.y + a.gridPos.h;
        expect(xOverlap && yOverlap, `${a.title} overlaps ${b.title}`).toBe(
          false,
        );
      }
    }
  });

  test("ping p95 and unexpected world changes evaluate against contract series", async () => {
    const scope = 'namespace="minecraft-tsmc"';
    // One observation per second gives rate() an exact value on every platform.
    const observationsPerMinute = 60;
    const bucket = (le: string, perMinute: number) => ({
      series: `thestorm_player_ping_milliseconds_bucket{${scope},le="${le}"}`,
      values: `0+${String(perMinute)}x30`,
    });
    await expectPromtoolFixturePass({
      evaluation_interval: "1m",
      tests: [
        {
          interval: "1m",
          input_series: [
            bucket("50", 0),
            bucket("100", observationsPerMinute),
            bucket("200", observationsPerMinute),
            bucket("+Inf", observationsPerMinute),
            {
              series: `thestorm_world_changes_total{${scope},from="world",to="world_nether",cause="nether_portal",route="none",unexpected="false"}`,
              values: "0+1x30",
            },
          ],
          promql_expr_test: [
            {
              expr: TSMC_PING_P95_QUERY,
              eval_time: "20m",
              exp_samples: [{ labels: "{}", value: 97.5 }],
            },
            {
              // $__range is a Grafana variable; promtool needs a literal.
              expr: TSMC_UNEXPECTED_WORLD_CHANGES_QUERY.replace(
                "$__range",
                "15m",
              ),
              eval_time: "20m",
              exp_samples: [{ labels: "{}", value: 0 }],
            },
          ],
        },
      ],
    });
  });
});
