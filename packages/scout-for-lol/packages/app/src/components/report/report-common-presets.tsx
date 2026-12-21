import { FileText } from "lucide-react";
import {
  SCOUTQL_PRESETS,
  type ScoutQlPreset,
} from "@scout-for-lol/data/model/scoutql/editor/presets.ts";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@scout-for-lol/design-system/components/card";
import { Button } from "@scout-for-lol/design-system/components/button";
import { track } from "#src/lib/analytics.ts";

function findCatalogPreset(id: string): ScoutQlPreset {
  const preset = SCOUTQL_PRESETS.find((candidate) => candidate.id === id);
  if (preset === undefined) {
    throw new Error(`Missing catalog ScoutQL preset: ${id}`);
  }
  return preset;
}

const WEEKLY_SERVER_RECAP_PRESET: ScoutQlPreset = {
  id: "weekly-server-recap",
  category: "Featured",
  title: "Weekly Server Recap",
  description:
    "Summarize games played and win rates across the server over the last 7 days.",
  query: `SELECT COUNT(*) AS games, AVG(win::INT) AS win_rate
FROM match_participants
WHERE game_creation_at >= CURRENT_TIMESTAMP - INTERVAL 7 DAY
GROUP BY player
ORDER BY games DESC
LIMIT 10
RENDER leaderboard`,
};

const MOST_DEATHS_BOARD_PRESET: ScoutQlPreset = {
  id: "most-deaths-board",
  category: "Featured",
  title: "Inting / Most Deaths Board",
  description:
    "Highlight who racked up the highest average deaths and biggest single-game death count.",
  query: `SELECT COUNT(*) AS games, AVG(deaths) AS avg_deaths, MAX(deaths) AS most_deaths
FROM match_participants
WHERE game_creation_at >= CURRENT_TIMESTAMP - INTERVAL 30 DAY
GROUP BY player
HAVING games >= 5
ORDER BY avg_deaths DESC
LIMIT 10
RENDER leaderboard`,
};

/**
 * Top friend-group banter presets surfaced first in the report creator.
 * Every query is canonically formatted and validated in `app-scoutql-queries.test.ts`.
 */
export const FEATURED_REPORT_PRESETS: readonly ScoutQlPreset[] = [
  WEEKLY_SERVER_RECAP_PRESET,
  {
    ...findCatalogPreset("kda-leaders"),
    category: "Featured",
    title: "KDA Leaders",
  },
  {
    ...findCatalogPreset("activity-leaders"),
    category: "Featured",
    title: "Most Games Played",
  },
  MOST_DEATHS_BOARD_PRESET,
  {
    ...findCatalogPreset("champion-pool"),
    category: "Featured",
    title: "Most-Played Champions",
  },
];

const FEATURED_PRESET_IDS = new Set(
  FEATURED_REPORT_PRESETS.map((preset) => preset.id),
);

export function ReportCommonPresets(props: {
  selectedPresetId?: string | null;
  onUsePreset: (preset: ScoutQlPreset) => void;
}) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Presets</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="space-y-5">
          {presetSections().map(([category, presets]) => (
            <section key={category} className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-scout-subtle">
                {category}
              </h3>
              <div className="grid gap-2 sm:grid-cols-2">
                {presets.map((preset) => {
                  const selected = props.selectedPresetId === preset.id;
                  return (
                    <Button
                      key={preset.id}
                      type="button"
                      variant={selected ? "secondary" : "outline"}
                      aria-pressed={selected}
                      className="h-auto items-start justify-start whitespace-normal p-3 text-left"
                      onClick={() => {
                        track("report_preset_used", {
                          category: preset.category,
                        });
                        props.onUsePreset(preset);
                      }}
                    >
                      <FileText className="mt-0.5 size-5 shrink-0" />
                      <span className="w-full space-y-1 text-left">
                        <span className="block text-sm font-medium leading-5">
                          {preset.title}
                        </span>
                        <span className="block text-xs font-normal leading-4 text-scout-subtle">
                          {preset.description}
                        </span>
                      </span>
                    </Button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function presetSections(): [string, readonly ScoutQlPreset[]][] {
  const categories = new Map<string, ScoutQlPreset[]>();
  for (const preset of SCOUTQL_PRESETS) {
    if (FEATURED_PRESET_IDS.has(preset.id)) continue;
    const existing = categories.get(preset.category) ?? [];
    categories.set(preset.category, [...existing, preset]);
  }
  const rest = [...categories.entries()].toSorted(([left], [right]) =>
    left.localeCompare(right),
  );
  return [["Featured", FEATURED_REPORT_PRESETS], ...rest];
}
