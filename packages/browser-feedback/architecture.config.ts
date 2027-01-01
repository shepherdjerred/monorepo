import { defineArchitecture } from "@shepherdjerred/architecture";

export default defineArchitecture({
  boundaries: [
    {
      name: "domain-purity",
      comment:
        "Domain models, routing, redaction, and Markdown formatting have zero browser or extension runtime dependencies.",
      from: "domain",
      to: ["shared", "capture", "background", "overlay", "popup", "options"],
    },
    {
      name: "shared-runtime-neutral",
      comment:
        "Shared protocol and Tracker HTTP client stay independent of extension UI surfaces and background entrypoints.",
      from: "shared",
      to: ["capture", "background", "overlay", "popup", "options"],
    },
    {
      name: "capture-isolated",
      comment:
        "Page-hook and content capture adapters stay minimal and do not import React UI or background worker code.",
      from: "capture",
      to: ["background", "overlay", "popup", "options"],
    },
    {
      name: "background-isolated",
      comment:
        "The MV3 service worker does not import DOM/React surfaces or page capture scripts.",
      from: "background",
      to: ["capture", "overlay", "popup", "options"],
    },
    {
      name: "overlay-no-background",
      comment:
        "In-page overlay communicates with the service worker via messages, never direct imports.",
      from: "overlay",
      to: ["background"],
    },
    {
      name: "popup-no-background",
      comment:
        "Action popup communicates with the service worker via messages, never direct imports.",
      from: "popup",
      to: ["background"],
    },
    {
      name: "options-no-background",
      comment:
        "Options page communicates with the service worker via messages, never direct imports.",
      from: "options",
      to: ["background"],
    },
  ],
  isolatedGroups: [
    {
      name: "ui-surfaces-independent",
      comment:
        "Overlay, popup, and options are independent extension bundles and must share code only via domain/shared.",
      layers: ["overlay", "popup", "options"],
    },
  ],
  owners: [
    {
      name: "manifest-build-only",
      comment:
        "Manifest definition is consumed by the build script and unit tests, not runtime bundles.",
      module: "manifest",
      tests: "exempt",
    },
  ],
});
