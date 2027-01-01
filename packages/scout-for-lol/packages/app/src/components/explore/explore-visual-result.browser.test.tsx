import { afterEach, expect, test } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import { ExploreVisualResult } from "#src/components/explore/explore-visual-result.tsx";
import "#src/styles/global.css";

afterEach(async () => {
  await cleanup();
});

test("looking at the table keeps the chart the reader set up", async () => {
  const screen = await render(
    <ExploreVisualResult
      expanded
      visualization={null}
      preview={{
        columns: [
          { key: "label", label: "Champion", format: "text" },
          { key: "win_rate", label: "Win rate", format: "percent" },
          { key: "games", label: "Games", format: "integer" },
        ],
        rows: ["Ahri", "Jinx"].map((label, index) => ({
          label,
          games: 20 + index,
          values: [
            { column: "win_rate", value: 0.5 },
            { column: "games", value: 20 + index },
          ],
        })),
        visualizationRows: [],
        rowsReturned: 2,
        rowsScanned: 41,
        renderKind: "TABLE",
      }}
    />,
  );
  const tab = (name: string) => screen.getByRole("button", { name });
  const metric = screen.getByRole("combobox", { name: "Metric" });
  const kind = screen.getByRole("combobox", { name: "Chart type" });

  await userEvent.click(tab("Chart"));
  await expect.element(metric).toHaveTextContent("Win rate");
  await userEvent.click(metric);
  await userEvent.click(screen.getByRole("option", { name: "Games" }));
  await userEvent.click(kind);
  await userEvent.click(screen.getByRole("option", { name: "Line Chart" }));

  await userEvent.click(tab("Table"));
  await expect.element(metric).not.toBeInTheDocument();
  await userEvent.click(tab("Chart"));
  await expect.element(metric).toHaveTextContent("Games");
  await expect.element(kind).toHaveTextContent("Line Chart");
});
