import type { ModelOption } from "@shepherdjerred/iris-protocol/sessions";
import {
  createElement,
  useCallback,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useIsMobileViewport } from "#src/features/mobile/mobile-hooks.ts";
import { useLiveSheetDrag } from "#src/features/mobile/use-sheet-drag.ts";
import {
  closeAnimatedPopover,
  getEnabledMenuItems,
  useMenuKeyboardAndToggle,
} from "#src/features/shell/menu-hooks.tsx";

export type PickerMenuOption = {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
};

export type PickerMenuGroup = {
  readonly label?: string;
  readonly options: readonly PickerMenuOption[];
};

const PROVIDER_ORDER: readonly {
  readonly id: ModelOption["provider"];
  readonly label: string;
}[] = [
  { id: "anthropic", label: "Anthropic" },
  { id: "openai", label: "OpenAI" },
  { id: "google", label: "Google" },
];

export function supportsBaseSelect(): boolean {
  return (
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    CSS.supports("appearance", "base-select")
  );
}

export function NativeSelectMenu(props: {
  readonly id: string;
  readonly name: string;
  readonly className: string;
  readonly ariaLabel: string;
  readonly value: string;
  readonly groups: readonly PickerMenuGroup[];
  readonly onSelect: (value: string) => void;
}) {
  return (
    <select
      id={props.id}
      name={props.name}
      className={props.className}
      aria-label={props.ariaLabel}
      value={props.value}
      onChange={(event) => {
        props.onSelect(event.target.value);
      }}
    >
      <button type="button">{createElement("selectedcontent")}</button>
      {props.groups.map((group) => (
        <optgroup
          key={group.label ?? "options"}
          label={group.label ?? "Options"}
        >
          {group.options.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

export function groupModelsByProvider(
  models: readonly ModelOption[],
): PickerMenuGroup[] {
  const groups: PickerMenuGroup[] = [];
  for (const provider of PROVIDER_ORDER) {
    const matching = models.filter((m) => m.provider === provider.id);
    if (matching.length > 0) {
      groups.push({
        label: provider.label,
        options: matching.map((m) => ({ value: m.id, label: m.displayName })),
      });
    }
  }
  return groups;
}

function positionFallbackMenu(
  trigger: HTMLButtonElement,
  popover: HTMLDivElement,
  placement: "up" | "down",
): void {
  if (
    typeof globalThis.matchMedia === "function" &&
    globalThis.matchMedia("(max-width: 640px)").matches
  ) {
    popover.style.left = "";
    popover.style.top = "";
    return;
  }
  if (CSS.supports("position-area: block-end")) return;
  const rect = trigger.getBoundingClientRect();
  const w = popover.offsetWidth || 200;
  const h = popover.offsetHeight || 220;
  const left = Math.min(
    Math.max(8, placement === "up" ? rect.right - w : rect.left),
    Math.max(8, window.innerWidth - w - 8),
  );
  const preferredTop = placement === "up" ? rect.top - h - 6 : rect.bottom + 6;
  const top = Math.min(
    Math.max(8, preferredTop),
    Math.max(8, window.innerHeight - h - 8),
  );
  popover.style.left = `${String(Math.round(left))}px`;
  popover.style.top = `${String(Math.round(top))}px`;
}

function togglePopoverFallback(
  popover: HTMLDivElement,
  trigger: HTMLButtonElement,
): void {
  if (popover.matches(":popover-open")) {
    closeAnimatedPopover(popover);
    return;
  }
  const showFn: unknown = Reflect.get(popover, "showPopover");
  if (typeof showFn !== "function") return;
  try {
    Reflect.apply(showFn, popover, [{ source: trigger }]);
  } catch {
    Reflect.apply(showFn, popover, []);
  }
}

export function PickerMenu({
  id,
  ariaLabel,
  headerLabel,
  triggerTitle,
  triggerClassName = "iris-picker-trigger",
  triggerContent,
  groups,
  value,
  placement = "up",
  onSelect,
}: {
  readonly id?: string;
  readonly ariaLabel: string;
  readonly headerLabel?: string;
  readonly triggerTitle?: string;
  readonly triggerClassName?: string;
  readonly triggerContent: ReactNode;
  readonly groups: readonly PickerMenuGroup[];
  readonly value: string;
  readonly placement?: "up" | "down";
  readonly onSelect: (nextValue: string) => void;
}) {
  const reactId = useId();
  const triggerId = id ?? `iris-picker-trigger-${reactId}`;
  const menuId = `iris-picker-menu-${reactId}`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const enterOnOpenRef = useRef(false);
  const pointerPressedRef = useRef(false);
  const [open, setOpen] = useState(false);
  const isMobile = useIsMobileViewport();

  const dragProps = useLiveSheetDrag({
    sheetRef: popoverRef,
    onClose: () => {
      popoverRef.current?.hidePopover();
    },
    enabled: isMobile,
  });

  const onFallbackPosition = useCallback(() => {
    if (triggerRef.current !== null && popoverRef.current !== null) {
      positionFallbackMenu(triggerRef.current, popoverRef.current, placement);
    }
  }, [placement]);

  useMenuKeyboardAndToggle({
    popoverRef,
    groupRef,
    enterOnOpenRef,
    onOpenChange: setOpen,
    onFallbackPosition,
  });

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const popover = popoverRef.current;
      const group = groupRef.current;
      if (popover === null || group === null) return;
      if (popover.matches(":popover-open")) {
        getEnabledMenuItems(group)[0]?.focus({ preventScroll: true });
      } else {
        enterOnOpenRef.current = true;
        triggerRef.current?.click();
      }
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      enterOnOpenRef.current = true;
    }
  };

  const hasInvokers =
    typeof HTMLButtonElement !== "undefined" &&
    "commandForElement" in HTMLButtonElement.prototype;

  const triggerAttrs: Record<string, string> = hasInvokers
    ? { commandfor: menuId, command: "toggle-popover" }
    : {};
  const groupAttrs: Record<string, string> = {
    focusgroup: "menu nomemory",
  };

  return (
    <>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className={triggerClassName}
        aria-label={ariaLabel}
        title={triggerTitle}
        aria-haspopup="menu"
        aria-expanded={open}
        data-value={value}
        onPointerDown={() => {
          pointerPressedRef.current = true;
          enterOnOpenRef.current = false;
        }}
        onKeyDown={handleTriggerKeyDown}
        onClick={() => {
          if (!pointerPressedRef.current) {
            enterOnOpenRef.current = true;
          }
          pointerPressedRef.current = false;
          if (
            !hasInvokers &&
            popoverRef.current !== null &&
            triggerRef.current !== null
          ) {
            togglePopoverFallback(popoverRef.current, triggerRef.current);
          }
        }}
        {...triggerAttrs}
      >
        {triggerContent}
      </button>
      <div
        ref={popoverRef}
        id={menuId}
        popover="auto"
        className={
          placement === "up"
            ? "iris-menu-pop iris-menu-pop-up"
            : "iris-menu-pop"
        }
      >
        <div className="iris-sheet-grabber-bar" {...dragProps}>
          <span className="iris-sheet-grabber" aria-hidden="true" />
        </div>
        {headerLabel === undefined ? null : (
          <div className="iris-retry-menu-header">{headerLabel}</div>
        )}
        <div
          ref={groupRef}
          className="iris-menu-list"
          aria-labelledby={triggerId}
          {...groupAttrs}
        >
          {groups.map((group, idx) => (
            <div
              key={group.label ?? String(idx)}
              role="group"
              aria-label={group.label ?? ariaLabel}
            >
              {idx > 0 ? (
                <hr aria-hidden="true" className="iris-menu-sep" />
              ) : null}
              {group.label === undefined ? null : (
                <div className="iris-menu-group-label" aria-hidden="true">
                  {group.label}
                </div>
              )}
              {group.options.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={opt.value === value}
                  className="iris-menu-item iris-menu-item-radio"
                  onClick={() => {
                    onSelect(opt.value);
                    closeAnimatedPopover(popoverRef.current);
                  }}
                >
                  {opt.description === undefined ? (
                    <span>{opt.label}</span>
                  ) : (
                    <span className="iris-menu-item-copy">
                      <span>{opt.label}</span>
                      <span className="iris-menu-item-desc">
                        {opt.description}
                      </span>
                    </span>
                  )}
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
