import path from "node:path";
import { z } from "zod";
import {
  defaultCollisionContext,
  type ScaffoldCollisionContext,
} from "@shepherdjerred/ops-model/service-scaffold/collisions.ts";
import type { DockerPins } from "../new-service-files.ts";
import type { RustDockerPins } from "../new-service-rust.ts";

const DOCKERFILE_MODEL = "packages/tracker/Dockerfile";
const RUST_DOCKERFILE_MODEL = "packages/charts/Dockerfile";

function matchLine(text: string, pattern: RegExp, label: string): string {
  const match = pattern.exec(text);
  if (match?.[0] === undefined) {
    throw new Error(`${RUST_DOCKERFILE_MODEL}: missing ${label}`);
  }
  return match[0];
}

function matchArg(text: string, argName: string): string {
  const match = new RegExp(`^ARG ${argName}=(.+)$`, "mu").exec(text);
  if (match?.[1] === undefined) {
    throw new Error(`${RUST_DOCKERFILE_MODEL}: missing ARG ${argName}`);
  }
  return match[1].trim();
}

async function readRustPins(root: string): Promise<RustDockerPins> {
  const file = path.join(root, RUST_DOCKERFILE_MODEL);
  if (!(await Bun.file(file).exists())) {
    return {
      syntax:
        "# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a",
      bunBase:
        "FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS base",
      rustToolchain:
        "FROM rust:1.100.0-bookworm@sha256:75d26c23c24cc6ea1cdabf0714a6bff8fd7bf3248716043fd7ae86dac7f41b94 AS rust-toolchain",
      runtimeBase:
        "FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime",
      sccacheVersion: "0.21.0",
      sccacheSha256Amd64:
        "178e37c0b0d48f8f95f72b6ea9e1f2c1327be93822dc98de36d25c851dc65c80",
      sccacheSha256Arm64:
        "3665b29aa28a6bf40eb13cbc559a0597822d3cf6c868015de1dacd8372266918",
    };
  }
  const model = await Bun.file(file).text();
  return {
    syntax: matchLine(model, /^# syntax=.+$/mu, "syntax header"),
    bunBase: matchLine(model, /^FROM oven\/bun:.+ AS base$/mu, "bun base"),
    rustToolchain: matchLine(
      model,
      /^FROM rust:.+ AS rust-toolchain$/mu,
      "rust-toolchain",
    ),
    runtimeBase: matchLine(
      model,
      /^FROM debian:trixie-slim.+ AS runtime$/mu,
      "debian runtime",
    ),
    sccacheVersion: matchArg(model, "SCCACHE_VERSION"),
    sccacheSha256Amd64: matchArg(model, "SCCACHE_SHA256_AMD64"),
    sccacheSha256Arm64: matchArg(model, "SCCACHE_SHA256_ARM64"),
  };
}

/** Reads Dockerfile base pins from live repository models. */
export async function readBasePins(root: string): Promise<DockerPins> {
  const model = await Bun.file(path.join(root, DOCKERFILE_MODEL)).text();
  const [syntax, base] = model.split("\n");
  if (
    syntax?.startsWith("# syntax=") !== true ||
    base?.startsWith("FROM ") !== true ||
    !base.endsWith(" AS base")
  ) {
    throw new Error(
      `${DOCKERFILE_MODEL} no longer opens with its syntax and base-image lines`,
    );
  }
  return { syntax, base, rust: await readRustPins(root) };
}

/** Loads live repo collision context (hosts, pending private images, packages, modules). */
export async function loadCollisionContext(
  root: string,
): Promise<ScaffoldCollisionContext> {
  const fallback = defaultCollisionContext();
  const exemptionsFile = path.join(
    root,
    "scripts/checks/service-registration-exemptions.json",
  );
  const platformModelFile = path.join(
    root,
    "packages/homelab/src/platform-model.json",
  );
  const imageRegistryFile = path.join(
    root,
    "packages/version-catalog/src/image-registry.json",
  );

  let pendingPrivateImages = [...fallback.pendingPrivateImages];
  if (await Bun.file(exemptionsFile).exists()) {
    const parsed = z
      .looseObject({
        pendingPrivateImages: z.record(z.string(), z.string()).optional(),
      })
      .parse(await Bun.file(exemptionsFile).json());
    pendingPrivateImages = Object.keys(parsed.pendingPrivateImages ?? {});
  }

  const tailnetHosts = new Set(fallback.tailnetHosts);
  if (await Bun.file(platformModelFile).exists()) {
    const parsed = z
      .looseObject({
        tailnetServices: z
          .array(z.looseObject({ host: z.string() }))
          .optional(),
      })
      .parse(await Bun.file(platformModelFile).json());
    for (const svc of parsed.tailnetServices ?? []) tailnetHosts.add(svc.host);
  }

  const imageNames = new Set(fallback.imageNames);
  if (await Bun.file(imageRegistryFile).exists()) {
    const parsed = z
      .looseObject({
        images: z.array(z.looseObject({ name: z.string() })).optional(),
      })
      .parse(await Bun.file(imageRegistryFile).json());
    for (const img of parsed.images ?? []) imageNames.add(img.name);
  }

  return {
    ...fallback,
    imageNames: [...imageNames].toSorted(),
    pendingPrivateImages: pendingPrivateImages.toSorted(),
    tailnetHosts: [...tailnetHosts].toSorted(),
  };
}
