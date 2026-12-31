import { useSyncExternalStore } from "react";

const PHONE = "(max-width: 600px)";

function subscribe(changed: () => void): () => void {
  const media = matchMedia(PHONE);
  media.addEventListener("change", changed);
  return () => {
    media.removeEventListener("change", changed);
  };
}

/** Whether a table should show only its most important columns. */
export function useNarrow(): boolean {
  return useSyncExternalStore(subscribe, () => matchMedia(PHONE).matches);
}
