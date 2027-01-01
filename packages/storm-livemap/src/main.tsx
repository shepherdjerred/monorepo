import "./report-errors.ts";
import "@shepherdjerred/storm-theme/browser";
import "#src/styles/map-container.css";

// `?design=next` previews the redesign. Each design brings its own styles, so
// only the one being shown may load.
await (new URLSearchParams(globalThis.location.search).get("design") === "next"
  ? import("#src/next/main.tsx")
  : import("#src/current.tsx"));
