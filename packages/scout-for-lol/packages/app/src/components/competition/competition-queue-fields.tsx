import {
  competitionQueueTypeToString,
  isCompetitionQueueCurrentlyAvailable,
  queuePostMatchNote,
  type CompetitionQueueType,
} from "@scout-for-lol/data";
import { Checkbox } from "@scout-for-lol/design-system/components/forms/checkbox";
import { FieldError } from "@scout-for-lol/design-system/components/forms/field";

export function CompetitionQueueFields(props: {
  name: string;
  value: CompetitionQueueType[];
  options: readonly CompetitionQueueType[];
  error: string | undefined;
  onBlur: () => void;
  onChange: (queues: CompetitionQueueType[]) => void;
}) {
  return (
    <fieldset
      className="m-0 grid min-w-0 gap-2 border-0 p-0 sm:grid-cols-2"
      aria-invalid={props.error !== undefined || undefined}
      aria-describedby={
        props.error === undefined ? undefined : "criteria-queues-error"
      }
    >
      <legend className="px-1 text-sm font-medium text-scout-ink">
        Queues
      </legend>
      {props.options.map((queue) => {
        const checked = props.value.includes(queue);
        const available = isCompetitionQueueCurrentlyAvailable(queue);
        // A mode can be live and still never publish results. Scoring reads
        // finished matches only, so such a competition stays empty.
        const postMatchNote =
          queue === "ALL" ? undefined : queuePostMatchNote(queue);
        return (
          <label
            key={queue}
            className="flex min-h-11 cursor-pointer items-start gap-2 rounded-md px-2 py-2 hover:bg-scout-hover"
          >
            <Checkbox
              name={props.name}
              value={queue}
              className="mt-0.5 shrink-0"
              checked={checked}
              onBlur={props.onBlur}
              onCheckedChange={(next) => {
                if (next === true) {
                  props.onChange(
                    queue === "ALL"
                      ? ["ALL"]
                      : [
                          ...props.value.filter((entry) => entry !== "ALL"),
                          queue,
                        ],
                  );
                  return;
                }
                const rest = props.value.filter((entry) => entry !== queue);
                if (rest.length > 0) props.onChange(rest);
              }}
            />
            <span className="flex flex-col text-sm text-scout-ink">
              <span>{competitionQueueTypeToString(queue)}</span>
              {available ? null : (
                <span className="text-xs text-scout-subtle">
                  Limited-time mode, not currently live
                </span>
              )}
              {postMatchNote === undefined ? null : (
                <span className="text-xs text-scout-subtle">
                  {postMatchNote}
                </span>
              )}
            </span>
          </label>
        );
      })}
      {props.error === undefined ? null : (
        <FieldError id="criteria-queues-error">{props.error}</FieldError>
      )}
    </fieldset>
  );
}
