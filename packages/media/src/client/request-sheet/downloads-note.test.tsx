import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test } from "vitest";
import { queryClient } from "#client/api.ts";
import { DownloadsNote } from "./downloads-note.tsx";

afterEach(() => {
  queryClient.clear();
});

test("says requests are saved while downloads are switched off", () => {
  queryClient.setQueryData(["downloads-status"], { enabled: false });
  expect(renderToStaticMarkup(<DownloadsNote />)).toContain(
    "Your request will be saved, but downloads are switched off right now.",
  );
});

test("says nothing while downloads are on or their status is unknown", () => {
  expect(renderToStaticMarkup(<DownloadsNote />)).toBe("");
  queryClient.setQueryData(["downloads-status"], { enabled: true });
  expect(renderToStaticMarkup(<DownloadsNote />)).toBe("");
});
