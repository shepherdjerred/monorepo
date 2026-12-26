import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { Records } from "./moderation-view.tsx";

test("a player with no recent records is not shown as having a clean history", () => {
  const html = renderToStaticMarkup(
    <Records
      viewerId={42}
      data={{
        player: null,
        records: [],
        brands: [],
        lifetimeMining: null,
        mining: null,
        standing: null,
      }}
    />,
  );
  expect(html).toContain("newest 200 records");
  expect(html).toContain("kept here for 30 days");
  expect(html).toContain("before:&lt;date&gt;");
  expect(html).toContain("before that UTC date");
  expect(html).toContain("but not mutes");
  expect(html).toContain("/safety search");
  expect(html).toContain("/history");
  expect(html).toContain("No records from the last 30 days");
  expect(html).toContain("isn’t proof of a clean history");
});
