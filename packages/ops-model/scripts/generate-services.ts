import { fileURLToPath } from "node:url";
import { format } from "oxfmt";
import { CATALOG_CORE } from "@shepherdjerred/ops-model/delivery-catalog/core.ts";
import { renderServicesDocument } from "@shepherdjerred/ops-model/delivery-catalog/ops-view.ts";

const servicesPath = fileURLToPath(
  new URL("../services.json", import.meta.url),
);
const derived = renderServicesDocument(CATALOG_CORE);
const formatted = await format(servicesPath, JSON.stringify(derived), {
  printWidth: 80,
  sortPackageJson: false,
});
if (formatted.errors.length > 0) {
  throw new Error(
    `oxfmt failed for ${servicesPath}: ${formatted.errors.map((error) => error.message).join("; ")}`,
  );
}

const checkOnly = process.argv.includes("--check");
if (checkOnly) {
  const existing = await Bun.file(servicesPath).text();
  if (existing !== formatted.code) {
    process.stderr.write(
      "packages/ops-model/services.json is out of sync with catalog-document.json. Run `bun run --cwd packages/ops-model generate:services`.\n",
    );
    process.exit(1);
  }
  process.stdout.write("packages/ops-model/services.json is up to date.\n");
} else {
  await Bun.write(servicesPath, formatted.code);
  process.stdout.write(`Wrote ${servicesPath}\n`);
}
