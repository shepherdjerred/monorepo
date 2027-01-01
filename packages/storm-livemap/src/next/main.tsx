import "@shepherdjerred/storm-theme/styles.css";
import "@shepherdjerred/storm-theme/site.css";
import "@shepherdjerred/storm-theme/react.css";
import { mountAppHeader } from "@shepherdjerred/storm-theme/chrome";
import { keepMapSized } from "#src/engine/map-size.ts";
import { startWithPhoneDetail } from "#src/engine/phone-detail.ts";
import { startWithoutOlderMaps } from "#src/engine/older-maps.ts";
import { mountApp } from "#src/mount-app.tsx";
import { NextApp } from "#src/next/app.tsx";
import "#src/styles/tokens.css";
import "#src/styles/livemap-markers.css";
import "#src/next/styles/frame.css";
import "#src/next/styles/panels.css";
import "#src/next/styles/find.css";
import "#src/next/styles/phone.css";
import "#src/next/styles/search.css";

function pageElement(selector: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(selector);
  if (element === null) {
    throw new Error(`storm-livemap page is missing ${selector}`);
  }
  return element;
}

// The phone layout keeps its parts clear of the notch itself.
pageElement('meta[name="viewport"]').setAttribute(
  "content",
  "width=device-width, initial-scale=1, viewport-fit=cover",
);
keepMapSized(pageElement("#map-container"));
startWithPhoneDetail();
startWithoutOlderMaps();
const searchSlot = mountAppHeader(pageElement("#storm-theme-root"), new Date());

mountApp((map) => <NextApp {...map} searchSlot={searchSlot} />);
