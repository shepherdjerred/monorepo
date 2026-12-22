import { Menu } from "@base-ui/react/menu";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from "lucide-react";
import type { BoardSibling } from "./focused-data.ts";

export function FocusedOptionSwitcher({
  siblings,
  currentArtifactId,
  onSelectSibling,
}: {
  readonly siblings: readonly BoardSibling[];
  readonly currentArtifactId: string | undefined;
  readonly onSelectSibling: (id: string) => void;
}): React.JSX.Element {
  const currentIndex =
    currentArtifactId === undefined
      ? -1
      : siblings.findIndex((sibling) => sibling.id === currentArtifactId);
  const safeIndex = Math.max(0, currentIndex);

  function stepSibling(direction: 1 | -1): void {
    const target =
      siblings[(safeIndex + direction + siblings.length) % siblings.length];
    if (target !== undefined) onSelectSibling(target.id);
  }

  return (
    <>
      <div className="ar-opt-switch" data-testid="option-switcher">
        <button
          type="button"
          className="ar-dock-btn ar-opt-step"
          aria-label="Previous option"
          aria-keyshortcuts=","
          title="Previous option (,)"
          data-testid="prev-option"
          onClick={() => {
            stepSibling(-1);
          }}
        >
          <ChevronLeftIcon aria-hidden="true" size={16} strokeWidth={1.75} />
        </button>
        {siblings.length <= 7 ? (
          siblings.map((sibling) => {
            const isCurrent = sibling.id === currentArtifactId;
            return (
              <button
                key={sibling.id}
                type="button"
                className="ar-opt-pill"
                title={sibling.title}
                aria-current={isCurrent ? "page" : undefined}
                data-active={isCurrent}
                onClick={() => {
                  onSelectSibling(sibling.id);
                }}
              >
                {sibling.shortLabel}
              </button>
            );
          })
        ) : (
          <Menu.Root>
            <Menu.Trigger className="ar-opt-counter" title="Jump to artifact">
              <span className="ui-sr-only">Jump to artifact, </span>
              <span>
                {safeIndex + 1} / {siblings.length}
              </span>
              <ChevronDownIcon aria-hidden="true" size={13} />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner
                className="ui-menu-positioner"
                side="top"
                sideOffset={6}
              >
                <Menu.Popup className="ui-menu">
                  {siblings.map((sibling, idx) => {
                    const isCurrent = sibling.id === currentArtifactId;
                    return (
                      <Menu.Item
                        key={sibling.id}
                        className="ui-menu-item"
                        onClick={() => {
                          onSelectSibling(sibling.id);
                        }}
                      >
                        <span className="ar-jump-num">{idx + 1}.</span>
                        <span className="ui-truncate">{sibling.title}</span>
                        {isCurrent ? (
                          <CheckIcon
                            aria-hidden="true"
                            size={14}
                            className="ar-jump-check"
                          />
                        ) : null}
                      </Menu.Item>
                    );
                  })}
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        )}
        <button
          type="button"
          className="ar-dock-btn ar-opt-step"
          aria-label="Next option"
          aria-keyshortcuts="."
          title="Next option (.)"
          data-testid="next-option"
          onClick={() => {
            stepSibling(1);
          }}
        >
          <ChevronRightIcon aria-hidden="true" size={16} strokeWidth={1.75} />
        </button>
      </div>
      <span className="ar-cv-sep" aria-hidden="true" />
    </>
  );
}
