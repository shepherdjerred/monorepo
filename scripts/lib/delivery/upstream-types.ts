import type { DeliveryClient } from "@shepherdjerred/delivery/client";
import type { CatalogCore } from "@shepherdjerred/ops-model/delivery-catalog/core.ts";
import type { publishImmutableArchive } from "../artifacts/immutable-archive.ts";
import type {
  acquireUpstreamChart,
  ChartTransport,
} from "../ci/upstream-delivery-chart.ts";

export type ComponentArtifactOptions = {
  /** The catalog document acquiring services are read from. */
  core?: CatalogCore;
  credentials: () => { username: string; password: string };
  mirror?: typeof acquireUpstreamChart;
  transport?: ChartTransport;
  /** GitHub reads for a source acquisition: its tag's commit and that commit's tarball. */
  sourceTransport?: SourceTransport;
  /** The token for GitHub's API, read only when a source is acquired. */
  githubToken?: () => string;
  /** Stores a source tarball in the Delivery artifact bucket. */
  publishArchive?: typeof publishImmutableArchive;
};
export type SourceTransport = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;
export type UpstreamIntent = {
  serviceId: string;
  component: string;
  kind: "chart" | "image" | "archive";
  name: string;
  /** The pinned version: a chart version, an image tag, or a source's tag. */
  version: string;
  repository: string;
  /** Pinned bytes known before acquisition (images); charts learn theirs from the index. */
  digest?: string;
};
export type UpstreamClient = Pick<
  DeliveryClient,
  "latestQualifiedArtifact" | "acquireUpstreamArtifact"
> &
  Partial<Pick<DeliveryClient, "findQualifiedArtifact">>;
