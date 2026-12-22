import {
  allSignals,
  applyFreshness,
  assembleSnapshot,
  newSignals,
  type FreshSnapshot,
} from "@shepherdjerred/ops-model/assemble.ts";
import type { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import type { FacetKey } from "@shepherdjerred/ops-model/facets.ts";
import {
  OPS_POLICY,
  SNAPSHOT_STALE_AFTER_MS,
} from "@shepherdjerred/ops-model/policy.ts";
import {
  parseOpsIngest,
  SnapshotResponseSchema,
  type OpsIngest,
  type Snapshot,
  type SnapshotResponse,
} from "@shepherdjerred/ops-model/snapshot.ts";
import { Temporal } from "@js-temporal/polyfill";

import type {
  OpsRepository,
  SeriesPort,
  StoreOpsSnapshotResult,
  StoredOpsSnapshot,
} from "#application/ports";
import {
  ServiceNotFoundError,
  SnapshotUnavailableError,
} from "#application/ops-errors";
import { alertChangeView, mergeChanges } from "#domain/ops-changes";
import { serviceLinks, type GrafanaDatasourceUids } from "#domain/ops-links";
import { planSeries, SERIES_PRESETS } from "#domain/ops-series";
import {
  ChangeListInputSchema,
  CursorInputSchema,
  CursorResponseSchema,
  SeriesInputSchema,
  SeriesResponseSchema,
  type ChangeListInput,
  type ChangeView,
  type CursorConsumer,
  type CursorResponse,
  type OpsFacetResponse,
  type OpsFacetsResponse,
  type SeriesInput,
  type SeriesResponse,
  type ServiceDetail,
} from "#shared/ops-schema";
import { JsonTextSchema } from "#shared/json-text";
import {
  durationMilliseconds,
  epochNanosecondsToInstantText,
  toContractDate,
  type Clock,
} from "#shared/time";

const SERVICE_DETAIL_CHANGE_LIMIT = 50;

/** Keep the default v1 response readable by clients with the older source enum. */
function withoutExperiments(snapshot: Snapshot): Snapshot {
  const hasExperiments =
    snapshot.sources.some(({ source }) => source === "experiments") ||
    snapshot.sections.some(
      ({ sources, signals, metrics }) =>
        sources.includes("experiments") ||
        signals.some(({ source }) => source === "experiments") ||
        metrics.some(({ source }) => source === "experiments"),
    );
  if (!hasExperiments) return snapshot;
  return assembleSnapshot({
    generatedAt: toContractDate(Temporal.Instant.from(snapshot.generatedAt)),
    sources: snapshot.sources.filter(({ source }) => source !== "experiments"),
    signals: snapshot.sections.flatMap(({ signals }) =>
      signals.filter(({ source }) => source !== "experiments"),
    ),
    metrics: snapshot.sections.flatMap(({ id: section, metrics }) =>
      metrics
        .filter(({ source }) => source !== "experiments")
        .map((metric) => ({ ...metric, section })),
    ),
  });
}

export type OpsServiceOptions = {
  repository: OpsRepository;
  series: SeriesPort;
  clock: Clock;
  services: ServiceIndex;
  grafanaUids: GrafanaDatasourceUids;
};

export class OpsService {
  readonly #repository: OpsRepository;
  readonly #series: SeriesPort;
  readonly #clock: Clock;
  readonly #services: ServiceIndex;
  readonly #grafanaUids: GrafanaDatasourceUids;

  constructor(options: OpsServiceOptions) {
    this.#repository = options.repository;
    this.#series = options.series;
    this.#clock = options.clock;
    this.#services = options.services;
    this.#grafanaUids = options.grafanaUids;
  }

  /** Validate and store one collector delivery; prunes old snapshots and changes. */
  async ingest(rawBody: string): Promise<StoreOpsSnapshotResult> {
    const body = parseOpsIngest(JsonTextSchema.parse(rawBody));
    return this.ingestParsed(body);
  }

  /** Store an already-validated collector delivery; prunes old snapshots and changes. */
  async ingestParsed(body: OpsIngest): Promise<StoreOpsSnapshotResult> {
    return this.#repository.storeSnapshot({
      snapshot: body.snapshot,
      generatedAtNs: instantNs(body.snapshot.generatedAt),
      receivedAtNs: this.#clock.now().epochNanoseconds,
      changes: body.changes.map((change) => ({
        ...change,
        occurredAtNs: instantNs(change.occurredAt),
      })),
      ...(body.facets === undefined ? {} : { facets: body.facets }),
      retentionDays: OPS_POLICY.snapshotHistoryDays,
    });
  }

  /** The newest stored snapshot with freshness applied now. */
  async freshSnapshot(includeExperiments = true): Promise<{
    stored: StoredOpsSnapshot;
    fresh: FreshSnapshot;
  } | null> {
    const stored = await this.#repository.latestSnapshot();
    if (stored === null) {
      return null;
    }
    return {
      stored,
      fresh: applyFreshness(
        includeExperiments
          ? stored.snapshot
          : withoutExperiments(stored.snapshot),
        toContractDate(this.#clock.now()),
      ),
    };
  }

  async snapshot(
    consumer?: CursorConsumer,
    includeExperiments = false,
  ): Promise<SnapshotResponse> {
    const latest = await this.freshSnapshot(includeExperiments);
    if (latest === null) {
      throw new SnapshotUnavailableError();
    }
    let newSignalIds: string[] = [];
    if (consumer !== undefined) {
      const cursor = await this.#repository.getCursor(consumer);
      const seen = new Set(cursor?.seenSignalIds);
      newSignalIds = newSignals(latest.fresh, seen).map((signal) => signal.id);
    }
    return SnapshotResponseSchema.parse({
      ...latest.fresh,
      receivedAt: epochNanosecondsToInstantText(latest.stored.receivedAtNs),
      newSignalIds,
    });
  }

  /** Last successful ingest, for the `/metrics` freshness gauge. */
  async lastIngestAtNs(): Promise<bigint | null> {
    return this.#repository.latestSnapshotReceivedAtNs();
  }

  async facets(): Promise<OpsFacetsResponse> {
    const stored = await this.#repository.getAllFacets();
    return {
      generatedAt:
        stored.generatedAtNs === null
          ? null
          : epochNanosecondsToInstantText(stored.generatedAtNs),
      receivedAt:
        stored.receivedAtNs === null
          ? null
          : epochNanosecondsToInstantText(stored.receivedAtNs),
      stale:
        stored.generatedAtNs !== null && this.#isStale(stored.generatedAtNs),
      facets: stored.facets,
    };
  }

  async facet<K extends FacetKey>(key: K): Promise<OpsFacetResponse<K>> {
    const stored = await this.#repository.getFacet(key);
    if (stored === null) {
      return {
        key,
        generatedAt: null,
        receivedAt: null,
        stale: false,
        data: null,
      };
    }
    return {
      key,
      generatedAt: epochNanosecondsToInstantText(stored.generatedAtNs),
      receivedAt: epochNanosecondsToInstantText(stored.receivedAtNs),
      stale: this.#isStale(stored.generatedAtNs),
      data: stored.data,
    };
  }

  async changes(input: ChangeListInput): Promise<ChangeView[]> {
    const result = ChangeListInputSchema.safeParse(input);
    if (!result.success) throw result.error;
    const parsed = result.data;
    const service =
      parsed.service === undefined ? undefined : this.#service(parsed.service);
    const sinceNs =
      parsed.since === undefined ? undefined : instantNs(parsed.since);
    return this.changesBetween({
      ...(service === undefined
        ? {}
        : { service: service.id, namespaces: service.namespaces }),
      ...(sinceNs === undefined ? {} : { sinceNs }),
      limit: parsed.limit,
    });
  }

  /** Stored change events merged with alert openings and resolutions. */
  async changesBetween(query: {
    service?: string;
    namespaces?: readonly string[];
    sinceNs?: bigint;
    untilNs?: bigint;
    limit: number;
  }): Promise<ChangeView[]> {
    const { namespaces, ...storedQuery } = query;
    const [stored, alerts] = await Promise.all([
      this.#repository.listChanges(storedQuery),
      namespaces?.length === 0
        ? Promise.resolve([])
        : this.#repository.alertChanges({
            ...(namespaces === undefined ? {} : { namespaces }),
            ...(query.sinceNs === undefined ? {} : { sinceNs: query.sinceNs }),
            ...(query.untilNs === undefined ? {} : { untilNs: query.untilNs }),
            limit: query.limit,
          }),
    ]);
    return mergeChanges(
      [stored, alerts.map((change) => alertChangeView(change, this.#services))],
      query.limit,
    );
  }

  async serviceDetail(id: string): Promise<ServiceDetail> {
    const service = this.#service(id);
    const [stored, changes] = await Promise.all([
      this.#repository.latestSnapshot(),
      this.changesBetween({
        service: service.id,
        namespaces: service.namespaces,
        limit: SERVICE_DETAIL_CHANGE_LIMIT,
      }),
    ]);
    return {
      service,
      snapshotGeneratedAt:
        stored === null
          ? null
          : epochNanosecondsToInstantText(stored.generatedAtNs),
      signals:
        stored === null
          ? []
          : allSignals(stored.snapshot).filter(
              (signal) => signal.service === service.id,
            ),
      changes,
      links: serviceLinks(service, this.#grafanaUids),
    };
  }

  async series(
    input: SeriesInput,
    signal?: AbortSignal,
  ): Promise<SeriesResponse> {
    const parsed = SeriesInputSchema.parse(input);
    const preset = SERIES_PRESETS[parsed.preset];
    const nowSeconds = Math.floor(this.#clock.now().epochMilliseconds / 1000);
    const planned = planSeries(
      parsed.preset,
      parsed.range,
      nowSeconds,
      parsed.target,
    );
    const results = await Promise.all(
      planned.map(async (query) => {
        const series = await this.#series.range(query, signal);
        return series.map((entry) => ({
          name:
            query.legendLabel === undefined
              ? query.name
              : (entry.metric[query.legendLabel] ?? query.name),
          points: entry.points,
        }));
      }),
    );
    const first = planned[0];
    if (first === undefined) {
      throw new Error(`Series preset ${parsed.preset} has no queries`);
    }
    return SeriesResponseSchema.parse({
      preset: parsed.preset,
      range: parsed.range,
      title: preset.title,
      unit: preset.unit,
      stepSeconds: first.stepSeconds,
      start: first.startSeconds,
      end: first.endSeconds,
      series: results
        .flat()
        .toSorted((left, right) => left.name.localeCompare(right.name)),
    });
  }

  async putCursor(input: unknown): Promise<CursorResponse> {
    const parsed = CursorInputSchema.parse(input);
    const now = this.#clock.now();
    const seenSignalIds = [...new Set(parsed.seenSignalIds)];
    await this.#repository.putCursor({
      consumer: parsed.consumer,
      lastSeenAtNs: now.epochNanoseconds,
      seenSignalIds,
    });
    return CursorResponseSchema.parse({
      consumer: parsed.consumer,
      lastSeenAt: now.toString(),
      seenCount: seenSignalIds.length,
    });
  }

  #isStale(generatedAtNs: bigint): boolean {
    const ageMs = durationMilliseconds(
      generatedAtNs,
      this.#clock.now().epochNanoseconds,
    );
    return ageMs > SNAPSHOT_STALE_AFTER_MS;
  }

  #service(id: string) {
    const service = this.#services.byId(id);
    if (service === undefined) {
      throw new ServiceNotFoundError(id);
    }
    return service;
  }
}

function instantNs(value: string): bigint {
  return Temporal.Instant.from(value).epochNanoseconds;
}
