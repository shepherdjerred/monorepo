import { describe, expect, test } from "vitest";
import { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import { loadPlatformSurfaces } from "@shepherdjerred/ops-model/surfaces/platform-surfaces-schema.ts";
import { CANONICAL_PROJECTS } from "./seed-projects.ts";

describe("canonical Errors projects", () => {
  test("every project has an owner in the service catalog", () => {
    const services = new ServiceIndex();
    const unowned = CANONICAL_PROJECTS.map(({ slug }) => slug).filter(
      (slug) => services.byBugsinkProject(slug) === undefined,
    );
    expect(unowned).toEqual([]);
  });

  test("every console that names a project carries that project's id and key", () => {
    const consoles = loadPlatformSurfaces().operatorConsoles;
    const declared = consoles.flatMap(
      ({ id, errorsProjectSlug: slug, errorsProject }) =>
        slug === null
          ? []
          : [
              {
                console: id,
                id: errorsProject?.id,
                publicKey: errorsProject?.keyParts.join(""),
              },
            ],
    );
    const canonical = consoles.flatMap(({ id, errorsProjectSlug: slug }) => {
      if (slug === null) return [];
      const project = CANONICAL_PROJECTS.find((entry) => entry.slug === slug);
      return [{ console: id, id: project?.id, publicKey: project?.publicKey }];
    });
    expect(declared).toEqual(canonical);
    expect(declared.every(({ id }) => id !== undefined)).toBe(true);
  });
});
