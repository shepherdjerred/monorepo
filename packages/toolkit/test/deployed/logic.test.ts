import { test, expect, describe } from "vitest";
import { firstDigestWriter, isBumpSubject } from "#lib/deployed/git.ts";
import { podsForVersionKey } from "#lib/deployed/kubectl.ts";
import type { RunningPod } from "#lib/deployed/types.ts";

describe("isBumpSubject (NO_IMAGE / seed detection)", () => {
  test("true for version-bump commits", () => {
    expect(isBumpSubject("chore: bump image versions to 2.0.0-3637")).toBe(
      true,
    );
    expect(isBumpSubject("chore: bump pending image versions (#3136)")).toBe(
      true,
    );
  });

  test("false for hand-written / feature commits (seed digest)", () => {
    expect(
      isBumpSubject("feat(streambot): build first-party image + move deploy"),
    ).toBe(false);
    expect(isBumpSubject("fix(homelab): clarify streambot image config")).toBe(
      false,
    );
  });
});

describe("firstDigestWriter", () => {
  test("keeps the image-writing commit when a later bump removes the beta pin", () => {
    const writer = {
      sha: "image-build",
      subject: "chore: bump image versions to 2.0.0-1",
      patch: '+  "value": "2.0.0-1@sha256:old"',
    };
    const laterBetaBump = {
      sha: "new-beta-build",
      subject: "chore: bump pending image versions (#2)",
      patch:
        '-  "value": "2.0.0-1@sha256:old"\n+          "value": "2.0.0-2@sha256:new"',
    };
    const laterPromotion = {
      sha: "prod-promotion",
      subject: "chore: promote prod image",
      patch: '+  "value": "2.0.0-1@sha256:old"',
    };

    expect(
      firstDigestWriter([writer, laterBetaBump, laterPromotion], "sha256:old"),
    ).toEqual({ sha: "image-build", subject: writer.subject });
  });

  test("ignores a digest removal when there is no added occurrence", () => {
    expect(
      firstDigestWriter(
        [
          {
            sha: "remove",
            subject: "chore: bump pending image versions (#2)",
            patch: '-  "value": "2.0.0-1@sha256:old"',
          },
        ],
        "sha256:old",
      ),
    ).toBeNull();
  });
});

const pod = (
  image: string,
  imageID: string,
  digest: string | null,
): RunningPod => ({
  namespace: "ns",
  pod: "p",
  container: "c",
  image,
  imageID,
  digest,
});

describe("podsForVersionKey (imageID matching, gotcha #5/#6)", () => {
  test("matches when repo path is only in imageID (bare config sha in .image)", () => {
    const pods = [
      pod(
        "sha256:3d11a728",
        "docker.io/shepherdjerred/streambot@sha256:7b7dcd2c",
        "sha256:7b7dcd2c",
      ),
      pod(
        "docker.io/tailscale/tailscale:v1.96.5",
        "docker.io/tailscale/tailscale@sha256:dead",
        "sha256:dead",
      ),
    ];
    const matched = podsForVersionKey(pods, "shepherdjerred/streambot");
    expect(matched.length).toBe(1);
    expect(matched[0]?.digest).toBe("sha256:7b7dcd2c");
  });

  test("ignores the /beta|/prod variant suffix when matching the image path", () => {
    const pods = [
      pod(
        "docker.io/shepherdjerred/scout-for-lol:2.0.0-3637",
        "docker.io/shepherdjerred/scout-for-lol@sha256:d654e238",
        "sha256:d654e238",
      ),
    ];
    expect(
      podsForVersionKey(pods, "shepherdjerred/scout-for-lol/beta").length,
    ).toBe(1);
    expect(
      podsForVersionKey(pods, "shepherdjerred/scout-for-lol/prod").length,
    ).toBe(1);
  });
});
