import type { ReactNode } from "react";

export type ChangelogEntry = {
  date: string;
  banner: ReactNode;
  text: ReactNode;
  /** The League patch a data refresh brought, such as "26.24". */
  patch?: string | undefined;
  formatted: {
    year: number;
    month: number;
    day: number;
  };
};

export type ColorScheme =
  | "yellow"
  | "indigo"
  | "blue"
  | "purple"
  | "green"
  | "red"
  | "pink"
  | "teal";

/** Public alias for the changelog section color palette. */
export type ChangelogColor = ColorScheme;

type ChangelogSectionProps = {
  title: string;
  color: ColorScheme;
  items: string[];
  className?: string;
};

export function ChangelogSection({
  title,
  items,
  className = "",
}: ChangelogSectionProps) {
  return (
    <section className={`news-section ${className}`}>
      <h3>{title}</h3>
      <ul>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

export type ChangelogSectionInput = {
  title: string;
  color: ChangelogColor;
  items: string[];
};

export type ChangelogLinkInput = {
  label: string;
  href: string;
};

export type ChangelogEntryInput = {
  /** Display date in `"YYYY MM DD"` form, matching the hand-authored entries. */
  date: string;
  /** Plain-text banner shown on the homepage banner + as the entry heading. */
  banner: string;
  sections: ChangelogSectionInput[];
  /** Optional external link rendered below the sections (e.g. Riot patch notes). */
  link?: ChangelogLinkInput;
};

/**
 * Build a {@link ChangelogEntry} from plain structured data.
 *
 * Both humans and the Data Dragon / season-refresh automations use this so
 * auto-generated "What's New" entries share one format with the hand-authored
 * rich-JSX entries. The automations insert a `buildChangelogEntry({...})` call
 * at the top of the `changelog` array.
 */
export function buildChangelogEntry(
  input: ChangelogEntryInput,
): ChangelogEntry {
  const match = /^(\d{4}) (\d{2}) (\d{2})$/.exec(input.date);
  if (match === null) {
    throw new Error(
      `Invalid changelog date ${JSON.stringify(input.date)} — expected "YYYY MM DD"`,
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw new Error(
      `Invalid changelog date ${JSON.stringify(input.date)} — month/day out of range`,
    );
  }
  if (input.sections.length === 0) {
    throw new Error("Changelog entry must have at least one section");
  }
  // `update-changelog` writes this banner for every patch refresh.
  const patch = /^Updated for League patch (\d+\.\d+)$/.exec(input.banner);
  return {
    patch: patch?.[1],
    date: input.date,
    banner: <>{input.banner}</>,
    text: (
      <>
        {input.sections.map((section, index) => (
          <ChangelogSection
            key={`${section.title}-${section.color}`}
            title={section.title}
            color={section.color}
            items={section.items}
            className={index > 0 ? "mt-6" : ""}
          />
        ))}
        {input.link && (
          <a
            href={input.link.href}
            target="_blank"
            rel="noopener noreferrer"
            className="news-link"
          >
            {input.link.label}
          </a>
        )}
      </>
    ),
    formatted: { year, month, day },
  };
}
