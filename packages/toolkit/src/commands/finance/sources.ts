import { z } from "zod";
import { callFinance, type FinanceApi } from "./api.ts";

const SourceSchema = z.object({
  provider: z.string(),
  name: z.string(),
  status: z.string(),
  detail: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
});

type Output = FinanceApi & {
  readonly json: boolean;
  readonly out: (line: string) => void;
};

/** Lists every source with its state, so a broken login is easy to spot. */
export async function printSources(deps: Output): Promise<void> {
  const sources = await callFinance(
    deps,
    z.array(SourceSchema),
    "sources.list",
  );
  if (deps.json) {
    deps.out(JSON.stringify(sources, null, 2));
    return;
  }
  for (const source of sources) {
    const last = source.lastSuccessAt ?? "never";
    const detail = source.detail === null ? "" : `  ${source.detail}`;
    deps.out(
      `${source.status.padEnd(14)}  ${last.padEnd(24)}  ${source.name} (${source.provider})${detail}`,
    );
  }
}

const RulesSchema = z.object({ hintsText: z.string() });

/** Prints the hints the model follows, or replaces them with a file's. */
export async function printOrSaveHints(
  file: string | undefined,
  deps: Output & { readonly readFile: (path: string) => Promise<string> },
): Promise<void> {
  if (file === undefined) {
    const { hintsText } = await callFinance(deps, RulesSchema, "rules.list");
    deps.out(deps.json ? JSON.stringify({ hintsText }) : hintsText);
    return;
  }
  const hintsText = await deps.readFile(file);
  if (hintsText.trim() === "") throw new Error(`${file} is empty`);
  await callFinance(deps, RulesSchema, "rules.saveHints", { hintsText });
  const lines = hintsText.split("\n").filter((line) => line.trim() !== "");
  deps.out(
    deps.json
      ? JSON.stringify({ saved: true, lines: lines.length })
      : `Saved ${String(lines.length)} lines of hints.`,
  );
}
