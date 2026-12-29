import { z } from "zod";
import type {
  DefaultHaSchema,
  Domain,
  EntityId,
  EventDataFor,
  EventType,
  HaSchema,
  Service,
  ServiceDataFor,
} from "../schema/types.js";
import type { HomeAssistantConfig } from "../shared/config.js";
import { normalizeBaseUrl } from "../shared/config.js";
import { HaApiError, HaAuthError, HaNotFoundError } from "./errors.js";
import {
  EntityState,
  ConfigEntryDiagnostics,
  FireEventResponse,
  HaConfig,
  HaServiceDomain,
  HistoryResponse,
  LogbookEntry,
  ServiceCallResult,
} from "./schemas.js";

export type RequestOptions = {
  signal?: AbortSignal;
};

export type CallServiceOptions = RequestOptions & {
  returnResponse?: boolean;
};

export type HistoryOptions = RequestOptions & {
  start?: Date;
  end?: Date;
  minimalResponse?: boolean;
  noAttributes?: boolean;
  significantChangesOnly?: boolean;
};

const RawJson = z.unknown();

export class HomeAssistantRestClient<S extends HaSchema = DefaultHaSchema> {
  private readonly baseUrl: string;
  private readonly token: string;

  public constructor(config: HomeAssistantConfig) {
    this.baseUrl = normalizeBaseUrl(config.baseUrl);
    this.token = config.token;
  }

  public async getConfig(options?: RequestOptions): Promise<HaConfig> {
    const body = await this.request("GET", "/api/config", {
      signal: options?.signal,
    });
    return HaConfig.parse(body);
  }

  public async getStates(options?: RequestOptions): Promise<EntityState[]> {
    const body = await this.request("GET", "/api/states", {
      signal: options?.signal,
    });
    return z.array(EntityState).parse(body);
  }

  public async getServices(
    options?: RequestOptions,
  ): Promise<HaServiceDomain[]> {
    const body = await this.request("GET", "/api/services", {
      signal: options?.signal,
    });
    return z.array(HaServiceDomain).parse(body);
  }

  public async getState<E extends EntityId<S>>(
    entityId: E,
    options?: RequestOptions,
  ): Promise<Omit<EntityState, "entity_id"> & { entity_id: E }> {
    const schema = EntityState.extend({ entity_id: z.literal(entityId) });
    const body = await this.request(
      "GET",
      `/api/states/${encodeURIComponent(entityId)}`,
      { notFoundResource: entityId, signal: options?.signal },
    );
    return schema.parse(body);
  }

  public async callService<D extends Domain<S>, V extends Service<S, D>>(
    domain: D,
    service: V,
    data?: ServiceDataFor<S, D, V>,
    options?: CallServiceOptions,
  ): Promise<ServiceCallResult> {
    const path = this.buildServicePath(domain, service, options);
    const body = await this.request("POST", path, {
      body: data ?? {},
      signal: options?.signal,
    });
    return ServiceCallResult.parse(body);
  }

  public async fireEvent<E extends EventType<S>>(
    eventType: E,
    data?: EventDataFor<S, E> extends Record<string, unknown>
      ? EventDataFor<S, E>
      : Record<string, unknown>,
    options?: RequestOptions,
  ): Promise<FireEventResponse> {
    const body = await this.request(
      "POST",
      `/api/events/${encodeURIComponent(eventType)}`,
      { body: data ?? {}, signal: options?.signal },
    );
    return FireEventResponse.parse(body);
  }

  public async renderTemplate(
    template: string,
    options?: RequestOptions,
  ): Promise<string> {
    const response = await this.rawRequest(
      "POST",
      "/api/template",
      { template },
      options?.signal,
    );
    await this.assertOk(response, "POST", "/api/template");
    return response.text();
  }

  public async getHistory(
    entityIds: string[],
    options: HistoryOptions = {},
  ): Promise<HistoryResponse> {
    const start = options.start ?? new Date(Date.now() - 24 * 60 * 60 * 1000);
    const params = new URLSearchParams();
    params.set("filter_entity_id", entityIds.join(","));
    if (options.end !== undefined) {
      params.set("end_time", options.end.toISOString());
    }
    if (options.minimalResponse === true) {
      params.set("minimal_response", "true");
    }
    if (options.noAttributes === true) {
      params.set("no_attributes", "true");
    }
    if (options.significantChangesOnly === true) {
      params.set("significant_changes_only", "true");
    }
    const path = `/api/history/period/${start.toISOString()}?${params.toString()}`;
    const body = await this.request("GET", path, { signal: options.signal });
    return HistoryResponse.parse(body);
  }

  public async getConfigEntryDiagnostics<T>(
    configEntryId: string,
    dataSchema: z.ZodType<T>,
    options?: RequestOptions,
  ): Promise<T> {
    const path = `/api/diagnostics/config_entry/${encodeURIComponent(configEntryId)}`;
    const body = ConfigEntryDiagnostics.parse(
      await this.request("GET", path, { signal: options?.signal }),
    );
    return dataSchema.parse(body.data);
  }

  public async getLogbook(
    entityId: string | undefined,
    start: Date,
    end: Date,
    options?: RequestOptions,
  ): Promise<LogbookEntry[]> {
    const params = new URLSearchParams({
      end_time: end.toISOString(),
    });
    if (entityId !== undefined && entityId !== "") {
      params.set("entity", entityId);
    }
    const path = `/api/logbook/${start.toISOString()}?${params.toString()}`;
    return z
      .array(LogbookEntry)
      .parse(await this.request("GET", path, { signal: options?.signal }));
  }

  private buildServicePath(
    domain: string,
    service: string,
    options: CallServiceOptions | undefined,
  ): string {
    const base = `/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`;
    return options?.returnResponse === true ? `${base}?return_response` : base;
  }

  private async request(
    method: "GET" | "POST",
    path: string,
    options: {
      body?: unknown;
      notFoundResource?: string;
      signal?: AbortSignal | undefined;
    } = {},
  ): Promise<unknown> {
    const response = await this.rawRequest(
      method,
      path,
      options.body,
      options.signal,
    );
    await this.assertOk(response, method, path, options.notFoundResource);
    const text = await response.text();
    return text === "" ? undefined : RawJson.parse(JSON.parse(text));
  }

  private async assertOk(
    response: Response,
    method: "GET" | "POST",
    path: string,
    notFoundResource = path,
  ): Promise<void> {
    if (response.status === 401 || response.status === 403) {
      const text = await response.text();
      throw new HaAuthError(response.status, text);
    }
    if (response.status === 404) {
      const text = await response.text();
      throw new HaNotFoundError(notFoundResource, text);
    }
    if (!response.ok) {
      const text = await response.text();
      throw new HaApiError(
        `Home Assistant ${method} ${path} failed: ${String(response.status)} ${response.statusText}`,
        response.status,
        text,
      );
    }
  }

  private rawRequest(
    method: "GET" | "POST",
    path: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<Response> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
    };
    const init: RequestInit = { method, headers };
    if (signal !== undefined) {
      init.signal = signal;
    }
    if (method === "POST") {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body ?? {});
    }
    return fetch(url, init);
  }
}
