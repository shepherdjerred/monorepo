import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import type { CtaLocation } from "#src/lib/marketing.ts";
import {
  APP_LOGIN_URL,
  DOCS_URL,
  GET_STARTED_CLICK_EVENT,
} from "#src/lib/marketing-constants.ts";

/** The closing offer a public page ends on. */
export function InstallBand({ location }: { location: CtaLocation }) {
  return (
    <Panel asChild>
      <section aria-labelledby="install-band" className="public-band">
        <h2 id="install-band" className="public-heading">
          Bring Scout to your server
        </h2>
        <p className="public-lead">
          Add Scout, pick your friends, choose a channel.
        </p>
        <div className="public-actions public-actions--large">
          <Chip
            variant="go"
            href={APP_LOGIN_URL}
            data-scout-conversion={GET_STARTED_CLICK_EVENT}
            data-scout-cta-location={location}
          >
            Add to Discord
          </Chip>
          <Chip href={DOCS_URL}>Read the docs</Chip>
        </div>
      </section>
    </Panel>
  );
}
