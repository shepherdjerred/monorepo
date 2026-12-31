import {
  RegionSchema,
  toReadableRegion,
} from "@scout-for-lol/data/model/riot/league-account.ts";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Fold } from "@scout-for-lol/design-system/components/surfaces/fold";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { surfaceHref } from "@scout-for-lol/design-system/layout";
import { PageHero } from "#src/components/public/page-hero.tsx";
import {
  APP_ORIGIN,
  DOCS_ORIGIN,
  DOCS_URL,
} from "#src/lib/marketing-constants.ts";

const DISCORD_URL = "https://discord.gg/qmRewyHXFE";
const FEEDBACK_URL = surfaceHref(APP_ORIGIN, "/app/feedback");

function docsPage(path: string): string {
  return surfaceHref(DOCS_ORIGIN, `/docs/${path}/`);
}

/** Beside the heading where there is room, after the questions where not. */
function DocsChip({ place }: { place: "head" | "foot" }) {
  return (
    <Chip
      variant="ghost"
      href={DOCS_URL}
      className={`support-docs support-docs--${place}`}
    >
      Read the docs
    </Chip>
  );
}

function Questions() {
  return (
    <Panel asChild>
      <section
        aria-labelledby="support-questions"
        className="support-questions"
      >
        <div className="support-head">
          <h2 id="support-questions" className="public-heading">
            Common questions
          </h2>
          <DocsChip place="head" />
        </div>
        <Fold summary="My games aren't posting" defaultOpen>
          <p>
            A recap appears about a minute after the game ends. Check that Scout
            can view the channel, send messages, embed links and attach files
            there, and that the subscription isn&apos;t muted.
          </p>
          <a href={docsPage("how-to/troubleshoot-notifications")}>
            More checks
          </a>
        </Fold>
        <Fold summary="How do I add another account?">
          <p>
            In the dashboard, open Players, choose the player, then Add account.
            Enter the Riot ID and its region.
          </p>
          <a href={docsPage("how-to/add-players")}>Players and accounts</a>
        </Fold>
        <Fold summary="Can I stop my games from posting?">
          <p>
            Someone who manages Scout in your server can mute or remove the
            subscription under Subscriptions.
          </p>
        </Fold>
        <Fold summary="Which regions work?">
          <p>
            {RegionSchema.options
              .map((region) => toReadableRegion(region))
              .join(", ")}
            .
          </p>
        </Fold>
        <Fold summary="Who can change Scout in my server?">
          <p>
            Discord administrators, the server owner, and anyone they give Scout
            access.
          </p>
          <a href={docsPage("reference/permissions")}>Permissions and roles</a>
        </Fold>
        <DocsChip place="foot" />
      </section>
    </Panel>
  );
}

export function Support() {
  return (
    <>
      <PageHero title="How can we help?" />
      <div className="support-ways">
        <Panel asChild>
          <section aria-labelledby="support-discord">
            <h2 id="support-discord" className="public-heading">
              Ask on Discord
            </h2>
            <p className="public-quiet">
              Other players and the Scout team are there.
            </p>
            <div className="public-actions">
              <Chip
                variant="go"
                href={DISCORD_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                Join the server
              </Chip>
            </div>
          </section>
        </Panel>
        <Panel asChild>
          <section aria-labelledby="support-team">
            <h2 id="support-team" className="public-heading">
              Message the team
            </h2>
            <p className="public-quiet">
              Private, with screenshots if you need them. You can also DM Scout,
              or run <code>/help</code> and choose Contact Scout.
            </p>
            <p className="public-quiet">
              Replies are saved in your web conversation, and Scout also tries a
              Discord DM. Don&apos;t include passwords or tokens.
            </p>
            <div className="public-actions">
              <Chip variant="go" href={FEEDBACK_URL}>
                Write to us
              </Chip>
            </div>
          </section>
        </Panel>
      </div>
      <Questions />
    </>
  );
}
