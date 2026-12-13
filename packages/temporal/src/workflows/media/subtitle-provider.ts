import { patched, sleep } from "@temporalio/workflow";
import type { MediaNetworkActivities } from "@shepherdjerred/media/automation";

type Lookup = Awaited<ReturnType<MediaNetworkActivities["findMediaSubtitles"]>>;

/** A busy local lease has made no request. Recheck the same operation's authority
 * after the lease delay. Leave external throttles and uncertain downloads alone. */
export async function findWithSubtitleLease(find: () => Promise<Lookup>) {
  let result = await find();
  let remainingSeconds = 3600;
  for (let deferrals = 0; deferrals < 12; deferrals++) {
    if (
      result.status !== "waiting" ||
      result.reason !== "subtitle_provider_busy" ||
      !patched("media-subtitle-provider-lease-v1")
    )
      break;
    const delay = result.retryAfterSeconds;
    if (
      delay === undefined ||
      !Number.isInteger(delay) ||
      delay < 1 ||
      delay > 3600
    )
      throw new Error("Invalid subtitle provider lease delay");
    if (delay > remainingSeconds) break;
    remainingSeconds -= delay;
    await sleep(delay * 1000);
    result = await find();
  }
  return result;
}
