// The plugin marks what came from the server's older maps in layers of their
// own. Until it hides those itself, the new design starts with them off.
import type {
  BlueMapMarkerSetObject,
  BlueMapRootMarkerSet,
} from "#src/engine/livemap-contract.ts";

const OLDER_MAPS = "thestorm-old-";

export function isFromOlderMaps({ id }: { readonly id: string }): boolean {
  return id.startsWith(OLDER_MAPS);
}

/** Saves nothing: both designs share what BlueMap saves. */
function hideUnlessChosen(set: BlueMapMarkerSetObject): void {
  const id = set.data?.id ?? "";
  const choice = `bluemap-markerset-${encodeURIComponent(id)}-visible`;
  if (isFromOlderMaps({ id }) && localStorage.getItem(choice) === null) {
    set.visible = false;
  }
}

/**
 * BlueMap makes its layers again for every world, and adds one as soon as it
 * has something in it. This hides each before it is drawn.
 */
export function startWithoutOlderMaps(): void {
  let watched: BlueMapRootMarkerSet | undefined;
  const watch = () => {
    const viewer = globalThis.bluemap?.mapViewer;
    const root = viewer?.markers;
    if (root === undefined || root === watched) {
      return;
    }
    watched = root;
    root.addEventListener?.("childadded", ({ child }) => {
      hideUnlessChosen(child);
    });
    for (const set of root.markerSets?.values() ?? []) {
      hideUnlessChosen(set);
    }
    viewer?.redraw?.();
  };
  watch();
  globalThis.addEventListener("storm:livemap-engine-ready", watch);
}
