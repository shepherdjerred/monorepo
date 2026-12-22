import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ProfileDefaultsSchema,
  ProfileListSchema,
  type ProfileDefaults,
  type ProfileList,
} from "#shared/api.ts";
import { UserSchema } from "#shared/contract.ts";
import { ShellUserContext } from "#client/shell/user.ts";
import type { GuideProfile } from "./guide-profiles.tsx";
import { ProfileActions, profileDefaultKinds } from "./profile-actions.tsx";

const owner = UserSchema.parse({
  id: "00000000-0000-4000-8000-000000000002",
  plexAccountId: "owner-1",
  displayName: "Owner",
  role: "owner",
  restricted: false,
  version: 1,
});

const IDS = {
  movies4k: "0000000f-0000-4000-8000-000000000001",
  moviesHd: "0000000f-0000-4000-8000-000000000002",
  series4k: "0000000f-0000-4000-8000-000000000003",
} as const;

const profiles: ProfileList = ProfileListSchema.parse([
  {
    id: IDS.movies4k,
    name: "Living room 4K — Movies",
    version: 7,
    rules: {
      qualities: ["WEBDL-1080p", "WEBDL-2160p"],
      rejectedCodecs: [],
      requiredAudioLanguages: ["en"],
      minimumBytes: 0,
      maximumBytes: 100_000_000_000,
      minimumScore: 0,
      tagScores: {},
      cutoffQuality: "WEBDL-2160p",
      cutoffScore: 3500,
    },
  },
  {
    id: IDS.moviesHd,
    name: "HD 1080p — Movies",
    version: 3,
    rules: {
      qualities: ["WEBDL-1080p"],
      rejectedCodecs: [],
      requiredAudioLanguages: ["en"],
      minimumBytes: 0,
      maximumBytes: 25_000_000_000,
      minimumScore: 0,
      tagScores: {},
      cutoffQuality: "WEBDL-1080p",
      cutoffScore: 3500,
    },
  },
]);

const defaults: ProfileDefaults = ProfileDefaultsSchema.parse([
  { kind: "movie", profileId: IDS.movies4k, version: 2 },
  { kind: "series", profileId: IDS.series4k, version: 1 },
]);

const guideProfiles: GuideProfile[] = [
  {
    id: IDS.movies4k,
    name: "Living room 4K — Movies",
    version: 7,
    kind: "movie",
    variant: "trash",
    revision: "a".repeat(40),
    contentHash: "b".repeat(64),
    lastSync: null,
    scoreOverrides: {},
  },
  {
    id: IDS.series4k,
    name: "Living room 4K — TV",
    version: 5,
    kind: "series",
    variant: "trash",
    revision: "c".repeat(40),
    contentHash: "d".repeat(64),
    lastSync: null,
    scoreOverrides: {},
  },
];

function renderActions(profileId: string, isManaged: boolean) {
  const profile = profiles.find((entry) => entry.id === profileId);
  if (profile === undefined) throw new Error(`Missing profile ${profileId}`);
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <ShellUserContext value={owner}>
        <ProfileActions
          profile={profile}
          defaults={defaults}
          guideProfiles={guideProfiles}
          isManaged={isManaged}
          onChanged={() => {
            /* noop */
          }}
        />
      </ShellUserContext>
    </QueryClientProvider>,
  );
}

describe("ProfileActions", () => {
  it("identifies which default slots a profile holds", () => {
    expect(profileDefaultKinds(IDS.movies4k, defaults)).toEqual(["movie"]);
    expect(profileDefaultKinds(IDS.series4k, defaults)).toEqual(["series"]);
    expect(profileDefaultKinds(IDS.moviesHd, defaults)).toEqual([]);
  });

  it("renders set-default and retire controls with native confirmation dialog for custom profiles", () => {
    const html = renderActions(IDS.moviesHd, false);
    expect(html).toContain("Set as default for Movies");
    expect(html).toContain("Set as default for TV &amp; Anime");
    expect(html).toContain("Retire profile");
    expect(html).toContain("<dialog");
    expect(html).toContain("Replacement living-room profile");
  });

  it("hides the default button for a slot the profile already holds and omits Retire for managed profiles", () => {
    const html = renderActions(IDS.movies4k, true);
    expect(html).not.toContain("Set as default for Movies");
    expect(html).toContain("Set as default for TV &amp; Anime");
    expect(html).not.toContain("Retire profile");
  });
});
