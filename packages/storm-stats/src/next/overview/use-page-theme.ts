import { useSyncExternalStore } from "react";

/** storm-theme puts the theme in use here, the visitor's choice included. */
function current(): string {
  const id = document.documentElement.dataset["stormTheme"];
  if (id === undefined) throw new Error("The page names no Storm theme");
  return id;
}

function subscribe(changed: () => void): () => void {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, {
    attributeFilter: ["data-storm-theme"],
  });
  return () => {
    observer.disconnect();
  };
}

/** The theme the page is showing, kept up to date when someone changes it. */
export function usePageTheme(): string {
  return useSyncExternalStore(subscribe, current);
}
