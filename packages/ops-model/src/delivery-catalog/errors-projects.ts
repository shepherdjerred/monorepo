import { CATALOG_CORE, type CatalogCore } from "./core.ts";

/**
 * Errors projects that only software on people's own devices reports to. The
 * catalog puts them on the service of the server they talk to, whose pod logs
 * do not hold their errors.
 *
 * This is a list here, not a catalog field, because a deployed Delivery refuses
 * a `catalog-document.json` with a key its own build does not know.
 */
export const CLIENT_ONLY_ERRORS_PROJECTS: ReadonlySet<string> = new Set([
  "scout-desktop-client",
  "tasknotes-app",
]);

/**
 * The namespaces whose logs belong to an Errors project: all of those of the
 * catalog service that declares it, because an issue does not say which
 * environment it came from, but not those of the ops group around that
 * service. Empty when nothing in the cluster reports to it: a client-only
 * project, a static site, or a project no service declares.
 */
export function errorsProjectNamespaces(
  slug: string,
  catalog: CatalogCore = CATALOG_CORE,
): readonly string[] {
  if (CLIENT_ONLY_ERRORS_PROJECTS.has(slug)) return [];
  const owner = catalog.services.find(
    (service) => service.ops?.bugsinkProjects.includes(slug) === true,
  );
  return owner?.ops?.namespaces ?? [];
}
