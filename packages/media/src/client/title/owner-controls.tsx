import type { MediaDetail } from "#shared/api.ts";
import type { MediaUser } from "#shared/contract.ts";
import { InteractiveSearchButton } from "./interactive-search.tsx";
import { UpgradeLockToggle } from "./variant-picker.tsx";

export function TitleOwnerControls({
  user,
  media,
  disabled,
}: {
  user: MediaUser;
  media: MediaDetail;
  disabled: boolean;
}) {
  if (user.role !== "owner") return null;
  return (
    <>
      <InteractiveSearchButton
        user={user}
        target={{
          mediaId: media.id,
          title: media.title,
          ...(media.seasonNumber === null
            ? {}
            : { seasonNumber: media.seasonNumber }),
          ...(media.episodeNumber === null
            ? {}
            : { episodeNumber: media.episodeNumber }),
        }}
        disabled={disabled}
      />
      <UpgradeLockToggle
        user={user}
        mediaId={media.id}
        upgradeLocked={media.intent?.upgradeLocked ?? false}
        disabled={disabled}
      />
    </>
  );
}
