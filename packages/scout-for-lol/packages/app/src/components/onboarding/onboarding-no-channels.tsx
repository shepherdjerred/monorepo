import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { PageState } from "@scout-for-lol/design-system/domain/profile/page-states";

/**
 * Blocking notice shown in the player / report / competition steps when Scout
 * can't see any channel it is allowed to post in, so the user never submits a
 * blank channel.
 */
export function OnboardingNoChannels(props: { onBack: () => void }) {
  return (
    <PageState
      kind="unavailable"
      id="setup-no-channels"
      title="No channel to post in"
      lead="Give Scout View Channel and Send Messages in a text channel."
      actions={
        <>
          <button
            type="button"
            className={chipVariants({ variant: "go" })}
            onClick={() => {
              globalThis.location.reload();
            }}
          >
            Refresh
          </button>
          <button
            type="button"
            className={chipVariants({ variant: "ghost" })}
            onClick={props.onBack}
          >
            Back
          </button>
        </>
      }
    />
  );
}
