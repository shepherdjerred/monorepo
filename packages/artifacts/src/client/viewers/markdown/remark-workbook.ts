import { z } from "zod";

const WorkbookReferenceSchema = z.strictObject({
  artifact: z.uuid(),
  sheet: z.string().trim().min(1).max(31),
  range: z
    .string()
    .regex(/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/iu),
  revision: z
    .union([
      z.literal("latest"),
      z
        .string()
        .regex(/^[1-9]\d{0,15}$/u)
        .refine((value) => Number.isSafeInteger(Number(value))),
    ])
    .default("latest"),
});

export type WorkbookReference = {
  readonly artifactId: string;
  readonly sheet: string;
  readonly range: string;
  readonly revision?: number;
};

export function workbookReference(
  attributes: unknown,
): WorkbookReference | null {
  const result = WorkbookReferenceSchema.safeParse(attributes);
  if (!result.success) return null;
  const { artifact, sheet, range, revision } = result.data;
  return {
    artifactId: artifact,
    sheet,
    range: range.toUpperCase(),
    ...(revision === "latest" ? {} : { revision: Number(revision) }),
  };
}

type Mdast = {
  readonly type: string;
  readonly name?: string;
  readonly attributes?: unknown;
  readonly children?: readonly Mdast[];
  data?: { hName?: string; hProperties?: Record<string, unknown> };
};

function transform(node: Mdast): void {
  if (node.type === "leafDirective" && node.name === "workbook") {
    const reference = workbookReference(node.attributes);
    node.data ??= {};
    node.data.hName = "div";
    node.data.hProperties =
      reference === null
        ? { "data-workbook-error": "true" }
        : {
            "data-workbook-artifact": reference.artifactId,
            "data-workbook-sheet": reference.sheet,
            "data-workbook-range": reference.range,
            "data-workbook-revision":
              reference.revision === undefined
                ? "latest"
                : String(reference.revision),
          };
  }
  for (const child of node.children ?? []) transform(child);
}

export function remarkWorkbook(): (tree: Mdast) => void {
  return transform;
}
