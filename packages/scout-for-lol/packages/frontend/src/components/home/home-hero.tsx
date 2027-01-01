import { ArtStage, SkyOverLand } from "@scout-for-lol/design-system/art";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { EXAMPLE_SKY } from "#src/data/home-example.ts";
import {
  APP_LOGIN_URL,
  GET_STARTED_CLICK_EVENT,
} from "#src/lib/marketing-constants.ts";

export function HomeHero() {
  return (
    <ArtStage
      aria-labelledby="home-title"
      className="home-hero"
      art={<SkyOverLand people={EXAMPLE_SKY} />}
    >
      <h1 id="home-title" className="home-hero__title">
        Your friends&apos; League games, together.
      </h1>
      <p className="public-lead">
        Who&apos;s playing, who&apos;s climbing, who just got a pentakill.
      </p>
      <div className="public-actions">
        <Chip
          variant="go"
          href={APP_LOGIN_URL}
          data-scout-conversion={GET_STARTED_CLICK_EVENT}
          data-scout-cta-location="home_hero_get_started"
        >
          Get started
        </Chip>
        <Chip
          href={APP_LOGIN_URL}
          data-scout-conversion={GET_STARTED_CLICK_EVENT}
          data-scout-cta-location="home_hero"
        >
          Add to Discord
        </Chip>
      </div>
    </ArtStage>
  );
}
