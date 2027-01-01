import { z } from "zod";
import { fetchWithTimeout } from "#src/server/proxy/http-fetch.ts";

export type WeatherCondition =
  | "clear"
  | "partly_cloudy"
  | "overcast"
  | "fog"
  | "drizzle"
  | "rain"
  | "snow"
  | "storm";

export type AmbientWeather = {
  readonly condition: WeatherCondition;
  readonly label: string;
  readonly temperatureF: number;
  readonly feelsLikeF: number;
  readonly isDay: boolean;
  readonly windMph: number;
};

export type AmbientContext = {
  readonly city: string | null;
  readonly region: string | null;
  readonly timezone: string | null;
  readonly weather: AmbientWeather | null;
  readonly fetchedAt: string;
};

type CachedLocation = {
  readonly city: string | null;
  readonly region: string | null;
  readonly timezone: string | null;
  readonly latitude: number;
  readonly longitude: number;
  readonly expiresAt: number;
};

const LOCATION_TTL_MS = 6 * 60 * 60 * 1000;
const WEATHER_TTL_MS = 15 * 60 * 1000;
const FETCH_TIMEOUT_MS = 3500;

const GeoJsSchema = z.object({
  city: z.string().trim().min(1).optional(),
  region: z.string().trim().min(1).optional(),
  timezone: z.string().trim().min(1).optional(),
  latitude: z.coerce.number(),
  longitude: z.coerce.number(),
});

const OpenMeteoSchema = z.object({
  current: z.object({
    temperature_2m: z.number(),
    apparent_temperature: z.number(),
    is_day: z.number().int(),
    weather_code: z.number().int(),
    wind_speed_10m: z.number(),
  }),
});

type WmoWeatherMapping = {
  readonly condition: WeatherCondition;
  readonly label: string;
};

const WMO_EXACT_CODES: ReadonlyMap<number, WmoWeatherMapping> = new Map([
  [0, { condition: "clear", label: "Clear" }],
  [1, { condition: "clear", label: "Mostly clear" }],
  [2, { condition: "partly_cloudy", label: "Partly cloudy" }],
  [3, { condition: "overcast", label: "Overcast" }],
  [45, { condition: "fog", label: "Foggy" }],
  [48, { condition: "fog", label: "Foggy" }],
  [65, { condition: "rain", label: "Heavy rain" }],
  [82, { condition: "rain", label: "Heavy rain" }],
  [85, { condition: "snow", label: "Snow" }],
  [86, { condition: "snow", label: "Snow" }],
]);

const WMO_CODE_RANGES: readonly {
  readonly min: number;
  readonly max: number;
  readonly mapping: WmoWeatherMapping;
}[] = [
  {
    min: 51,
    max: 57,
    mapping: { condition: "drizzle", label: "Light drizzle" },
  },
  { min: 61, max: 67, mapping: { condition: "rain", label: "Rain" } },
  { min: 71, max: 77, mapping: { condition: "snow", label: "Snow" } },
  { min: 80, max: 82, mapping: { condition: "rain", label: "Rain" } },
  {
    min: 95,
    max: Number.POSITIVE_INFINITY,
    mapping: { condition: "storm", label: "Thunderstorms" },
  },
];

const DEFAULT_WMO_WEATHER: WmoWeatherMapping = {
  condition: "partly_cloudy",
  label: "Cloudy",
};

export function mapWmoWeatherCode(code: number): WmoWeatherMapping {
  const exact = WMO_EXACT_CODES.get(code);
  if (exact !== undefined) return exact;
  const ranged = WMO_CODE_RANGES.find(
    (entry) => code >= entry.min && code <= entry.max,
  );
  return ranged?.mapping ?? DEFAULT_WMO_WEATHER;
}

function fetchJsonWithTimeout<T>(
  url: string,
  schema: z.ZodType<T>,
): Promise<T | null> {
  return fetchWithTimeout(
    url,
    {
      timeoutMs: FETCH_TIMEOUT_MS,
      headers: { Accept: "application/json" },
    },
    async (res) => {
      const parsed = schema.safeParse(await res.json());
      return parsed.success ? parsed.data : null;
    },
  );
}

let cachedLocation: CachedLocation | null = null;
let cachedAmbient: {
  readonly data: AmbientContext;
  readonly expiresAt: number;
} | null = null;
let inFlightAmbient: Promise<AmbientContext> | null = null;

async function resolveHostLocation(): Promise<CachedLocation | null> {
  const now = Date.now();
  if (cachedLocation !== null && now < cachedLocation.expiresAt) {
    return cachedLocation;
  }
  const data = await fetchJsonWithTimeout(
    "https://get.geojs.io/v1/ip/geo.json",
    GeoJsSchema,
  );
  if (data === null) return cachedLocation;
  cachedLocation = {
    city: data.city ?? null,
    region: data.region ?? null,
    timezone: data.timezone ?? null,
    latitude: data.latitude,
    longitude: data.longitude,
    expiresAt: now + LOCATION_TTL_MS,
  };
  return cachedLocation;
}

async function fetchCurrentWeather(
  latitude: number,
  longitude: number,
): Promise<AmbientWeather | null> {
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", String(latitude));
  url.searchParams.set("longitude", String(longitude));
  url.searchParams.set(
    "current",
    "temperature_2m,apparent_temperature,is_day,weather_code,wind_speed_10m",
  );
  url.searchParams.set("temperature_unit", "fahrenheit");
  url.searchParams.set("wind_speed_unit", "mph");
  url.searchParams.set("timezone", "auto");

  const data = await fetchJsonWithTimeout(url.toString(), OpenMeteoSchema);
  if (data === null) return null;
  const cur = data.current;
  const mapped = mapWmoWeatherCode(cur.weather_code);
  return {
    condition: mapped.condition,
    label: mapped.label,
    temperatureF: Math.round(cur.temperature_2m),
    feelsLikeF: Math.round(cur.apparent_temperature),
    isDay: cur.is_day === 1,
    windMph: Math.round(cur.wind_speed_10m),
  };
}

async function refreshAmbient(): Promise<AmbientContext> {
  const location = await resolveHostLocation();
  const weather =
    location === null
      ? null
      : await fetchCurrentWeather(location.latitude, location.longitude);
  const data: AmbientContext = {
    city: location?.city ?? null,
    region: location?.region ?? null,
    timezone: location?.timezone ?? null,
    weather,
    fetchedAt: new Date().toISOString(),
  };
  cachedAmbient = {
    data,
    expiresAt: Date.now() + (weather === null ? 60_000 : WEATHER_TTL_MS),
  };
  return data;
}

async function refreshAmbientDeduped(): Promise<AmbientContext> {
  try {
    return await refreshAmbient();
  } finally {
    inFlightAmbient = null;
  }
}

export async function getAmbientContext(opts: {
  readonly fixtureMode: boolean;
}): Promise<AmbientContext> {
  if (opts.fixtureMode) {
    return {
      city: "Example City",
      region: "WA",
      timezone: "America/Los_Angeles",
      weather: {
        condition: "partly_cloudy",
        label: "Partly cloudy",
        temperatureF: 58,
        feelsLikeF: 56,
        isDay: true,
        windMph: 6,
      },
      fetchedAt: "2026-06-15T18:00:00.000Z",
    };
  }
  if (cachedAmbient !== null && Date.now() < cachedAmbient.expiresAt) {
    return cachedAmbient.data;
  }
  inFlightAmbient ??= refreshAmbientDeduped();
  return inFlightAmbient;
}
