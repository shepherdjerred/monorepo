import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { CatalogDocumentSchema } from "@shepherdjerred/delivery/model-contract";
import { parseCatalog } from "@shepherdjerred/ops-model/catalog.ts";
import { parseCatalogDocument } from "@shepherdjerred/ops-model/catalog-document.ts";
import {
  CatalogCoreSchema,
  type CatalogCore,
} from "@shepherdjerred/ops-model/delivery-catalog/core.ts";
import { readCatalogRevisions } from "@shepherdjerred/ops-model/delivery-catalog/files.ts";
import { serviceCatalogView } from "../../../packages/ops-model/src/delivery-catalog/ops-view.ts";
import {
  CATALOG,
  RECIPE_ROOT,
  REPOSITORY_ROOT,
  type Finding,
} from "./inputs.ts";

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function parseCore(
  root: string,
  add: (item: string) => void,
): Promise<CatalogCore | undefined> {
  let rawCore: unknown;
  try {
    rawCore = JSON.parse(await Bun.file(path.join(root, CATALOG)).text());
  } catch (error) {
    add(`${CATALOG}: invalid JSON (${formatError(error)})`);
    return undefined;
  }
  const coreResult = CatalogCoreSchema.safeParse(rawCore);
  if (!coreResult.success) {
    for (const issue of coreResult.error.issues.slice(0, 10)) {
      add(`${CATALOG}: ${issue.path.join(".") || "(root)"}: ${issue.message}`);
    }
    return undefined;
  }
  return coreResult.data;
}

function validateAssembledDocument(
  assembled: unknown,
  add: (item: string) => void,
): void {
  try {
    parseCatalogDocument(assembled);
  } catch (error) {
    if (error instanceof z.ZodError) {
      for (const issue of error.issues.slice(0, 10)) {
        add(
          `catalog-document: ${issue.path.join(".") || "(root)"}: ${issue.message}`,
        );
      }
    } else {
      add(`catalog-document: ${formatError(error)}`);
    }
  }
  const deliveryDocument = CatalogDocumentSchema.safeParse(assembled);
  if (!deliveryDocument.success) {
    for (const issue of deliveryDocument.error.issues.slice(0, 10)) {
      add(
        `delivery-catalog: ${issue.path.join(".") || "(root)"}: ${issue.message}`,
      );
    }
  }
}

async function validateServicesJsonSync(
  root: string,
  core: CatalogCore,
  add: (item: string) => void,
): Promise<void> {
  const servicesFile = Bun.file(
    path.join(root, "packages/ops-model/services.json"),
  );
  if (!(await servicesFile.exists())) return;
  try {
    const rawServices: unknown = JSON.parse(await servicesFile.text());
    const { $schema: _schema, ...committed } = parseCatalog(rawServices);
    if (!isDeepStrictEqual(serviceCatalogView(core), committed)) {
      add(
        "packages/ops-model/services.json is out of sync with catalog-document.json; run `bun run --cwd packages/ops-model generate:services`",
      );
    }
  } catch (error) {
    add(`packages/ops-model/services.json: ${formatError(error)}`);
  }
}

/**
 * Validates the full Delivery catalog document against `registrations/v2`,
 * including recipe/configuration completeness & schema, edge acyclicity,
 * component declarations (`P3`), unique target instance ownership (`T6`),
 * runner component declarations (`A5`), and `services.json` derivation parity.
 */
export async function catalogDocumentFindings(
  root: string = REPOSITORY_ROOT,
): Promise<Finding[]> {
  const findings: Finding[] = [];
  const add = (item: string) => {
    findings.push({ subject: "catalog", item });
  };
  const core = await parseCore(root, add);
  if (core === undefined) return findings;

  let revisions: Awaited<ReturnType<typeof readCatalogRevisions>>;
  try {
    revisions = await readCatalogRevisions(
      pathToFileURL(`${path.join(root, RECIPE_ROOT)}/`),
      core,
    );
  } catch (error) {
    add(formatError(error));
    return findings;
  }

  validateAssembledDocument({ ...core, ...revisions }, add);
  await validateServicesJsonSync(root, core, add);
  return findings;
}
