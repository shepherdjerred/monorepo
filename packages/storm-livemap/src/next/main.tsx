import "@shepherdjerred/storm-theme/react.css";
import { keepMapSized } from "#src/engine/map-size.ts";
import { mountApp } from "#src/mount-app.tsx";
import { NextApp } from "#src/next/app.tsx";
import "#src/styles/tokens.css";
import "#src/styles/livemap-markers.css";
import "#src/next/styles/frame.css";

const mapContainer = document.querySelector<HTMLElement>("#map-container");
if (mapContainer === null) {
  throw new Error("storm-livemap page is missing #map-container");
}
keepMapSized(mapContainer);

mountApp((map) => <NextApp {...map} />);
