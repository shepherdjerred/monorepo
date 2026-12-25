import { defineArchitecture } from "@shepherdjerred/architecture";
import { foundations } from "./architecture/foundations.ts";
import { media } from "./architecture/media.ts";
import { transports } from "./architecture/transports.ts";

/**
 * Streambot is a playback core wrapped in transports.
 *
 * The core is the XState playback machine (`machine/`) and the resume state it
 * persists (`state/`). The transports are the places a human reaches it from:
 * Discord's gateway (`discord/`), the playback command service (`commands/`),
 * the voice assistant (`voice/`), stations (`station/`) and the web remote
 * (`web/`), all wired together per guild by `session/`. Underneath sit two
 * leaves — `types/`, which is nothing but identifiers, and `util/`.
 *
 * Between them are the layers that find and describe media: `sources/`,
 * `sports/`, `music/`, `metadata/`, `discovery/` and `history/`. They and the
 * machine reference each other in both directions, so no rule orders them. The
 * rules say what is true of all of them: none may import a transport, a
 * session or the userbot pool.
 *
 * Each rule lists what its layer may import, so a new directory is forbidden
 * until a rule allows it. The fixtures in `architecture-fixtures/<group>/`
 * prove that each rule in that group can fail.
 */
export const ruleGroups = { foundations, media, transports };

export default defineArchitecture({
  boundaries: [
    ...foundations.boundaries,
    ...media.boundaries,
    ...transports.boundaries,
  ],
  owners: foundations.owners,
});
