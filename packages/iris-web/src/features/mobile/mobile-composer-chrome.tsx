import type {
  ModelOption,
  SessionReasoningEffort,
} from "@shepherdjerred/iris-protocol/sessions";
import {
  Camera,
  Check,
  ChevronDown,
  FileUp,
  Image as ImageIcon,
  Plus,
  ScanLine,
} from "lucide-react";
import {
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useLongPress } from "#src/features/mobile/mobile-hooks.ts";
import { MobileSheetDialog } from "#src/features/mobile/mobile-sheet.tsx";
import { groupModelsByProvider } from "#src/features/shell/picker-menu.tsx";
import type { IrisProviderLimits } from "@shepherdjerred/iris-protocol/provider-limits";

const RING_RADIUS = 10.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const DEFAULT_CONTEXT_WINDOW_TOKENS = 200_000;
type EffortTier = Exclude<SessionReasoningEffort, "auto">;
const DEFAULT_EFFORT_TIERS: readonly EffortTier[] = ["low", "medium", "high"];
const EFFORT_CHIP_LABELS: Readonly<Record<SessionReasoningEffort, string>> = {
  auto: "Auto",
  low: "Low",
  medium: "Med",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
};
function formatShortModelLabel(displayName: string): string {
  return displayName.replace(/^Claude\s+/u, "");
}
export function MobileContextRingButton(props: {
  readonly contextTokens: number | null;
  readonly contextXlThreshold: number | null;
  readonly contextNearXl: boolean;
  readonly onOpenContext: () => void;
}) {
  const { contextTokens, contextXlThreshold, contextNearXl } = props;
  const denom =
    contextXlThreshold !== null && contextXlThreshold > 0
      ? contextXlThreshold
      : DEFAULT_CONTEXT_WINDOW_TOKENS;
  const pct =
    contextTokens === null
      ? null
      : Math.min(100, Math.round((contextTokens / denom) * 100));
  const offset =
    pct === null ? RING_CIRCUMFERENCE : RING_CIRCUMFERENCE * (1 - pct / 100);
  const ariaLabel =
    pct === null
      ? "Usage"
      : `${String(pct)}% context usage${contextNearXl ? ", approaching XL threshold" : ""}`;
  const title =
    pct === null
      ? "Usage — context tokens and API spend"
      : contextXlThreshold === null
        ? `Usage (${String(pct)}% of 200k window)`
        : `Usage (${String(pct)}% of standard tier before XL surcharge)`;
  return (
    <button
      type="button"
      className="iris-icon-btn iris-context-ring-btn"
      data-warn={contextNearXl ? "true" : "false"}
      aria-label={ariaLabel}
      data-iris-tooltip={title}
      onClick={props.onOpenContext}
    >
      <svg
        className="iris-context-ring-svg"
        width="26"
        height="26"
        viewBox="0 0 26 26"
        aria-hidden="true"
      >
        <circle
          className="iris-context-ring-track"
          cx="13"
          cy="13"
          r={RING_RADIUS}
        />
        <circle
          className="iris-context-ring-fill"
          cx="13"
          cy="13"
          r={RING_RADIUS}
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={offset}
        />
      </svg>
      <span className="iris-context-ring-label" aria-hidden="true">
        {pct === null ? "–" : String(pct)}
      </span>
    </button>
  );
}

