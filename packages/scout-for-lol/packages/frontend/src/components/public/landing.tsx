import { ArtStage, SkyOverLand } from "@scout-for-lol/design-system/art";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Fold } from "@scout-for-lol/design-system/components/surfaces/fold";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { EXAMPLE_SKY } from "#src/data/home-example.ts";
import type { FaqItem } from "#src/lib/faq-schema.ts";
import type { CtaLocation } from "#src/lib/marketing.ts";
import { GET_STARTED_CLICK_EVENT } from "#src/lib/marketing-constants.ts";

export type LandingAction = {
  text: string;
  href: string;
  /** Where the click is counted. Without it the link is not a conversion. */
  location?: CtaLocation;
};

export type LandingPicture = {
  src: string;
  srcSet: string | undefined;
  alt: string;
  caption?: string;
};

function Actions({ actions }: { actions: readonly LandingAction[] }) {
  return (
    <div className="public-actions public-actions--large">
      {actions.map((action, index) => (
        <Chip
          key={action.href}
          variant={index === 0 ? "go" : "default"}
          href={action.href}
          data-scout-conversion={
            action.location === undefined ? undefined : GET_STARTED_CLICK_EVENT
          }
          data-scout-cta-location={action.location}
        >
          {action.text}
        </Chip>
      ))}
    </div>
  );
}

export function LandingHero({
  title,
  lead,
  actions,
}: {
  title: string;
  lead: string;
  actions: readonly LandingAction[];
}) {
  return (
    <ArtStage
      aria-labelledby="landing-title"
      className="landing-hero"
      art={<SkyOverLand people={EXAMPLE_SKY} />}
    >
      <h1 id="landing-title" className="landing-hero__title">
        {title}
      </h1>
      <p className="public-quiet landing-hero__lead">{lead}</p>
      <Actions actions={actions} />
    </ArtStage>
  );
}

function Picture({
  picture,
  first,
}: {
  picture: LandingPicture;
  first: boolean;
}) {
  return (
    <figure>
      <img
        src={picture.src}
        srcSet={picture.srcSet}
        sizes={
          picture.srcSet === undefined
            ? undefined
            : "(min-width: 1128px) 1000px, 100vw"
        }
        alt={picture.alt}
        width={1200}
        height={800}
        // The picture under the hero is the page's largest; the rest wait.
        fetchPriority={first ? "high" : undefined}
        loading={first ? undefined : "lazy"}
        className="landing-picture"
      />
      {picture.caption !== undefined && (
        <figcaption className="public-quiet">{picture.caption}</figcaption>
      )}
    </figure>
  );
}

export function LandingShot({ picture }: { picture: LandingPicture }) {
  return (
    <Panel className="landing-shot">
      <Picture picture={picture} first />
    </Panel>
  );
}

function SectionHead({
  id,
  kicker,
  title,
  text,
}: {
  id: string;
  kicker?: string;
  title: string;
  text?: string;
}) {
  return (
    <div className="landing-head">
      {kicker !== undefined && <p className="landing-kicker">{kicker}</p>}
      <h2 id={id} className="landing-heading">
        {title}
      </h2>
      {text !== undefined && <p className="public-quiet">{text}</p>}
    </div>
  );
}

export function LandingFeatures({
  id,
  kicker,
  title,
  text,
  features,
}: {
  id: string;
  kicker: string;
  title: string;
  text: string;
  features: readonly { title: string; description: string }[];
}) {
  return (
    <section aria-labelledby={id} className="landing-section">
      <SectionHead id={id} kicker={kicker} title={title} text={text} />
      <dl className="landing-grid">
        {features.map((feature) => (
          <Panel key={feature.title}>
            <dt className="landing-term">{feature.title}</dt>
            <dd className="public-quiet">{feature.description}</dd>
          </Panel>
        ))}
      </dl>
    </section>
  );
}

export function LandingPictures({
  id,
  kicker,
  title,
  text,
  pictures,
}: {
  id: string;
  kicker: string;
  title: string;
  text: string;
  pictures: readonly LandingPicture[];
}) {
  return (
    <section aria-labelledby={id} className="landing-section">
      <SectionHead id={id} kicker={kicker} title={title} text={text} />
      <div className="landing-pair">
        {pictures.map((picture) => (
          <Panel key={picture.alt} className="landing-shot">
            <Picture picture={picture} first={false} />
          </Panel>
        ))}
      </div>
    </section>
  );
}

export function LandingSteps({
  id,
  kicker,
  title,
  steps,
}: {
  id: string;
  kicker: string;
  title: string;
  steps: readonly { title: string; text: string }[];
}) {
  return (
    <section aria-labelledby={id} className="landing-section">
      <SectionHead id={id} kicker={kicker} title={title} />
      <ol className="landing-grid">
        {steps.map((step, index) => (
          <Panel key={step.title} asChild>
            <li>
              <span className="start-number" aria-hidden="true">
                {index + 1}
              </span>
              <h3 className="public-heading">{step.title}</h3>
              <p className="public-quiet">{step.text}</p>
            </li>
          </Panel>
        ))}
      </ol>
    </section>
  );
}

export function LandingQuestions({
  id,
  title,
  faqs,
}: {
  id: string;
  title: string;
  faqs: readonly FaqItem[];
}) {
  return (
    <Panel asChild>
      <section aria-labelledby={id} className="landing-questions">
        <h2 id={id} className="public-heading">
          {title}
        </h2>
        {faqs.map((faq) => (
          <Fold key={faq.question} summary={faq.question}>
            <p>{faq.answer}</p>
          </Fold>
        ))}
      </section>
    </Panel>
  );
}

export function LandingOffer({
  title,
  text,
  actions,
}: {
  title: string;
  text: string;
  actions: readonly LandingAction[];
}) {
  return (
    <Panel asChild>
      <section aria-labelledby="landing-offer" className="public-band">
        <h2 id="landing-offer" className="landing-heading">
          {title}
        </h2>
        <p className="public-quiet">{text}</p>
        <Actions actions={actions} />
      </section>
    </Panel>
  );
}
