import type { CoachOption, ExploreMessage } from "@scout-for-lol/data";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";

/**
 * The options of a multiple-choice coach answer: two to four labeled choices,
 * each with the one line that argues for it.
 *
 * They are offered, never commanded, so picking one is a question back to the
 * coach ("Tell me more about Ornn"), not a decision the page records. With no
 * handler (a shared or read-only transcript) they read as a plain list.
 */
export function ExploreCoachOptions(props: {
  readonly options: readonly CoachOption[];
  readonly onChoose?: ((question: string) => void) | undefined;
}) {
  const { options, onChoose } = props;
  return (
    <ul aria-label="Options" className="m-0 flex list-none flex-col gap-2 p-0">
      {options.map((option) => (
        <li key={option.label}>
          {onChoose === undefined ? (
            <div className="rounded-3xl bg-[var(--scout-surface-inset)] px-5 py-3">
              <div className="font-semibold">{option.label}</div>
              <div className="text-[0.9375rem] text-scout-subtle">
                {option.rationale}
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="w-full cursor-pointer rounded-3xl bg-[var(--scout-surface-inset)] px-5 py-3 text-left hover:bg-[var(--scout-surface-inset-strong)] focus-visible:outline-2 focus-visible:outline-offset-2"
              onClick={() => {
                onChoose(`Tell me more about ${option.label}`);
              }}
            >
              <span className="block font-semibold">{option.label}</span>
              <span className="block text-[0.9375rem] text-scout-subtle">
                {option.rationale}
              </span>
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * What an answer offers the reader to do next: its coach options, then its
 * suggested follow-up questions. Both are sent as the next turn, so both go
 * once a new turn starts or when nothing can send one.
 */
export function AssistantTurnChoices(props: {
  readonly message: Pick<ExploreMessage, "coachOptions" | "followUps">;
  readonly onFollowUp?: ((question: string) => void) | undefined;
}) {
  const { message, onFollowUp } = props;
  return (
    <>
      {message.coachOptions !== null && (
        <ExploreCoachOptions
          options={message.coachOptions}
          onChoose={onFollowUp}
        />
      )}
      {onFollowUp !== undefined && message.followUps.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {message.followUps.map((followUp) => (
            <Chip
              key={followUp}
              variant="ghost"
              className="!h-auto min-h-10 py-2 text-left !leading-snug !whitespace-normal"
              onClick={() => {
                onFollowUp(followUp);
              }}
            >
              {followUp}
            </Chip>
          ))}
        </div>
      )}
    </>
  );
}
