import { describe, expect, test } from "vitest";
import {
  SCOUT_SUPPORT_INBOX_EPOCH,
  SCOUT_SUPPORT_INBOX_EPOCH_KEY,
  SCOUT_SUPPORT_INBOX_EPOCH_POINTER,
} from "@shepherdjerred/ops-model/static-release-targets.ts";
import {
  PipelineRevisionSchema,
  VersionSetRevisionSchema,
} from "#shared/contract.ts";
import { RecipeDefinitionSchema } from "#shared/model/recipe-contract.ts";
import { validateScoutSiteSelection } from "./scout-site-policy.ts";

const ordinaryConfiguration = { content: {}, forwardOnly: [] };
const retirementConfiguration = {
  content: { [SCOUT_SUPPORT_INBOX_EPOCH_KEY]: SCOUT_SUPPORT_INBOX_EPOCH },
  forwardOnly: [SCOUT_SUPPORT_INBOX_EPOCH_POINTER],
};
const retiredArchive = "scout-frontend-support-inbox-v1";
const imageComponent = "image:scout-for-lol";
const compatibleDigest = `sha256:${"b".repeat(64)}`;
const oldDigest = `sha256:${"c".repeat(64)}`;
const scoutProdRecipe = PipelineRevisionSchema.pick({ definition: true }).parse(
  await Bun.file(
    new URL(
      "../../registrations/v2/scout-for-lol/prod/recipe.json",
      import.meta.url,
    ),
  ).json(),
).definition;

/** One service's selection holding only its own site archive. */
function siteSelection(serviceId: string, site: string) {
  return VersionSetRevisionSchema.parse({
    id: `${serviceId}/set`,
    serviceId,
    revision: 1,
    baseRevisionId: null,
    lineage: "0".repeat(64),
    orderKey: null,
    createdAt: "2026-10-23T00:00:00.000Z",
    components: {
      [`archive:${site}`]: {
        id: `archive/${site}`,
        component: `archive:${site}`,
        kind: "archive",
        uri: `s3://delivery-artifacts/sites/${site}/${"a".repeat(64)}.tar`,
        digest: `sha256:${"a".repeat(64)}`,
        version: "1",
        serviceId,
        buildId: "build/1",
        sourceRevision: "a".repeat(40),
        createdAt: "2026-10-23T00:00:00.000Z",
      },
    },
  });
}

/** A standalone site recipe, as the catalog declares an ordinary site. */
function siteRecipe(site: string) {
  return RecipeDefinitionSchema.parse({
    kind: "static-site",
    archiveComponent: `archive:${site}`,
    bucket: site,
    verification: { url: `https://${site}.example/`, expectedStatus: 200 },
  });
}

function combinedScoutRecipe(site: string) {
  const recipe = scoutProdRecipe;
  if (recipe.kind !== "kubernetes-application")
    throw new Error("Expected the Scout production application recipe");
  return RecipeDefinitionSchema.parse({
    ...recipe,
    steps: recipe.steps.map((step) =>
      step.kind === "static-site"
        ? {
            ...step,
            policy: { ...step.policy, archiveComponent: `archive:${site}` },
          }
        : step,
    ),
  });
}

function combinedScoutSelection(
  site: string,
  imageDigest: string,
  requiredDigest: string,
) {
  const selection = siteSelection("scout-for-lol", site);
  const component = `archive:${site}`;
  const archive = selection.components[component];
  if (archive === undefined) throw new Error("Expected the Scout archive");
  return VersionSetRevisionSchema.parse({
    ...selection,
    components: {
      [component]: {
        ...archive,
        requires: { [imageComponent]: requiredDigest },
      },
      [imageComponent]: {
        ...archive,
        id: "image/scout",
        component: imageComponent,
        kind: "image",
        uri: `example.com/scout@${imageDigest}`,
        digest: imageDigest,
      },
    },
  });
}

describe("Scout site selection", () => {
  test("an ordinary standalone site needs no Scout backend image", () => {
    expect(() =>
      validateScoutSiteSelection(
        siteRecipe("sjer-red"),
        siteSelection("sjer-red", "sjer-red"),
        ordinaryConfiguration,
      ),
    ).not.toThrow();
  });

  test("Scout's frontend never activates as a standalone site", () => {
    expect(() =>
      validateScoutSiteSelection(
        siteRecipe("scout-frontend"),
        siteSelection("scout-for-lol", "scout-frontend"),
        ordinaryConfiguration,
      ),
    ).toThrow(/combined backend release lock/u);
  });

  test("preserves an ordinary combined Scout release before retirement", () => {
    expect(() =>
      validateScoutSiteSelection(
        combinedScoutRecipe("scout-frontend"),
        combinedScoutSelection("scout-frontend", oldDigest, oldDigest),
        ordinaryConfiguration,
      ),
    ).not.toThrow();
  });

  test("refuses a configuration-only rebind onto an older Scout recipe", () => {
    expect(() =>
      validateScoutSiteSelection(
        combinedScoutRecipe("scout-frontend"),
        combinedScoutSelection("scout-frontend", oldDigest, oldDigest),
        retirementConfiguration,
      ),
    ).toThrow(
      /forward-only schema epoch and matching frontend archive recipe/u,
    );
  });

  test.each([
    ordinaryConfiguration,
    { ...retirementConfiguration, forwardOnly: [] },
    {
      ...retirementConfiguration,
      content: { [SCOUT_SUPPORT_INBOX_EPOCH_KEY]: "2" },
    },
  ])(
    "requires the supported forward-only epoch with its Scout archive",
    (configuration) => {
      expect(() =>
        validateScoutSiteSelection(
          combinedScoutRecipe(retiredArchive),
          combinedScoutSelection(
            retiredArchive,
            compatibleDigest,
            compatibleDigest,
          ),
          configuration,
        ),
      ).toThrow(
        /forward-only schema epoch and matching frontend archive recipe/u,
      );
    },
  );

  test("refuses a beta retirement archive in the production recipe", () => {
    const betaArchive = "scout-frontend-beta-support-inbox-v1";
    expect(() =>
      validateScoutSiteSelection(
        combinedScoutRecipe(betaArchive),
        combinedScoutSelection(betaArchive, compatibleDigest, compatibleDigest),
        retirementConfiguration,
      ),
    ).toThrow(
      /forward-only schema epoch and matching frontend archive recipe/u,
    );
  });

  test.each([
    combinedScoutSelection("scout-frontend", oldDigest, oldDigest),
    combinedScoutSelection(retiredArchive, oldDigest, compatibleDigest),
  ])(
    "refuses an old or mixed artifact set through the retirement recipe",
    (selection) => {
      expect(() =>
        validateScoutSiteSelection(
          combinedScoutRecipe(retiredArchive),
          selection,
          retirementConfiguration,
        ),
      ).toThrow(/exact selected backend image digest/u);
    },
  );

  test("accepts the retirement epoch with its exact qualified backend and archive", () => {
    expect(() =>
      validateScoutSiteSelection(
        combinedScoutRecipe(retiredArchive),
        combinedScoutSelection(
          retiredArchive,
          compatibleDigest,
          compatibleDigest,
        ),
        retirementConfiguration,
      ),
    ).not.toThrow();
  });
});
