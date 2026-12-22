import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  CommandResultSchema,
  type ProfileDefaults,
  type ProfileList,
} from "#shared/api.ts";
import type { QualityGuideKind } from "#shared/quality-guide/contract.ts";
import { queryClient, writeApi } from "#client/api.ts";
import { useUser } from "#client/shell/user.ts";
import { Button } from "#client/ui/button.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { ConfirmDialog } from "#client/ui/confirm-dialog.tsx";
import { Callout } from "#client/ui/feedback.tsx";
import { SelectField } from "#client/ui/forms/field.tsx";
import type { GuideProfile } from "./guide-profiles.tsx";
import styles from "./quality.module.css";

const cx = classNames(styles);

type Profile = ProfileList[number];

function RetireProfileDialog({
  dialogRef,
  profile,
  retireKind,
  resolvedReplacementId,
  matchingReplacements,
  onKindChange,
  onReplacementChange,
  onConfirm,
}: {
  dialogRef: React.RefObject<HTMLDialogElement | null>;
  profile: Profile;
  retireKind: QualityGuideKind;
  resolvedReplacementId: string;
  matchingReplacements: readonly GuideProfile[];
  onKindChange: (kind: QualityGuideKind) => void;
  onReplacementChange: (id: string) => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      ref={dialogRef}
      title={`Retire ${profile.name}?`}
      confirmLabel="Retire profile"
      danger
      onConfirm={onConfirm}
    >
      <p>
        Retiring hides this profile from new requests and migrates idle titles
        using it to the living-room guide profile you choose below.
      </p>
      <div className={cx("retireFields")}>
        <SelectField
          label="Media type covered by this profile"
          name={`retire-kind-${profile.id}`}
          value={retireKind}
          onChange={(event) => {
            onKindChange(event.target.value === "series" ? "series" : "movie");
          }}
        >
          <option value="movie">Movies</option>
          <option value="series">TV &amp; Anime</option>
        </SelectField>
        {matchingReplacements.length === 0 ? (
          <Callout tone="warn">
            Create a living-room guide profile for{" "}
            {retireKind === "movie" ? "Movies" : "TV"} above before retiring
            this profile.
          </Callout>
        ) : (
          <SelectField
            label="Replacement living-room profile"
            name={`retire-replacement-${profile.id}`}
            value={resolvedReplacementId}
            onChange={(event) => {
              onReplacementChange(event.target.value);
            }}
          >
            {matchingReplacements.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name} (version {String(entry.version)})
              </option>
            ))}
          </SelectField>
        )}
      </div>
    </ConfirmDialog>
  );
}

function ProfileActionCallouts({
  profileName,
  retireBlocked,
  setDefaultError,
  retireError,
}: {
  profileName: string;
  retireBlocked: string | null;
  setDefaultError: Error | null;
  retireError: Error | null;
}) {
  return (
    <>
      {retireBlocked !== null && <Callout tone="warn">{retireBlocked}</Callout>}
      {setDefaultError !== null && (
        <Callout tone="danger">
          The default was not changed. {setDefaultError.message}
        </Callout>
      )}
      {retireError !== null && (
        <Callout tone="danger">
          {profileName} was not retired. {retireError.message}
        </Callout>
      )}
    </>
  );
}

/** Which default slots this profile currently holds. */
export function profileDefaultKinds(
  profileId: string,
  defaults: ProfileDefaults | undefined,
): QualityGuideKind[] {
  return (defaults ?? [])
    .filter((row) => row.profileId === profileId)
    .map((row) => row.kind);
}

/**
 * Set-default and retire controls for custom (and non-managed) quality profiles.
 * Wired to `PUT /api/v1/admin/profile-defaults/:kind` and
 * `POST /api/v1/admin/profiles/:id/retire`.
 */
