import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { ViewerState } from "@shepherdjerred/orange/shared/types.ts";
import {
  AI_RULE_ID,
  useFilters,
} from "@shepherdjerred/orange/client/lib/use-filters.ts";
import { CustomCategoriesSection } from "./filters-custom-section.tsx";
import { FoldersSection } from "./filters-folders-section.tsx";
import { NoAiToggle, RuleRow } from "./filters-rule-row.tsx";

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

export function FiltersPage(props: {
  readonly viewer: ViewerState | undefined;
}) {
  const { viewer } = props;
  const filters = useFilters(viewer);
  const [message, setMessage] = useState<string | null>(null);
  const authenticated = viewer?.authenticated === true;
  const error = filters.changeError?.message ?? null;

  return (
    <div className="hn-filters">
      <h1 className="hn-page-title">Filters</h1>
      <p className="hn-page-intro">
        Every story is sorted by topic. Hide, dim, or tag the topics you choose,
        everywhere on Orange. To mute a site, word, or person, use{" "}
        <Link to="/notes">notes &amp; mutes</Link>.
      </p>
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
          const ai = presets.find((rule) => rule.id === AI_RULE_ID);
          return (
            <>
              {meta.errors.length > 0 && (
                <div className="hn-banner hn-banner-warn" role="status">
                  Showing saved filters — latest refresh failed.
                </div>
              )}
              <PausedNotice
                enabled={viewer?.flags.categorizationEnabled !== false}
                paused={categories.paused}
              />
              {ai !== undefined && (
                <NoAiToggle rule={ai} onChange={filters.change} />
              )}

              <section className="hn-section-card">
                <h2>Topics</h2>
                <ul className="hn-rule-list">
                  {presets.map((rule) => (
                    <RuleRow
                      key={rule.id}
                      rule={rule}
                      onChange={filters.change}
                    />
                  ))}
                </ul>
                {!authenticated && (
                  <p className="hn-page-intro">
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
                <section className="hn-section-card">
                  <h2>Your own categories and folders</h2>
                  <p className="hn-page-intro">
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
