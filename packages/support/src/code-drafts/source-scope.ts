import type { Product } from "@shepherdjerred/ops-model/support/contract.ts";

const productPaths = {
  scout: "packages/scout-for-lol",
  media: "packages/media",
  streambot: "packages/streambot",
  tsmc: "packages/the-storm",
  bsk: "packages/better-skill-capped",
} satisfies Record<Product, string>;

const extensions = ["ts", "tsx", "java", "rs", "md", "mdx", "astro"];
const excludedDirectories = [
  ".agents",
  "architecture-fixtures",
  "e2e",
  "__tests__",
  "test",
  "tests",
  "testing",
  "fixtures",
  "generated",
];
const excludedNames = ["AGENTS.md", "CLAUDE.md"];
const excluded = [
  "**/*.test.*",
  "**/*.spec.*",
  "**/*test-fixture*",
  ...excludedNames.map((name) => `**/${name}`),
  ...excludedDirectories.map((directory) => `**/${directory}/**`),
];

const included = (roots: string[]) =>
  roots.flatMap((root) =>
    extensions.map((extension) => `${root}/**/*.${extension}`),
  );

export function productSourceSpec(product?: Product): string[] {
  const roots =
    product === undefined
      ? Object.values(productPaths)
      : [productPaths[product]];
  return [
    ...included(roots).map((pattern) => `:(glob)${pattern}`),
    ...excluded.map((pattern) => `:(exclude,glob)${pattern}`),
  ];
}

export function sparseSourcePatterns(): string {
  return (
    [
      ...included(Object.values(productPaths)).map((pattern) => `/${pattern}`),
      ...excluded.map((pattern) => `!${pattern}`),
    ].join("\n") + "\n"
  );
}

export function productSourceRoots(): string[] {
  return Object.values(productPaths);
}

export function isProductSource(path: string): boolean {
  if (!productSourceRoots().some((root) => path.startsWith(`${root}/`)))
    return false;
  const segments = path.split("/");
  const basename = segments.pop() ?? "";
  return (
    extensions.includes(basename.split(".").at(-1) ?? "") &&
    !excludedNames.includes(basename) &&
    !basename.includes(".test.") &&
    !basename.includes(".spec.") &&
    !basename.includes("test-fixture") &&
    !segments.some((directory) => excludedDirectories.includes(directory))
  );
}