export function ProfileActions({
  profile,
  defaults,
  guideProfiles,
  isManaged,
  onChanged,
}: {
  profile: Profile;
  defaults: ProfileDefaults | undefined;
  guideProfiles: readonly GuideProfile[] | undefined;
  isManaged: boolean;
  onChanged: (message: string) => void;
}) {
  const user = useUser();
  const retireDialog = useRef<HTMLDialogElement>(null);
  const [retireKind, setRetireKind] = useState<QualityGuideKind>("movie");
  const [replacementId, setReplacementId] = useState("");
  const [retireBlocked, setRetireBlocked] = useState<string | null>(null);

  const defaultKinds = profileDefaultKinds(profile.id, defaults);
  const isMovieDefault = defaultKinds.includes("movie");
  const isSeriesDefault = defaultKinds.includes("series");
  const isAnyDefault = defaultKinds.length > 0;
  const matchingReplacements = (guideProfiles ?? []).filter(
    (entry) => entry.kind === retireKind && entry.id !== profile.id,
  );
  const resolvedReplacementId = matchingReplacements.some(
    (entry) => entry.id === replacementId,
  )
    ? replacementId
    : (matchingReplacements[0]?.id ?? "");

  const setDefault = useMutation({
    mutationFn: (kind: QualityGuideKind) => {
      const current = defaults?.find((row) => row.kind === kind);
      return writeApi({
        actorId: user.id,
        path: `/admin/profile-defaults/${kind}`,
        method: "PUT",
        body: {
          profileId: profile.id,
          expectedVersion: current?.version ?? 0,
        },
        schema: CommandResultSchema,
      });
    },
    onSuccess: async (_result, kind) => {
      setRetireBlocked(null);
      onChanged(
        `${profile.name} is now the default for new ${kind === "movie" ? "movie" : "TV & anime"} requests.`,
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["profile-defaults"] }),
        queryClient.invalidateQueries({ queryKey: ["profiles"] }),
      ]);
    },
  });

  const retire = useMutation({
    mutationFn: () =>
      writeApi({
        actorId: user.id,
        path: `/admin/profiles/${encodeURIComponent(profile.id)}/retire`,
        body: {
          expectedVersion: profile.version,
          replacementId: resolvedReplacementId,
          kind: retireKind,
        },
        schema: CommandResultSchema,
      }),
    onSuccess: async () => {
      onChanged(`${profile.name} was retired.`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["profiles"] }),
        queryClient.invalidateQueries({ queryKey: ["profile-defaults"] }),
        queryClient.invalidateQueries({ queryKey: ["quality-guide"] }),
      ]);
    },
  });

  function openRetire() {
    if (isAnyDefault) {
      setRetireBlocked(
        "Change the library default before retiring this profile.",
      );
      return;
    }
    setRetireBlocked(null);
    retire.reset();
    retireDialog.current?.showModal();
  }

  return (
    <div className={cx("profileActions")}>
      <div className={cx("profileActionRow")}>
        {!isMovieDefault && (
          <Button
            busy={setDefault.isPending && setDefault.variables === "movie"}
            disabled={setDefault.isPending || retire.isPending}
            onClick={() => {
              setDefault.mutate("movie");
            }}
          >
            Set as default for Movies
          </Button>
        )}
        {!isSeriesDefault && (
          <Button
            busy={setDefault.isPending && setDefault.variables === "series"}
            disabled={setDefault.isPending || retire.isPending}
            onClick={() => {
              setDefault.mutate("series");
            }}
          >
            Set as default for TV &amp; Anime
          </Button>
        )}
        {!isManaged && (
          <Button
            variant="danger"
            busy={retire.isPending}
            disabled={setDefault.isPending || retire.isPending}
            onClick={openRetire}
          >
            Retire profile
          </Button>
        )}
      </div>
      <ProfileActionCallouts
        profileName={profile.name}
        retireBlocked={retireBlocked}
        setDefaultError={setDefault.error}
        retireError={retire.error}
      />
      {!isManaged && (
        <RetireProfileDialog
          dialogRef={retireDialog}
          profile={profile}
          retireKind={retireKind}
          resolvedReplacementId={resolvedReplacementId}
          matchingReplacements={matchingReplacements}
          onKindChange={(kind) => {
            setRetireKind(kind);
            setReplacementId("");
          }}
          onReplacementChange={setReplacementId}
          onConfirm={() => {
            if (resolvedReplacementId !== "") retire.mutate();
          }}
        />
      )}
    </div>
  );
}
