import { defineArchitecture } from "@shepherdjerred/architecture";
import { entrypoints } from "./architecture/entrypoints.ts";
import { foundations } from "./architecture/foundations.ts";
import { layouts } from "./architecture/layouts.ts";

/**
 * `@scout-for-lol/report` renders report images from Satori JSX. It sits below
 * the backend: it takes match and report data in and returns SVG and PNG out.
 *
 * From the bottom up:
 *
 * - `foundations`: cached game pictures, `html/shared/` and the worker thread
 *   that turns an SVG into a PNG. None of them knows a layout.
 * - `layouts`: one directory per image. They share only the foundations, so
 *   changing one cannot move another. `html/index.tsx` chooses among the three
 *   reports of a completed match and knows no other layout.
 * - `entrypoints`: the package barrel, the browser entry and the worker.
 *
 * Each rule lists what its layer may import, so a new directory is forbidden
 * until a rule allows it. The fixtures in `architecture-fixtures/<group>/`
 * prove that each rule in that group can fail.
 *
 * Not expressible here: "render must not import the backend". The cruise is
 * scoped to this package's own tree (`includeOnly`), so a cross-package edge is
 * invisible to it, and the package does not declare the backend as a
 * dependency. `oxlint.config.ts` in the Scout root forbids the import instead.
 *
 * `src/dataDragon/` holds only snapshot tests of the static data. The weekly
 * Data Dragon job names that path, and a camelCase name cannot be a layer.
 */
export const ruleGroups = { entrypoints, foundations, layouts };

export default defineArchitecture({
  boundaries: Object.values(ruleGroups).flatMap((group) => group.boundaries),
  owners: entrypoints.owners,
});
