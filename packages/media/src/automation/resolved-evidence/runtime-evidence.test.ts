import { describe, it, expect, vi } from "vitest";
import snapshot from "#automation/resolved-evidence/fixtures/resolved-profiles.json";
import cases from "#automation/resolved-evidence/fixtures/source-parse.json";
import observations from "#automation/resolved-evidence/fixtures/regex-observations.json";
import { importResolvedProfiles } from "./profile-import.ts";
import { prepareResolvedEvidence, regexRequests } from "./runtime-evidence.ts";
import { evaluateRelease, chooseUpgrade } from "#domain/quality.ts";
import type { QualityProfile, ReleaseAttributes } from "#shared/contract.ts";
import { runRegexMatcher } from "./regex-process.ts";

function legacyEnvelope(
  resolved: NonNullable<QualityProfile["resolved"]>,
): QualityProfile {
  return {
    id: "profile",
    version: 1,
    resolved,
    qualities: ["ignored"],
    rejectedCodecs: [],
    requiredAudioLanguages: [],
    minimumBytes: 0,
    maximumBytes: 1,
    minimumScore: 999_999,
    tagScores: {},
    cutoffQuality: "ignored",
    cutoffScore: 999_999,
  };
}
describe("production resolved policy dispatch", () => {
  it("uses source parser plus exact regex observations through the real legacy-shaped policy entrypoint", () => {
    let compared = 0;
    for (const item of cases.cases) {
      const report = importResolvedProfiles(snapshot).find(
        (entry) => entry.source === item.source,
      );
      if (report === undefined) throw new Error("Missing fixture");
      for (const resolved of report.profiles) {
        const evidence = prepareResolvedEvidence(resolved, {
          id: "release",
          title: item.title,
          identityConfirmed: true,
          sizeBytes: 20_000_000_000,
          runtimeMinutes: 100,
          originalLanguage: "en",
          audioLanguages: ["en"],
          specialEpisode: false,
        });
        evidence.regex.observations = observations.observations.map(
          (entry) => ({
            ...entry,
            result:
              entry.result === "match"
                ? "match"
                : entry.result === "no_match"
                  ? "no_match"
                  : "unknown",
          }),
        );
        const candidate: ReleaseAttributes = {
          id: "release",
          title: item.title,
          providerId: "fixture",
          mediaIds: ["movie"],
          identityConfidence: "exact",
          quality: "ignored",
          codec: "H264",
          audioLanguages: ["en"],
          sizeBytes: 20_000_000_000,
          scoreTags: [],
          resolvedEvidence: evidence,
        };
        const result = evaluateRelease(candidate, legacyEnvelope(resolved), [
          "movie",
        ]);
        const expected = resolved.profile.formatItems.filter((format) =>
          item.matchedFormatIds.includes(format.format),
        );
        expect(result.score, item.title).toBe(
          expected.reduce((score, format) => score + format.score, 0),
        );
        expect(result.reasons).not.toContain("resolved_custom_format_unknown");
        expect(
          evaluateRelease(candidate, legacyEnvelope(resolved), ["other"])
            .accepted,
        ).toBe(false);
        if (regexRequests(resolved, evidence.release).length > 0) {
          evidence.regex.observations = [];
          expect(
            chooseUpgrade({
              candidate,
              current: null,
              profile: legacyEnvelope(resolved),
              mediaIds: ["movie"],
            }).upgrade,
          ).toBe(false);
        }
        compared += 1;
      }
    }
    expect(compared).toBe(64);
  });
  it("executes a validated child protocol on Node APIs and rejects runtime culture drift without leaking stderr", async () => {
    const response = {
      protocolVersion: 1,
      engine: "dotnet-ignorecase",
      runtimeVersion: "11.0.1",
      culture: "en-US",
      observations: [],
    };
    const command = [
      process.execPath,
      "-e",
      `process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(${JSON.stringify(JSON.stringify(response))}));`,
    ];
    expect(await runRegexMatcher(command, [])).toEqual(response);
    await expect(
      runRegexMatcher(
        [
          process.execPath,
          "-e",
          "process.stderr.write('private fixture detail');process.exit(3)",
        ],
        [],
      ),
    ).rejects.toThrow(
      /Regex (?:input pipe failed|matcher failed with exit code 3)/u,
    );
    await expect(
      runRegexMatcher(
        [
          process.execPath,
          "-e",
          `process.stdin.resume(); process.stdin.on('end',()=>process.stdout.write(${JSON.stringify(JSON.stringify({ ...response, culture: "tr-TR" }))}));`,
        ],
        [],
      ),
    ).rejects.toThrow("Regex culture mismatch");
  });

  it("logs structured timeout warnings without leaking private inputs when RegexOracle reports unknown or times out", async () => {
    const warnings: unknown[] = [];
    const warn = vi
      .spyOn(console, "warn")
      .mockImplementation((message: unknown) => {
        warnings.push(message);
      });
    try {
      const cleanResponse = {
        protocolVersion: 1,
        engine: "dotnet-ignorecase",
        runtimeVersion: "11.0.1",
        culture: "en-US",
        observations: [
          {
            pattern: "SECRET_PATTERN",
            value: "Private.Release.Title.2026",
            result: "no_match",
          },
        ],
      };
      await runRegexMatcher(
        [
          process.execPath,
          "-e",
          `process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(${JSON.stringify(JSON.stringify(cleanResponse))}));`,
        ],
        [{ pattern: "SECRET_PATTERN", value: "Private.Release.Title.2026" }],
      );
      expect(warnings).toHaveLength(0);

      const unknownResponse = {
        ...cleanResponse,
        observations: [
          {
            pattern: "SECRET_PATTERN",
            value: "Private.Release.Title.2026",
            result: "unknown",
          },
          {
            pattern: "OTHER_PATTERN",
            value: "Private.Release.Title.2026",
            result: "match",
          },
        ],
      };
      await runRegexMatcher(
        [
          process.execPath,
          "-e",
          `process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(${JSON.stringify(JSON.stringify(unknownResponse))}));`,
        ],
        [
          { pattern: "SECRET_PATTERN", value: "Private.Release.Title.2026" },
          { pattern: "OTHER_PATTERN", value: "Private.Release.Title.2026" },
        ],
      );
      expect(warnings).toHaveLength(1);
      const unknownLog = String(warnings[0]);
      expect(unknownLog).not.toContain("SECRET_PATTERN");
      expect(unknownLog).not.toContain("Private.Release.Title.2026");
      expect(JSON.parse(unknownLog)).toMatchObject({
        level: "warn",
        event: "media.regex_oracle.match_unknown",
        unknownCount: 1,
        requestCount: 2,
        matchTimeoutMs: 25,
        matchAttempts: 4,
      });

      await expect(
        runRegexMatcher(
          [process.execPath, "-e", "setTimeout(() => {}, 5000);"],
          [{ pattern: "SECRET_PATTERN", value: "Private.Release.Title.2026" }],
          { processTimeoutMs: 50 },
        ),
      ).rejects.toThrow("Regex matcher timed out");
      expect(warnings).toHaveLength(2);
      const timeoutLog = String(warnings[1]);
      expect(timeoutLog).not.toContain("SECRET_PATTERN");
      expect(timeoutLog).not.toContain("Private.Release.Title.2026");
      expect(JSON.parse(timeoutLog)).toMatchObject({
        level: "warn",
        event: "media.regex_oracle.process_timeout",
        requestCount: 1,
        processTimeoutMs: 50,
      });
    } finally {
      warn.mockRestore();
    }
  });
});
