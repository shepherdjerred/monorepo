import type { DiscordChannelId } from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { WarningBanner } from "@scout-for-lol/design-system/domain/page/warning-banner";
import { channelName, plural } from "#src/lib/server/manage.ts";

/** Channels Scout has stopped being able to post in. */
export function PostingFailures(props: {
  failures: readonly {
    id: number;
    channelId: DiscordChannelId;
    consecutiveErrorCount: number;
  }[];
  channels: readonly { id: string; name: string }[];
  onUseAnother: ((fromChannelId: DiscordChannelId) => void) | undefined;
}) {
  const { onUseAnother } = props;
  return props.failures.map((failure) => (
    <WarningBanner
      key={failure.id}
      title={`Scout can’t post in ${channelName(props.channels, failure.channelId)}`}
      detail={`${plural(failure.consecutiveErrorCount, "post")} failed. It needs the Send Messages permission.`}
      {...(onUseAnother === undefined
        ? {}
        : {
            action: (
              <button
                type="button"
                aria-haspopup="dialog"
                className={chipVariants({ variant: "default" })}
                onClick={() => {
                  onUseAnother(failure.channelId);
                }}
              >
                Use another channel
              </button>
            ),
          })}
    />
  ));
}
