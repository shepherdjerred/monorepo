import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import { describe, expect, test } from "vitest";
import { resolveUpstreamRegistryInfo } from "./registry-resolver.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

const FIXED_NOW = new Date("2026-12-07T20:00:00.000Z");

function makeCandidate(
  overrides: Partial<ResolvedRenovateCandidate> & {
    readonly packageName: string;
    readonly ecosystem: string;
  },
): ResolvedRenovateCandidate {
  return {
    targetVersion: "1.0.0",
    runningVersion: null,
    pinnedVersion: "0.9.0",
    effectiveFromVersion: "0.9.0",
    consumers: [],
    updateType: "minor",
    cacheKey: "test-key",
    ...overrides,
  };
}

function requestUrl(input: string | URL): string {
  return typeof input === "string" ? input : input.href;
}

const npmRouterFetch: Fetch = async (input) => {
  if (
    requestUrl(input) ===
    "https://registry.npmjs.org/@tanstack%2Freact-router/1.120.0"
  ) {
    return Response.json({
      homepage: "https://tanstack.com/router",
      repository: {
        type: "git",
        url: "git+https://github.com/TanStack/router.git",
        directory: "packages/react-router",
      },
    });
  }
  return new Response("not found", { status: 404 });
};

const pypiAndCratesFetch: Fetch = async (input) => {
  const url = requestUrl(input);
  if (url === "https://pypi.org/pypi/pydantic/2.12.5/json") {
    return Response.json({
      info: {
        project_urls: {
          Source: "https://github.com/pydantic/pydantic",
          Changelog: "https://docs.pydantic.dev/latest/changelog/",
        },
      },
    });
  }
  if (url === "https://pypi.org/pypi/httpx/json") {
    return Response.json({
      info: {
        home_page: "https://www.python-httpx.org/",
        project_urls: {
          Source: "https://github.com/encode/httpx",
          "Release Notes":
            "https://github.com/encode/httpx/blob/master/CHANGELOG.md",
        },
      },
    });
  }
  if (url === "https://crates.io/api/v1/crates/sha2") {
    return Response.json({
      crate: { repository: "https://github.com/RustCrypto/hashes" },
    });
  }
  return new Response("not found", { status: 404 });
};

