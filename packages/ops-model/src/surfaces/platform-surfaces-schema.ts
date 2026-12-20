import { z } from "zod";
import platformSurfacesJson from "./platform-surfaces.json" with { type: "json" };

export const PlatformIconKeySchema = z.enum([
  "activity",
  "alert-octagon",
  "bar-chart-3",
  "beaker",
  "bell-ring",
  "bot",
  "chart-line",
  "clapperboard",
  "cpu",
  "flag",
  "flask-conical",
  "git-branch",
  "hammer",
  "hard-drive",
  "house",
  "layout-grid",
  "link",
  "list-todo",
  "mail",
  "notebook-pen",
  "package",
  "presentation",
  "refresh-cw",
  "rocket",
  "rss",
  "shield",
  "workflow",
]);

export type PlatformIconKey = z.infer<typeof PlatformIconKeySchema>;

export const HubModuleIdSchema = z.enum([
  "core",
  "merge",
  "incidents",
  "traces",
  "agents",
  "brim",
  "security",
  "experiments",
]);
export type HubModuleId = z.infer<typeof HubModuleIdSchema>;

export const OperatorConsoleIdSchema = z.enum([
  "hub",
  "tracker",
  "delivery",
  "errors",
  "flags",
  "analytics",
  "artifacts",
  "test-engine",
  "mail",
  "feeds",
  "golink",
  "charts",
  "ci-cache",
  "agents",
  "experiments",
]);
export type OperatorConsoleId = z.infer<typeof OperatorConsoleIdSchema>;

export const PersonalAppIdSchema = z.enum(["media", "tasknotes"]);
export type PersonalAppId = z.infer<typeof PersonalAppIdSchema>;

export const ExternalToolIdSchema = z.enum([
  "grafana",
  "argocd",
  "temporal",
  "woodpecker",
  "prometheus",
  "alertmanager",
  "homeassistant",
  "github",
]);
export type ExternalToolId = z.infer<typeof ExternalToolIdSchema>;

const RawPlatformSurfacesSchema = z.object({
  hubModules: z.array(
    z.object({
      id: HubModuleIdSchema,
      label: z.string(),
      path: z.string(),
      icon: PlatformIconKeySchema,
    }),
  ),
  operatorConsoles: z.array(
    z.object({
      id: OperatorConsoleIdSchema,
      label: z.string(),
      mark: z.string(),
      icon: PlatformIconKeySchema,
      serviceId: z.string(),
      host: z.url(),
      primaryRail: z.boolean(),
      hasStandaloneConsole: z.boolean(),
      errorsProjectSlug: z.string().nullable(),
      errorsProject: z
        .object({
          id: z.number().int().positive(),
          keyParts: z.tuple([z.string(), z.string()]),
        })
        .nullable(),
    }),
  ),
  personalApps: z.array(
    z.object({
      id: PersonalAppIdSchema,
      label: z.string(),
      mark: z.string(),
      icon: PlatformIconKeySchema,
      serviceId: z.string(),
      host: z.url(),
    }),
  ),
  externalTools: z.array(
    z.object({
      id: ExternalToolIdSchema,
      label: z.string(),
      icon: PlatformIconKeySchema,
      host: z.url(),
    }),
  ),
});

export type RawPlatformSurfaces = z.infer<typeof RawPlatformSurfacesSchema>;

export function loadPlatformSurfaces(): RawPlatformSurfaces {
  return RawPlatformSurfacesSchema.parse(platformSurfacesJson);
}
