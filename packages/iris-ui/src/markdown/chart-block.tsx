import { useMemo, type ReactNode } from "react";
import { FenceBlockShell } from "#src/markdown/fence-block-shell.tsx";
import { ChartRenderer } from "#src/react/catalog-chart.tsx";
import { ChartSpecSchema, type ChartSpec } from "#src/react/chart-format.ts";

function parseChartSpec(
  raw: string,
):
  | { readonly ok: true; readonly spec: ChartSpec }
  | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: false, error: "Empty chart specification." };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const result = ChartSpecSchema.safeParse(parsed);
    if (!result.success) {
      const issue = result.error.issues[0];
      const where = issue?.path.join(".") ?? "spec";
      return {
        ok: false,
        error: `Invalid chart spec (${where}): ${issue?.message ?? "schema mismatch"}`,
      };
    }
    return { ok: true, spec: result.data };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? `Chart JSON syntax error: ${error.message}`
          : "Invalid JSON in chart block.",
    };
  }
}

export function ChartBlock({
  code,
  streaming = false,
}: {
  readonly code: string;
  readonly streaming?: boolean;
}): ReactNode {
  const parsed = useMemo(
    () => (streaming ? null : parseChartSpec(code)),
    [code, streaming],
  );

  return (
    <FenceBlockShell
      kindLabel="Chart"
      code={code}
      streaming={streaming}
      parsed={parsed}
      fallbackError="Could not render chart."
      specTooltip="View chart JSON spec"
      renderVisual={(spec, extraAction) => (
        <ChartRenderer spec={spec} extraAction={extraAction} />
      )}
    />
  );
}
