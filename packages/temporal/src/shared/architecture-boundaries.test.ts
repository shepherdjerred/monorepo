import { describeArchitectureBoundaries } from "@shepherdjerred/architecture/testing";
import architecture from "#architecture";
import { layers } from "#architecture/layers.ts";

describeArchitectureBoundaries({
  packageRoot: import.meta.dir.replace(/\/src\/shared$/u, ""),
  architecture,
  layers,
  layerSource: { includeModules: true, ignore: ["generated"] },
});
