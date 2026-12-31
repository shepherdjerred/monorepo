import {
  startAppearancePicker,
  startSiteHeader,
} from "@shepherdjerred/storm-theme/site-header";

export function requireElement(selector: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(selector);
  if (element === null)
    throw new Error(`The Storm Account page is missing ${selector}`);
  return element;
}

/** Starts the header, the phone menu and the footer's appearance picker. */
export function startAccountPage(): void {
  startSiteHeader(requireElement("#storm-theme-root"), {
    sidebar: requireElement(".stormSiteSidebar"),
  });
  startAppearancePicker();
}
