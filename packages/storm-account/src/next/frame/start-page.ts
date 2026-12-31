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

/**
 * The result in the address of the accounts page, such as `?connect=wrong`. It
 * is taken out of the address, so that reloading doesn't tell it again.
 */
export function takeResult(): URLSearchParams {
  const result = new URLSearchParams(location.search);
  if (location.pathname === "/accounts" && location.search !== "")
    history.replaceState(null, "", "/accounts");
  return result;
}

/** Starts the header, the phone menu and the footer's appearance picker. */
export function startAccountPage(): void {
  startSiteHeader(requireElement("#storm-theme-root"), {
    sidebar: requireElement(".stormSiteSidebar"),
  });
  startAppearancePicker();
}
