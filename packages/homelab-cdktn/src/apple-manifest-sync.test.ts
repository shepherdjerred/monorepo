/**
 * Both-sides consistency gate for Apple infrastructure as code:
 * parses every first-party Apple package's XcodeGen `project.yml`, `Info.plist`,
 * `*.entitlements`, and desktop packaging manifests plus
 * `packages/homelab/src/platform-model.json`, and fails CI if any Bundle ID,
 * Team ID, App Group, iCloud container, capability entitlement, Xcode Cloud
 * workflow path/scheme, or Xcode Cloud webhook hostname disagrees with
 * `packages/homelab/src/apple-apps.json`.
 */
import { stat } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { APPLE_APPS } from "homelab/src/apple-apps.ts";
import { platformModel } from "homelab/src/platform-model.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");

const XcodeGenTargetSchema = z.looseObject({
  type: z.string(),
  platform: z.string().optional(),
  settings: z
    .looseObject({
      base: z
        .looseObject({
          PRODUCT_BUNDLE_IDENTIFIER: z.string().optional(),
          CODE_SIGN_ENTITLEMENTS: z.string().optional(),
          DEVELOPMENT_TEAM: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
  entitlements: z
    .looseObject({
      path: z.string().optional(),
      properties: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
});

const XcodeGenProjectSchema = z.looseObject({
  settings: z
    .looseObject({
      base: z
        .looseObject({
          DEVELOPMENT_TEAM: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
  targets: z.record(z.string(), XcodeGenTargetSchema),
  schemes: z.record(z.string(), z.unknown()).optional(),
});

const DesktopPackagingSchema = z.looseObject({
  identifier: z.string().min(1),
});

const WorkflowPayloadSchema = z.looseObject({
  containerFilePath: z.string().min(1).optional(),
  actions: z
    .array(
      z.looseObject({
        scheme: z.string().min(1).optional(),
      }),
    )
    .optional(),
});

type DiscoveredTarget = {
  package: string;
  target: string;
  identifier: string;
  appGroups: string[];
  icloudContainers: string[];
  capabilities: string[];
};

const SHIPPED_TARGET_TYPES = new Set([
  "application",
  "app-extension",
  "application.watchapp2",
]);

function escapePlistKey(key: string): string {
  return key.replaceAll(".", String.raw`\.`);
}

function extractPlistStringArray(xml: string, key: string): string[] {
  const keyPattern = new RegExp(
    `<key>${escapePlistKey(key)}</key>\\s*<array>([\\s\\S]*?)</array>`,
    "u",
  );
  const block = keyPattern.exec(xml)?.[1];
  if (block === undefined) return [];
  return [...block.matchAll(/<string>([^<]+)<\/string>/gu)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1].trim()],
  );
}

function hasPlistTrueKey(xml: string, key: string): boolean {
  const pattern = new RegExp(
    `<key>${escapePlistKey(key)}</key>\\s*<true\\s*/>`,
    "u",
  );
  return pattern.test(xml);
}

function extractPlistStringValue(xml: string, key: string): string | undefined {
  const pattern = new RegExp(
    `<key>${escapePlistKey(key)}</key>\\s*<string>([^<]+)</string>`,
    "u",
  );
  return pattern.exec(xml)?.[1]?.trim();
}

async function readEntitlementsCapabilities(entitlementsPath: string): Promise<{
  appGroups: string[];
  icloudContainers: string[];
  capabilities: string[];
}> {
  const xml = await Bun.file(entitlementsPath).text();
  const appGroups = extractPlistStringArray(
    xml,
    "com.apple.security.application-groups",
  );
  const icloudContainers = extractPlistStringArray(
    xml,
    "com.apple.developer.icloud-container-identifiers",
  );
  const capabilities = [
    ...(appGroups.length > 0 ? ["APP_GROUPS"] : []),
    ...(icloudContainers.length > 0 ? ["ICLOUD"] : []),
    ...(hasPlistTrueKey(xml, "com.apple.developer.homekit") ? ["HOMEKIT"] : []),
    ...(extractPlistStringValue(xml, "aps-environment") === undefined
      ? []
      : ["PUSH_NOTIFICATIONS"]),
  ];
  return { appGroups, icloudContainers, capabilities };
}

async function discoverXcodeGenTargets(
  packagePath: string,
  specRelativePath: string,
): Promise<{ teamId?: string; targets: DiscoveredTarget[] }> {
  const specPath = path.join(REPO_ROOT, packagePath, specRelativePath);
  const specDir = path.dirname(specPath);
  const parsed = XcodeGenProjectSchema.parse(
    Bun.YAML.parse(await Bun.file(specPath).text()),
  );

  const targets: DiscoveredTarget[] = [];
  for (const [targetName, target] of Object.entries(parsed.targets)) {
    if (!SHIPPED_TARGET_TYPES.has(target.type)) continue;
    const identifier = target.settings?.base?.PRODUCT_BUNDLE_IDENTIFIER;
    if (identifier === undefined || identifier === "") {
      throw new Error(
        `${packagePath}/${specRelativePath} target ${targetName} lacks PRODUCT_BUNDLE_IDENTIFIER`,
      );
    }

    const entitlementsRel = target.settings?.base?.CODE_SIGN_ENTITLEMENTS;
    const fromFile =
      entitlementsRel !== undefined && entitlementsRel !== ""
        ? await readEntitlementsCapabilities(
            path.join(specDir, entitlementsRel),
          )
        : { appGroups: [], icloudContainers: [], capabilities: [] };
    const inlineCaps =
      target.entitlements?.properties?.["com.apple.developer.homekit"] === true
        ? ["HOMEKIT"]
        : [];

    targets.push({
      package: packagePath,
      target: targetName,
      identifier,
      appGroups: [...new Set(fromFile.appGroups)].toSorted(),
      icloudContainers: [...new Set(fromFile.icloudContainers)].toSorted(),
      capabilities: [
        ...new Set([...fromFile.capabilities, ...inlineCaps]),
      ].toSorted(),
    });
  }

  return {
    ...(parsed.settings?.base?.DEVELOPMENT_TEAM === undefined
      ? {}
      : { teamId: parsed.settings.base.DEVELOPMENT_TEAM }),
    targets,
  };
}

async function discoverScoutDesktopTargets(): Promise<DiscoveredTarget[]> {
  const packagePath = "packages/scout-for-lol/packages/desktop";
  const channels: readonly (readonly [string, string])[] = [
    ["ScoutDesktopStable", "packaging/stable.json"],
    ["ScoutDesktopBeta", "packaging/beta.json"],
  ];
  const targets: DiscoveredTarget[] = [];
  for (const [target, relPath] of channels) {
    const parsed = DesktopPackagingSchema.parse(
      await Bun.file(path.join(REPO_ROOT, packagePath, relPath)).json(),
    );
    targets.push({
      package: packagePath,
      target,
      identifier: parsed.identifier,
      appGroups: [],
      icloudContainers: [],
      capabilities: [],
    });
  }
  return targets;
}

describe("Apple manifest cross-repo sync", () => {
  test("every shipped target Bundle ID, App Group, iCloud container, and capability matches apple-apps.json", async () => {
    const discovered: DiscoveredTarget[] = [];

    const xcodegenApps: readonly (readonly [string, string])[] = [
      ["packages/tasks-for-obsidian", "ios/project.yml"],
      ["packages/tasknotes-macos", "project.yml"],
      ["packages/hkctl", "project.yml"],
      ["packages/iris-ios", "project.yml"],
    ];

    for (const [pkg, spec] of xcodegenApps) {
      const result = await discoverXcodeGenTargets(pkg, spec);
      if (result.teamId !== undefined && result.teamId !== "") {
        expect(result.teamId, `${pkg}/${spec} DEVELOPMENT_TEAM`).toBe(
          APPLE_APPS.teamId,
        );
      }
      discovered.push(...result.targets);
    }

    const vitalsPlist = await Bun.file(
      path.join(
        REPO_ROOT,
        "packages/macos-machine-vitals/Resources/Info.plist",
      ),
    ).text();
    const vitalsBundleId = extractPlistStringValue(
      vitalsPlist,
      "CFBundleIdentifier",
    );
    expect(vitalsBundleId).toBeDefined();
    if (vitalsBundleId !== undefined) {
      discovered.push({
        package: "packages/macos-machine-vitals",
        target: "MachineVitals",
        identifier: vitalsBundleId,
        appGroups: [],
        icloudContainers: [],
        capabilities: [],
      });
    }

    discovered.push(...(await discoverScoutDesktopTargets()));

    const declaredByIdentifier = new Map(
      APPLE_APPS.bundleIds.map((entry) => [entry.identifier, entry]),
    );
    expect(discovered.map((t) => t.identifier).toSorted()).toEqual(
      [...declaredByIdentifier.keys()].toSorted(),
    );

    for (const actual of discovered) {
      const declared = declaredByIdentifier.get(actual.identifier);
      expect(declared, actual.identifier).toBeDefined();
      if (declared === undefined) continue;

      expect(declared.package, actual.identifier).toBe(actual.package);
      expect(declared.target, actual.identifier).toBe(actual.target);
      expect([...declared.appGroups].toSorted(), actual.identifier).toEqual(
        actual.appGroups,
      );
      expect(
        [...declared.icloudContainers].toSorted(),
        actual.identifier,
      ).toEqual(actual.icloudContainers);

      const declaredCaps = new Set(declared.capabilities.map((c) => c.type));
      expect(declaredCaps.has("PUSH_NOTIFICATIONS"), actual.identifier).toBe(
        actual.capabilities.includes("PUSH_NOTIFICATIONS"),
      );
      for (const requiredCap of actual.capabilities) {
        expect(
          declaredCaps.has(requiredCap),
          `${actual.identifier} missing capability ${requiredCap}`,
        ).toBe(true);
      }
    }
  });

  test("every Xcode Cloud workflow containerFilePath and action scheme exists in the repository", async () => {
    const workflows = APPLE_APPS.apps.flatMap(
      (app) => app.xcodeCloud?.workflows ?? [],
    );
    expect(workflows.length).toBeGreaterThan(0);

    for (const workflow of workflows) {
      const parsed = WorkflowPayloadSchema.parse(workflow.payload);
      expect(
        parsed.containerFilePath,
        `workflow ${workflow.key} containerFilePath`,
      ).toBeDefined();
      if (parsed.containerFilePath === undefined) continue;
      const container = path.join(REPO_ROOT, parsed.containerFilePath);
      const containerStat = await stat(container);
      expect(
        containerStat.isDirectory(),
        `${parsed.containerFilePath} must exist as a workspace/project directory`,
      ).toBe(true);
      const projectSpec = XcodeGenProjectSchema.parse(
        Bun.YAML.parse(
          await Bun.file(
            path.join(path.dirname(container), "project.yml"),
          ).text(),
        ),
      );
      const validSchemes = new Set([
        ...Object.keys(projectSpec.targets),
        ...Object.keys(projectSpec.schemes ?? {}),
      ]);

      for (const action of parsed.actions ?? []) {
        if (action.scheme !== undefined) {
          expect(
            validSchemes.has(action.scheme),
            `workflow ${workflow.key} references unknown scheme ${action.scheme}`,
          ).toBe(true);
        }
      }
    }
  });

  test("every Xcode Cloud webhook hostname in apple-apps.json is declared in platform-model.json", () => {
    const publicHostnames = new Set(
      platformModel.publicHostnames.map((entry) => entry.hostname),
    );
    for (const app of APPLE_APPS.apps) {
      const hostname = app.xcodeCloud?.webhookHostname;
      if (hostname !== undefined) {
        expect(
          publicHostnames.has(hostname),
          `Xcode Cloud webhook hostname ${hostname} must be declared in packages/homelab/src/platform-model.json`,
        ).toBe(true);
      }
    }
  });
});
