export type { EncoderSettings, EncoderSettingsGetter } from "./types.js";

import { software } from "./software.js";
import { nvenc } from "./nvenc.js";
import { vaapi } from "./vaapi.js";
import { merge } from "./merge.js";

const Encoders = {
  software,
  nvenc,
  vaapi,
  merge,
};

export { Encoders };