describe("registry-resolver package registries", () => {
  test.each([undefined, "https://github.com/tanstack/router"])(
    "captures npm repository.directory and registry link with source URL %s",
    async (sourceUrl) => {
      const info = await resolveUpstreamRegistryInfo({
        candidate: makeCandidate({
          packageName: "@tanstack/react-router",
          ecosystem: "npm",
          targetVersion: "1.120.0",
          sourceUrl,
        }),
        fetchImpl: npmRouterFetch,
        now: FIXED_NOW,
      });

      expect(info.githubRepo?.owner.toLowerCase()).toBe("tanstack");
      expect(info.githubRepo?.name).toBe("router");
      expect(info.repoDirectory).toBe("packages/react-router");
      expect(info.registryUrl).toBe(
        "https://www.npmjs.com/package/@tanstack/react-router",
      );
      expect(info.bestLinks?.some((l) => l.kind === "repo")).toBe(true);
      expect(
        info.bestLinks?.some((l) => l.url.startsWith("https://www.npmjs.com/")),
      ).toBe(false);
      expect(info.attempts?.[0]?.outcome).toBe("hit");
    },
  );

  test("retains an explicit npm source without a directory from a different repo", async () => {
    const info = await resolveUpstreamRegistryInfo({
      candidate: makeCandidate({
        packageName: "@tanstack/react-router",
        ecosystem: "npm",
        targetVersion: "1.120.0",
        sourceUrl: "https://github.com/remix-run/react-router",
      }),
      fetchImpl: npmRouterFetch,
      now: FIXED_NOW,
    });

    expect(info.githubRepo).toEqual({
      owner: "remix-run",
      name: "react-router",
    });
    expect(info.repoDirectory).toBeUndefined();
  });

  test("reads the exact PyPI version's changelog when the source repo is already known", async () => {
    const info = await resolveUpstreamRegistryInfo({
      candidate: makeCandidate({
        packageName: "pydantic",
        ecosystem: "pypi",
        sourceUrl: "https://github.com/pydantic/pydantic",
        targetVersion: "v2.12.5",
      }),
      fetchImpl: pypiAndCratesFetch,
      now: FIXED_NOW,
    });

    expect(info.githubRepo).toEqual({ owner: "pydantic", name: "pydantic" });
    expect(info.changelogUrl).toBe(
      "https://docs.pydantic.dev/latest/changelog/",
    );
    expect(info.bestLinks).toContainEqual({
      kind: "changelog",
      label: "Changelog",
      url: info.changelogUrl,
    });
  });

  test("does not reuse a declared changelog as the upstream homepage", async () => {
    const info = await resolveUpstreamRegistryInfo({
      candidate: makeCandidate({
        packageName: "encode/httpx",
        ecosystem: "github-tags",
        changelogUrl:
          "https://github.com/encode/httpx/blob/master/CHANGELOG.md",
      }),
      now: FIXED_NOW,
    });

    expect(info.githubRepo).toEqual({ owner: "encode", name: "httpx" });
    expect(info.homepageUrl).toBeUndefined();
  });

  test("resolves Maven Central POM for bluemap-api and ignores ${...} placeholders", async () => {
    const pomXml = `<?xml version="1.0" encoding="UTF-8"?>
<project>
  <url>\${project.homepage}</url>
  <licenses><license><url>https://opensource.org/licenses/MIT</url></license></licenses>
  <scm>
    <url>https://github.com/BlueMap-Minecraft/BlueMapAPI</url>
  </scm>
</project>`;
    const fakeFetch: Fetch = async (input) => {
      const url = requestUrl(input);
      if (
        url ===
        "https://repo1.maven.org/maven2/de/bluecolored/bluemap/bluemap-api/2.7.5/bluemap-api-2.7.5.pom"
      ) {
        return new Response(pomXml, {
          status: 200,
          headers: { "content-type": "application/xml" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const info = await resolveUpstreamRegistryInfo({
      candidate: makeCandidate({
        packageName: "de.bluecolored.bluemap:bluemap-api",
        ecosystem: "maven",
        targetVersion: "2.7.5",
      }),
      fetchImpl: fakeFetch,
      now: FIXED_NOW,
    });

    expect(info.githubRepo).toEqual({
      owner: "BlueMap-Minecraft",
      name: "BlueMapAPI",
    });
    expect(info.registryUrl).toBe(
      "https://central.sonatype.com/artifact/de.bluecolored.bluemap/bluemap-api/2.7.5",
    );
  });

  test("resolves NuGet .nuspec with embedded prose <releaseNotes> and URL-only <releaseNotes>", async () => {
    const proseNuspec = `<?xml version="1.0" encoding="utf-8"?>
<package><metadata>
  <id>Microsoft.WindowsAppSDK</id>
  <projectUrl>https://aka.ms/windowsappsdk</projectUrl>
  <repository type="git" url="https://github.com/microsoft/WindowsAppSDK.git" />
  <releaseNotes><![CDATA[Fixes WinUI 3 backdrop flicker and updates MRT Core runtime.]]></releaseNotes>
</metadata></package>`;

    const urlNuspec = `<?xml version="1.0" encoding="utf-8"?>
<package><metadata>
  <id>Some.Package</id>
  <repository type="git" url="https://github.com/example/pkg" />
  <releaseNotes>https://github.com/example/pkg/blob/main/CHANGELOG.md</releaseNotes>
</metadata></package>`;

    const fakeFetch: Fetch = async (input) => {
      const url = requestUrl(input);
      if (
        url.includes(
          "microsoft.windowsappsdk/1.7.250401001/microsoft.windowsappsdk.nuspec",
        )
      ) {
        return new Response(proseNuspec, {
          status: 200,
          headers: { "content-type": "application/xml" },
        });
      }
      if (url.includes("some.package/2.0.0/some.package.nuspec")) {
        return new Response(urlNuspec, {
          status: 200,
          headers: { "content-type": "application/xml" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const winSdk = await resolveUpstreamRegistryInfo({
      candidate: makeCandidate({
        packageName: "Microsoft.WindowsAppSDK",
        ecosystem: "nuget",
        targetVersion: "1.7.250401001",
      }),
      fetchImpl: fakeFetch,
      now: FIXED_NOW,
    });
    expect(winSdk.githubRepo).toEqual({
      owner: "microsoft",
      name: "WindowsAppSDK",
    });
    expect(winSdk.embeddedNotes).toBe(
      "Fixes WinUI 3 backdrop flicker and updates MRT Core runtime.",
    );
    expect(winSdk.changelogUrl).toBeUndefined();

    const urlPkg = await resolveUpstreamRegistryInfo({
      candidate: makeCandidate({
        packageName: "Some.Package",
        ecosystem: "nuget",
        targetVersion: "2.0.0",
      }),
      fetchImpl: fakeFetch,
      now: FIXED_NOW,
    });
    expect(urlPkg.changelogUrl).toBe(
      "https://github.com/example/pkg/blob/main/CHANGELOG.md",
    );
    expect(urlPkg.embeddedNotes).toBeUndefined();
  });
});

describe("registry-resolver GitHub canonicalization, OCI & Go", () => {
  test("canonicalizes transferred GitHub repos via github.repoInfo (csukuangfj/sherpa-onnx -> k2-fsa/sherpa-onnx)", async () => {
    const info = await resolveUpstreamRegistryInfo({
      candidate: makeCandidate({
        packageName: "csukuangfj/sherpa-onnx",
        ecosystem: "github-releases",
        targetVersion: "1.12.0",
      }),
      github: {
        repoInfo: async ({ owner, name }) => {
          expect({ owner, name }).toEqual({
            owner: "csukuangfj",
            name: "sherpa-onnx",
          });
          return {
            owner: "k2-fsa",
            name: "sherpa-onnx",
            defaultBranch: "master",
            htmlUrl: "https://github.com/k2-fsa/sherpa-onnx",
            homepage: "https://k2-fsa.github.io/sherpa/onnx/",
          };
        },
      },
      now: FIXED_NOW,
    });

    expect(info.githubRepo).toEqual({ owner: "k2-fsa", name: "sherpa-onnx" });
    expect(info.homepageUrl).toBe("https://k2-fsa.github.io/sherpa/onnx/");
    expect(
      info.bestLinks?.some(
        (link) => link.url === "https://github.com/k2-fsa/sherpa-onnx",
      ),
    ).toBe(true);
  });

  test("verifies inferred Docker & Helm OCI repos via github.repoInfo and adds registry/docs links", async () => {
    const dockerVerified = await resolveUpstreamRegistryInfo({
      candidate: makeCandidate({
        packageName: "ghcr.io/siderolabs/talos",
        ecosystem: "docker",
        targetVersion: "1.11.5",
      }),
      github: {
        repoInfo: async () => ({
          owner: "siderolabs",
          name: "talos",
          defaultBranch: "main",
          htmlUrl: "https://github.com/siderolabs/talos",
          homepage: "https://www.talos.dev",
        }),
      },
      now: FIXED_NOW,
    });
    expect(dockerVerified.githubRepo).toEqual({
      owner: "siderolabs",
      name: "talos",
    });
    expect(
      dockerVerified.bestLinks?.some(
        (l) =>
          l.kind === "repo" && l.url === "https://github.com/siderolabs/talos",
      ),
    ).toBe(true);

    const dockerLibrary = await resolveUpstreamRegistryInfo({
      candidate: makeCandidate({
        packageName: "library/postgres",
        ecosystem: "docker",
        targetVersion: "17.4",
      }),
      github: {
        repoInfo: async () => {
          throw new Error("should not probe library/*");
        },
      },
      now: FIXED_NOW,
    });
    expect(dockerLibrary.githubRepo).toBeUndefined();
    expect(dockerLibrary.registryUrl).toBe("https://hub.docker.com/_/postgres");

    const helmOci = await resolveUpstreamRegistryInfo({
      candidate: makeCandidate({
        packageName: "registry.k8s.io/kueue/charts/kueue",
        ecosystem: "helm",
        targetVersion: "0.11.0",
      }),
      github: {
        repoInfo: async ({ owner, name }) =>
          owner === "kubernetes-sigs" && name === "kueue"
            ? {
                owner: "kubernetes-sigs",
                name: "kueue",
                defaultBranch: "main",
                htmlUrl: "https://github.com/kubernetes-sigs/kueue",
                homepage: "https://kueue.sigs.k8s.io/",
              }
            : undefined,
      },
      now: FIXED_NOW,
    });
    expect(helmOci.githubRepo).toEqual({
      owner: "kubernetes-sigs",
      name: "kueue",
    });

    const goPkg = await resolveUpstreamRegistryInfo({
      candidate: makeCandidate({
        packageName: "github.com/open-telemetry/opentelemetry-go/sdk",
        ecosystem: "go",
        targetVersion: "1.35.0",
      }),
      now: FIXED_NOW,
    });
    expect(goPkg.githubRepo).toEqual({
      owner: "open-telemetry",
      name: "opentelemetry-go",
    });
    expect(goPkg.repoDirectory).toBe("sdk");
    expect(
      goPkg.bestLinks?.some(
        (l) =>
          l.kind === "docs" &&
          l.url ===
            "https://pkg.go.dev/github.com/open-telemetry/opentelemetry-go/sdk@v1.35.0",
      ),
    ).toBe(true);
  });

  test("uses the PyPI project endpoint without a fixed version and retains crates.io links", async () => {
    const pypi = await resolveUpstreamRegistryInfo({
      candidate: makeCandidate({
        packageName: "httpx",
        ecosystem: "pypi",
        targetVersion: "latest",
      }),
      fetchImpl: pypiAndCratesFetch,
      now: FIXED_NOW,
    });
    expect(pypi.changelogUrl).toBe(
      "https://github.com/encode/httpx/blob/master/CHANGELOG.md",
    );

    const crate = await resolveUpstreamRegistryInfo({
      candidate: makeCandidate({ packageName: "sha2", ecosystem: "cargo" }),
      fetchImpl: pypiAndCratesFetch,
      now: FIXED_NOW,
    });
    expect(
      crate.bestLinks?.some((l) => l.url === "https://crates.io/crates/sha2"),
    ).toBe(true);
    expect(crate.bestLinks?.some((l) => l.url === "https://docs.rs/sha2")).toBe(
      true,
    );
  });
});

describe("registry-resolver registry-scoped Docker refs", () => {
  test("resolves registry.k8s.io charts via repoPin.registryUrl and public.ecr.aws/aws-cli/aws-cli", async () => {
    const dockerRegistryK8s = await resolveUpstreamRegistryInfo({
      candidate: makeCandidate({
        packageName: "kueue",
        lookupName: "kueue/charts/kueue",
        ecosystem: "docker",
        targetVersion: "0.21.1",
        repoPin: {
          pinnedVersion: "0.20.8",
          consumers: ["packages/version-catalog/src/catalog.json"],
          aliases: ["kueue"],
          datasource: "docker",
          registryUrl: "https://registry.k8s.io",
        },
      }),
      github: {
        repoInfo: async ({ owner, name }) =>
          owner === "kubernetes-sigs" && name === "kueue"
            ? {
                owner: "kubernetes-sigs",
                name: "kueue",
                defaultBranch: "main",
                htmlUrl: "https://github.com/kubernetes-sigs/kueue",
                homepage: "https://kueue.sigs.k8s.io/",
              }
            : undefined,
      },
      now: FIXED_NOW,
    });
    expect(dockerRegistryK8s.githubRepo).toEqual({
      owner: "kubernetes-sigs",
      name: "kueue",
    });

    const awsCliDocker = await resolveUpstreamRegistryInfo({
      candidate: makeCandidate({
        packageName: "public.ecr.aws/aws-cli/aws-cli",
        ecosystem: "docker",
        targetVersion: "2.44.0",
      }),
      github: {
        repoInfo: async ({ owner, name }) =>
          owner === "aws" && name === "aws-cli"
            ? {
                owner: "aws",
                name: "aws-cli",
                defaultBranch: "v2",
                htmlUrl: "https://github.com/aws/aws-cli",
                homepage: "https://aws.amazon.com/cli/",
              }
            : undefined,
      },
      now: FIXED_NOW,
    });
    expect(awsCliDocker.githubRepo).toEqual({
      owner: "aws",
      name: "aws-cli",
    });
  });
});
