// Draws less detail on phones until the visitor chooses a level themselves.
import { applySuperSampling } from "#src/engine/livemap-controls.ts";

/** A phone, either way up. */
export const PHONE = "(width <= 700px), (width <= 960px) and (height <= 500px)";

const CHOSEN_KEY = "storm-livemap-phone-detail-chosen";
/** BlueMap's own setting. It stores its default of 1 without being asked. */
const STORED_KEY = "bluemap-superSampling";
/** Half of the screen's pixels each way: a quarter of the work. */
const PHONE_DETAIL = 0.5;

/** The visitor chose a level of detail, so keep it from now on. */
export function rememberDetailChoice(): void {
  globalThis.bluemap?.savedUserSettings?.delete("superSampling");
  localStorage.setItem(CHOSEN_KEY, "1");
}

export function forgetDetailChoice(): void {
  localStorage.removeItem(CHOSEN_KEY);
}

function drawLessDetail(): void {
  const app = globalThis.bluemap;
  const stored = localStorage.getItem(STORED_KEY) ?? "1";
  if (
    app === undefined ||
    stored !== "1" ||
    localStorage.getItem(CHOSEN_KEY) !== null
  ) {
    return;
  }
  // BlueMap saves its settings every second. This keeps the lower level out of
  // them, because the visitor didn't choose it.
  app.savedUserSettings?.set("superSampling", PHONE_DETAIL);
  applySuperSampling(app, PHONE_DETAIL);
}

/** BlueMap's settings load with the map, so this waits for it. */
export function startWithPhoneDetail(): void {
  const phone = globalThis.matchMedia(PHONE);
  const draw = () => {
    if (phone.matches) {
      drawLessDetail();
    }
  };
  draw();
  phone.addEventListener("change", draw);
  globalThis.addEventListener("storm:livemap-engine-loaded", draw);
}
