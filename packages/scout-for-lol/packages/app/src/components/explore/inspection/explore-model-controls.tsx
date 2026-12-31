import { EXPLORE_MODEL_OPTIONS, ExploreModelSchema } from "@scout-for-lol/data";
import type { ExploreModel } from "@scout-for-lol/data";
import { SlidersHorizontal } from "lucide-react";
import { Button } from "@scout-for-lol/design-system/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@scout-for-lol/design-system/components/overlays/popover";

/** The model and what is left to spend, for accounts that may pick a model. */
export function ExploreModelControls(props: {
  enabled: boolean;
  model: ExploreModel;
  chooseModel: (model: ExploreModel) => void;
  spending:
    | {
        userRemainingMicros: number;
        globalRemainingMicros: number;
        resetsAt: string;
      }
    | undefined;
}) {
  if (!props.enabled) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-11 !rounded-full text-scout-subtle"
          data-focus-ring-container
          aria-label="Model"
          title="Model"
        >
          <SlidersHorizontal className="size-5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Model"
        className="w-72 max-w-[calc(100vw-2rem)]"
      >
        <div className="space-y-3 p-2 text-sm">
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-scout-subtle">Model</span>
            <select
              name="model"
              aria-label="Explore model"
              value={props.model}
              onChange={(event) => {
                props.chooseModel(ExploreModelSchema.parse(event.target.value));
              }}
              className="h-10 rounded-md border border-scout-subtle/60 bg-scout-canvas px-2 text-scout-ink"
            >
              {EXPLORE_MODEL_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          {props.spending !== undefined && (
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
              <dt className="text-scout-subtle">Yours this month</dt>
              <dd className="text-right tabular-nums">
                ${(props.spending.userRemainingMicros / 1_000_000).toFixed(2)}{" "}
                left
              </dd>
              <dt className="text-scout-subtle">Shared</dt>
              <dd className="text-right tabular-nums">
                ${(props.spending.globalRemainingMicros / 1_000_000).toFixed(2)}{" "}
                left
              </dd>
              <dt className="text-scout-subtle">Resets</dt>
              <dd className="text-right">
                {new Date(props.spending.resetsAt).toLocaleDateString("en-US", {
                  month: "short",
                  day: "numeric",
                })}
              </dd>
            </dl>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
