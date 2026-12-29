import type { RefObject } from "react";
import {
  Button,
  Chip,
  HeaderBar,
  ICONS,
  SearchField,
} from "@shepherdjerred/console-ui";

const AddIcon = ICONS.add;

export function DirectoryHeader({
  searchInputRef,
  query,
  loaded,
  writesEnabled,
  onQueryChange,
  onNewLink,
}: {
  readonly searchInputRef: RefObject<HTMLInputElement | null>;
  readonly query: string;
  readonly loaded: boolean;
  readonly writesEnabled: boolean;
  readonly onQueryChange: (next: string) => void;
  readonly onNewLink: () => void;
}) {
  return (
    <HeaderBar
      title="Go links"
      actions={
        <div className="golink-header-actions">
          <SearchField
            ref={searchInputRef}
            label="Search links"
            name="q"
            value={query}
            placeholder="Search links  /"
            aria-keyshortcuts="/"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="search"
            onChange={(event) => {
              onQueryChange(event.target.value);
            }}
          />
          {writesEnabled ? (
            <Button variant="primary" aria-keyshortcuts="c" onClick={onNewLink}>
              <AddIcon aria-hidden />
              New link
            </Button>
          ) : loaded ? (
            <Chip>Read-only</Chip>
          ) : null}
        </div>
      }
    />
  );
}
