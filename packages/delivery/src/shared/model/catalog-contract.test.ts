import { describe, expect, test } from "vitest";
import {
  CatalogDocumentSchema,
  catalogRevision,
  serviceLineage,
} from "./catalog-contract.ts";
import { canonicalJson } from "./contract.ts";
import { catalogDocument as document } from "#testing/catalog-fixture.ts";

function issues(value: unknown): string {
  const result = CatalogDocumentSchema.safeParse(value);
  return result.success
    ? ""
    : result.error.issues.map((issue) => issue.message).join("\n");
}

type Document = Awaited<ReturnType<typeof document>>;
type ApplicationRecipe = Extract<
  Document["recipes"][number]["definition"],
  { kind: "kubernetes-application" }
>;
function withApplicationRecipe(
  base: Document,
  id: string,
  change: (definition: ApplicationRecipe) => ApplicationRecipe,
): Document {
  return {
    ...base,
    recipes: base.recipes.map((recipe) => {
      if (recipe.id !== id) return recipe;
      if (recipe.definition.kind !== "kubernetes-application")
        throw new Error(`${id} is not a kubernetes-application recipe`);
      return { ...recipe, definition: change(recipe.definition) };
    }),
  };
}

describe("CatalogDocumentSchema", () => {
  test("accepts recipes converted from the reviewed registrations", async () => {
    const parsed = CatalogDocumentSchema.parse(await document());
    expect(parsed.recipes.map((recipe) => recipe.definition.kind)).toEqual([
      "kubernetes-application",
      "kubernetes-application",
      "kubernetes-application",
      "static-site",
    ]);
  });

  test("refuses two environments naming one target instance (T6)", async () => {
    const base = await document();
    expect(
      issues({
        ...base,
        environments: base.environments.map((environment) =>
          environment.id === "arcade/beta"
            ? { ...environment, recipeRevisionId: "arcade/3" }
            : environment,
        ),
      }),
    ).toMatch(
      /Instance application:arcade is named by both arcade\/beta and arcade\/prod \(T6\)/u,
    );
  });

  test("refuses a recipe that binds a component its service does not declare (P3)", async () => {
    const base = await document();
    expect(
      issues({
        ...base,
        services: base.services.map((service) =>
          service.id === "arcade"
            ? { ...service, components: [service.components[0]] }
            : service,
        ),
      }),
    ).toMatch(/binds chart:arcade, which arcade does not declare \(P3\)/u);
  });

  test("refuses a runner reference the catalog does not declare (A5)", async () => {
    const base = await document();
    expect(
      issues({
        ...base,
        services: base.services.map((service) =>
          service.id === "ci" ? { ...service, components: [] } : service,
        ),
      }),
    ).toMatch(/runs on ci image:ci-base, which the catalog does not declare/u);
  });

  test("optional parameters cannot bypass a required component", async () => {
    const base = await document();
    const changed = withApplicationRecipe(base, "arcade/3", (definition) => ({
      ...definition,
      artifactParameters: Object.fromEntries(
        Object.entries(definition.artifactParameters).map(([key, value]) => [
          key,
          { ...value, optional: true as const },
        ]),
      ),
    }));
    expect(issues(changed)).toMatch(/must match the optional declaration/u);
  });

  test("refuses an AppProject without an owner or an edge to it (Z3)", async () => {
    const base = await document();
    const withProject = (project: string) =>
      withApplicationRecipe(base, "arcade/3", (definition) => ({
        ...definition,
        application: { ...definition.application, project },
      }));
    expect(issues(withProject("workloads"))).toMatch(
      /arcade\/prod names AppProject workloads, which no catalog service owns/u,
    );
    const owned = {
      ...withProject("workloads"),
      services: base.services.map((service) =>
        service.id === "delivery"
          ? { ...service, appProjects: ["workloads"] }
          : service,
      ),
    };
    // The fixture's arcade/prod -> delivery/prod edge orders it after the owner.
    expect(CatalogDocumentSchema.safeParse(owned).success).toBe(true);
    expect(
      issues({
        ...owned,
        edges: base.edges.filter((edge) => edge.dependent !== "arcade/prod"),
      }),
    ).toMatch(
      /arcade\/prod needs a prerequisite edge to an environment of delivery, which owns AppProject workloads/u,
    );
  });

  test("binds another environment's accepted image through a tracking reference component (A5)", async () => {
    const base = await document();
    const sandbox = withApplicationRecipe(
      base,
      "arcade-beta/1",
      (definition) => ({
        ...definition,
        artifactParameters: {
          ...definition.artifactParameters,
          "delivery.images.accepted": {
            component: "image:arcade-accepted",
            format: "reference",
          },
        },
      }),
    );
    expect(issues(sandbox)).toMatch(
      /binds image:arcade-accepted, which arcade does not declare \(P3\)/u,
    );
    const tracked = {
      ...sandbox,
      services: sandbox.services.map((service) =>
        service.id === "arcade"
          ? {
              ...service,
              components: [
                ...service.components,
                {
                  name: "image:arcade-accepted",
                  producer: "reference" as const,
                  source: {
                    service: "arcade",
                    component: "image:arcade",
                    mode: "tracking" as const,
                    environment: "arcade/prod",
                  },
                },
              ],
            }
          : service,
      ),
    };
    expect(issues(tracked)).toBe("");
  });

  test("keeps the ops-model graph rules: promotion tree and prerequisite DAG", async () => {
    const base = await document();
    expect(
      issues({
        ...base,
        edges: [
          ...base.edges,
          {
            dependent: "delivery/prod",
            prerequisite: "sjer-red/prod",
            rule: "any-accepted",
          },
        ],
      }),
    ).toMatch(/must form a DAG \(Z2\)/u);
    expect(
      issues({
        ...base,
        environments: base.environments.map((environment) =>
          environment.id === "arcade/prod"
            ? { ...environment, promotionSourceEnvironmentId: "delivery/prod" }
            : environment,
        ),
      }),
    ).toMatch(/must be another environment of arcade \(E6\)/u);
    expect(
      issues({
        ...base,
        environments: base.environments.map((environment) =>
          environment.id === "arcade/beta"
            ? { ...environment, promotionSourceEnvironmentId: "arcade/prod" }
            : environment,
        ),
      }),
    ).toMatch(/form a cycle/u);
  });
});

