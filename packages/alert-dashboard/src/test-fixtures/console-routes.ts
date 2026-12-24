import { readFile } from "node:fs/promises";

/**
 * Where each console declares the routes Hub links to. The files are Turbo
 * inputs of this package's tests (turbo.json), so moving a route reruns them.
 */
const ROUTE_SOURCES = {
  tracker: {
    file: "tracker/src/client/router.tsx",
    declaration: /\broute\(\s*"(?<path>[^"]+)"/gu,
  },
  delivery: {
    file: "delivery/src/client/routes/service.tsx",
    declaration: /\bpath:\s*"(?<path>\/[^"]*)"/gu,
  },
} as const;

/**
 * The route a console really declares for `href`, or null when it has none.
 * Parameter names are dropped (`/issues/$`), so renaming one changes nothing.
 */
export async function declaredRouteFor(
  consoleId: keyof typeof ROUTE_SOURCES,
  href: string,
): Promise<string | null> {
  const { file, declaration } = ROUTE_SOURCES[consoleId];
  const source = await readFile(
    new URL(`../../../${file}`, import.meta.url),
    "utf8",
  );
  const segments = new URL(href).pathname.split("/");
  const declarations = [...source.matchAll(declaration)];
  if (declarations.length === 0) {
    throw new Error(`No route declarations found in packages/${file}.`);
  }
  for (const match of declarations) {
    const path = match.groups?.["path"] ?? "";
    const pattern = path.split("/");
    if (
      pattern.length === segments.length &&
      pattern.every(
        (part, index) => part.startsWith("$") || part === segments[index],
      )
    ) {
      return path.replaceAll(/\$\w+/gu, "$");
    }
  }
  return null;
}
