import { agentsClientModule } from "../modules/agents/client.tsx";
import { browsersClientModule } from "../modules/browser/client.tsx";
import { experimentsClientModule } from "../modules/experiments/client.tsx";
import { incidentsClientModule } from "../modules/incidents/client.tsx";
import { llmClientModule } from "../modules/llm/client.tsx";
import { mergeClientModule } from "../modules/merge/client.tsx";
import { securityClientModule } from "../modules/security/client.tsx";
import { trackerClientModule } from "../modules/tracker/client.tsx";
import { coreModule } from "./core-module.ts";
import { resolveModules } from "./platform/module.ts";

/**
 * Canonical 5-group Hub sidebar order (SJ-351 / Concept A v2).
 */
export const HUB_NAV_GROUP_ORDER = [
  "Overview",
  "Operations",
  "Engineering",
  "AI & Agents",
  "Security & Storm",
] as const;

/**
 * The client composition root: every module the app serves, in navigation
 * order. Adding a module means adding it here and, for its server half, in
 * `src/server/modules.ts`.
 */
export function createClientRegistry(experimentsEnabled: boolean) {
  return resolveModules(
    experimentsEnabled
      ? [
          coreModule,
          trackerClientModule,
          incidentsClientModule,
          mergeClientModule,
          agentsClientModule,
          browsersClientModule,
          llmClientModule,
          securityClientModule,
          experimentsClientModule,
        ]
      : [
          coreModule,
          trackerClientModule,
          incidentsClientModule,
          mergeClientModule,
          agentsClientModule,
          browsersClientModule,
          llmClientModule,
          securityClientModule,
        ],
    { groupOrder: HUB_NAV_GROUP_ORDER },
  );
}

/** Whether the Experiments service is configured; Hub serves its pages only then. */
export const experimentsEnabled =
  typeof document !== "undefined" &&
  document.querySelector('meta[name="hub-experiments"][content="enabled"]') !==
    null;
export const registry = createClientRegistry(experimentsEnabled);