describe("catalogRevision", () => {
  test("is a sha256 over canonical JSON, stable under key order and sensitive to content", async () => {
    const base = await document();
    const parsed = CatalogDocumentSchema.parse(base);
    const revision = await catalogRevision(parsed);
    expect(revision).toMatch(/^sha256:[a-f0-9]{64}$/u);
    const reordered = CatalogDocumentSchema.parse({
      edges: [...base.edges].reverse().map((edge) => ({
        rule: edge.rule,
        prerequisite: edge.prerequisite,
        dependent: edge.dependent,
      })),
      configurations: base.configurations,
      recipes: base.recipes,
      environments: base.environments,
      services: base.services,
      groups: base.groups,
    });
    expect(await catalogRevision(reordered)).not.toBe(revision);
    const sameOrderDifferentKeys = CatalogDocumentSchema.parse({
      edges: base.edges.map((edge) => ({
        rule: edge.rule,
        prerequisite: edge.prerequisite,
        dependent: edge.dependent,
      })),
      configurations: base.configurations,
      recipes: base.recipes,
      environments: base.environments,
      services: base.services,
      groups: base.groups,
    });
    expect(await catalogRevision(sameOrderDifferentKeys)).toBe(revision);
    const changed = CatalogDocumentSchema.parse({
      ...base,
      configurations: base.configurations.map((configuration) =>
        configuration.id === "delivery/1"
          ? { ...configuration, content: { "postgres.major": "18" } }
          : configuration,
      ),
    });
    expect(await catalogRevision(changed)).not.toBe(revision);
  });

  test("canonical JSON sorts keys at every depth and drops undefined", () => {
    expect(canonicalJson({ b: [{ z: 1, a: undefined, m: 2 }], a: null })).toBe(
      '{"a":null,"b":[{"m":2,"z":1}]}',
    );
  });
});

describe("serviceLineage", () => {
  test("hashes the sorted component names so catalog order is presentational", async () => {
    const lineage = await serviceLineage(["image:arcade", "chart:arcade"]);
    expect(lineage).toBe(
      new Bun.CryptoHasher("sha256")
        .update("chart:arcade\nimage:arcade")
        .digest("hex"),
    );
    expect(await serviceLineage(["chart:arcade", "image:arcade"])).toBe(
      lineage,
    );
    expect(await serviceLineage(["chart:arcade"])).not.toBe(lineage);
  });
});
