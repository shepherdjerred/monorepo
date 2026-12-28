import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { ViewerState } from "@shepherdjerred/orange/shared/types.ts";
import { PageTitle } from "@shepherdjerred/orange/client/lib/page-title.tsx";
import { useFilters } from "@shepherdjerred/orange/client/lib/use-filters.ts";
import { CustomCategoriesSection } from "./filters-custom-section.tsx";
import { FoldersSection } from "./filters-folders-section.tsx";
import { RuleRow } from "./filters-rule-row.tsx";

function PausedNotice(props: {
  readonly enabled: boolean;
  readonly paused: { readonly custom: boolean; readonly all: boolean };
}) {
  if (props.enabled && !props.paused.custom) return null;
  let message =
    "This month's budget for your own categories is used up. Built-in topics still work; yours resume next month.";
  if (props.paused.all) {
    message =
      "This month's sorting budget is used up. Stories already sorted stay filtered; new ones wait until next month.";
  }
  if (!props.enabled) {
    message =
      "Topic sorting is switched off right now, so nothing is filtered.";
  }
  return (
    <div className="hn-banner hn-banner-warn" role="status">
      {message}
    </div>
  );
}

export default function FiltersPage(props: {
  readonly viewer: ViewerState | undefined;
  readonly embedded?: boolean | undefined;
}) {
  const { viewer } = props;
  const filters = useFilters(viewer);
  const [message, setMessage] = useState<string | null>(null);
  const authenticated = viewer?.authenticated === true;
  const error = filters.changeError?.message ?? null;

  return (
    <div className="hn-filters">
      {props.embedded !== true && <PageTitle name="Filters" />}
      <div className="hn-block">
        {props.embedded === true ? <h2>Filters</h2> : <h1>Filters</h1>}
        <p>
          Hide, dim, or tag stories by topic, everywhere on Orange. To mute a
          site, word, or person, use{" "}
          <Link to="/settings" search={{ tab: "notes" }}>
            notes
          </Link>
          .
        </p>
      </div>
      {error !== null && (
        <div className="hn-banner hn-banner-error" role="alert">
          Couldn&apos;t save that change: {error}
        </div>
      )}
      <div role="status">
        {message !== null && <div className="hn-banner">{message}</div>}
      </div>

      <LoadingBlock values={{ categories: Loaded.fromQuery(filters.query) }}>
        {({ categories }, meta) => {
          const presets = filters.rules.filter((rule) => rule.isPreset);
          const custom = filters.rules.filter((rule) => !rule.isPreset);
          return (
            <>
              {meta.errors.length > 0 && (
                <div className="hn-banner hn-banner-warn" role="status">
                  Couldn&apos;t refresh. Showing the last filters loaded.
                </div>
              )}
              <PausedNotice
                enabled={viewer?.flags.categorizationEnabled !== false}
                paused={categories.paused}
              />

              <section className="hn-block">
                <h2>Topics</h2>
                <ul className="hn-plain-list hn-rule-list">
                  {presets.map((rule) => (
                    <RuleRow
                      key={rule.id}
                      rule={rule}
                      onChange={filters.change}
                    />
                  ))}
                </ul>
                {!authenticated && (
                  <p>
                    Saved in this browser. <Link to="/login">Sign in</Link> to
                    use them on every device.
                  </p>
                )}
              </section>

              {authenticated ? (
                <>
                  <CustomCategoriesSection
                    rules={custom}
                    canEdit={viewer.flags.customCategoriesEnabled}
                    onChange={filters.change}
                    onMessage={setMessage}
                  />
                  <FoldersSection
                    rules={filters.rules}
                    folders={categories.folders}
                    onMessage={setMessage}
                  />
                </>
              ) : (
                <section className="hn-block">
                  <h2>Your own categories and folders</h2>
                  <p>
                    <Link to="/login">Sign in</Link> to describe a category in
                    your own words, or to collect topics into a folder with its
                    own page.
                  </p>
                </section>
              )}
            </>
          );
        }}
      </LoadingBlock>
    </div>
  );
}