const EFFORT_ARROW_STEP: Readonly<Record<string, number>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};
function moveEffortFocus(
  event: KeyboardEvent<HTMLButtonElement>,
  index: number,
  options: readonly SessionReasoningEffort[],
  onSelect: (effort: SessionReasoningEffort) => void,
): void {
  const delta = EFFORT_ARROW_STEP[event.key] ?? 0;
  if (delta === 0) return;
  event.preventDefault();
  const nextIndex = (index + delta + options.length) % options.length;
  const nextEffort = options[nextIndex];
  if (nextEffort !== undefined) onSelect(nextEffort);
  const nextBtn = event.currentTarget.parentElement
    ?.querySelectorAll('button[role="radio"]')
    .item(nextIndex);
  if (nextBtn instanceof HTMLButtonElement) nextBtn.focus();
}
export function MobileModelEffortControl(props: {
  readonly models: readonly ModelOption[];
  readonly selectedModelId: string;
  readonly reasoningEffort: SessionReasoningEffort;
  readonly providerLimits?: IrisProviderLimits | undefined;
  readonly onSelectModel: (id: string) => void;
  readonly onSelectReasoningEffort: (effort: SessionReasoningEffort) => void;
}) {
  const [open, setOpen] = useState(false);
  const closeSheet = () => {
    setOpen(false);
  };
  const activeModel = props.models.find((m) => m.id === props.selectedModelId);
  const modelGroups = groupModelsByProvider(props.models, props.providerLimits);
  const tiers: readonly EffortTier[] =
    activeModel?.effortTiers !== undefined && activeModel.effortTiers.length > 0
      ? activeModel.effortTiers
      : DEFAULT_EFFORT_TIERS;
  const effectiveEffort: SessionReasoningEffort =
    props.reasoningEffort === "auto" || tiers.includes(props.reasoningEffort)
      ? props.reasoningEffort
      : "auto";
  const effortOptions: readonly SessionReasoningEffort[] = ["auto", ...tiers];
  const shortLabel = formatShortModelLabel(
    activeModel?.displayName ?? props.selectedModelId,
  );
  const effortLabel = EFFORT_CHIP_LABELS[effectiveEffort];
  return (
    <>
      <button
        type="button"
        className="iris-mobile-model-chip"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${shortLabel} ${effortLabel} — change model and thinking effort`}
        onClick={() => {
          setOpen(true);
        }}
      >
        <span className="iris-mobile-model-chip-label">{shortLabel}</span>
        <span className="iris-mobile-model-chip-sep" aria-hidden="true">
          ·
        </span>
        <span className="iris-mobile-model-chip-effort">{effortLabel}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      <MobileSheetDialog
        open={open}
        title="Model & thinking"
        onClose={closeSheet}
      >
        <div className="iris-menu-group-label" aria-hidden="true">
          Thinking effort
        </div>
        <div
          className="iris-mobile-effort-seg"
          role="radiogroup"
          aria-label="Thinking effort"
        >
          {effortOptions.map((tier, index) => (
            <button
              key={tier}
              type="button"
              role="radio"
              aria-checked={tier === effectiveEffort}
              className="iris-mobile-effort-btn"
              onClick={() => {
                props.onSelectReasoningEffort(tier);
              }}
              onKeyDown={(e) => {
                moveEffortFocus(
                  e,
                  index,
                  effortOptions,
                  props.onSelectReasoningEffort,
                );
              }}
            >
              {EFFORT_CHIP_LABELS[tier]}
            </button>
          ))}
        </div>
        {modelGroups.length > 0 ? (
          <div className="iris-menu-list iris-sheet-actions">
            {modelGroups.map((group) => (
              <div
                key={group.label ?? "models"}
                role="group"
                aria-label={group.label ?? "Models"}
              >
                <hr aria-hidden="true" className="iris-menu-sep" />
                {group.label === undefined ? null : (
                  <div
                    className="iris-menu-group-label iris-menu-group-head"
                    aria-hidden="true"
                  >
                    <span>{group.label}</span>
                    {group.statusLabel === undefined ? null : (
                      <span
                        className="iris-menu-group-status"
                        data-tone={group.statusTone}
                      >
                        {group.statusLabel}
                      </span>
                    )}
                  </div>
                )}
                {group.options.map((opt) => {
                  const selected = opt.value === props.selectedModelId;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      className="iris-menu-item iris-sheet-action-item"
                      aria-pressed={selected}
                      disabled={opt.disabled}
                      onClick={() => {
                        if (opt.disabled === true) return;
                        props.onSelectModel(opt.value);
                        closeSheet();
                      }}
                    >
                      <span>{opt.label}</span>
                      {selected ? (
                        <Check
                          size={16}
                          aria-hidden="true"
                          className="iris-sheet-pill"
                        />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        ) : null}
      </MobileSheetDialog>
    </>
  );
}

type AttachSourceKey = "camera" | "photos" | "files";
type AttachSource = {
  readonly key: AttachSourceKey;
  readonly label: string;
  readonly icon: ReactNode;
  readonly accept: string;
  readonly capture?: "environment";
  readonly multiple?: boolean;
};
export function MobileAttachControl(props: {
  readonly acceptFiles: string;
  readonly disabled: boolean;
  readonly onUploadFiles: (files: readonly File[]) => void;
  readonly onScanDocument?: (() => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const closeSheet = () => {
    setOpen(false);
  };
  const inputRefs = useRef<
    Partial<Record<AttachSourceKey, HTMLInputElement | null>>
  >({});
  const triggerInput = (key: AttachSourceKey) => {
    inputRefs.current[key]?.click();
  };
  const { consumeSuppressedClick, ...longPressProps } = useLongPress(() => {
    triggerInput("photos");
  }, props.disabled);
  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files ? [...event.target.files] : [];
    event.target.value = "";
    if (files.length > 0) props.onUploadFiles(files);
  };
  const sources: readonly AttachSource[] = [
    {
      key: "camera",
      label: "Take Photo",
      icon: <Camera size={16} aria-hidden="true" />,
      accept: "image/*",
      capture: "environment",
    },
    {
      key: "photos",
      label: "Photo Library",
      icon: <ImageIcon size={16} aria-hidden="true" />,
      accept: "image/*,video/*",
      multiple: true,
    },
    {
      key: "files",
      label: "Choose File",
      icon: <FileUp size={16} aria-hidden="true" />,
      accept: props.acceptFiles,
      multiple: true,
    },
  ];
  return (
    <>
      {sources.map((src) => (
        <input
          key={src.key}
          ref={(el) => {
            inputRefs.current[src.key] = el;
          }}
          type="file"
          accept={src.accept}
          capture={src.capture}
          multiple={src.multiple}
          className="visually-hidden"
          tabIndex={-1}
          aria-hidden="true"
          onChange={handleFileChange}
        />
      ))}
      <button
        type="button"
        className="iris-icon-btn iris-mobile-attach-btn"
        aria-label="Attach photo or file"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-iris-tooltip="Attach photo or file (hold for Photos)"
        disabled={props.disabled}
        {...longPressProps}
        onClick={() => {
          if (!consumeSuppressedClick()) setOpen(true);
        }}
      >
        <Plus size={18} aria-hidden="true" />
      </button>
      <MobileSheetDialog open={open} title="Attach" onClose={closeSheet}>
        <div className="iris-menu-list iris-sheet-actions">
          {props.onScanDocument === undefined ? null : (
            <button
              type="button"
              className="iris-menu-item iris-sheet-action-item"
              onClick={() => {
                closeSheet();
                props.onScanDocument?.();
              }}
            >
              <ScanLine size={16} aria-hidden="true" />
              <span>Scan Document</span>
            </button>
          )}
          {sources.map(({ key, label, icon }) => (
            <button
              key={key}
              type="button"
              className="iris-menu-item iris-sheet-action-item"
              onClick={() => {
                closeSheet();
                triggerInput(key);
              }}
            >
              {icon}
              <span>{label}</span>
            </button>
          ))}
        </div>
      </MobileSheetDialog>
    </>
  );
}
