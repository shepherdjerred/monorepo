import { useQuery } from "@tanstack/react-query";
import {
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSun,
  Coffee,
  Moon,
  Snowflake,
  Sparkles,
  Sun,
  Sunrise,
  Sunset,
  Wind,
} from "lucide-react";
import { useState } from "react";
import {
  formatAmbientDateLabel,
  isWeatherGreetingIcon,
  pickWelcomeGreetingEntry,
} from "#src/features/chat/welcome/welcome-greetings.ts";
import type {
  WelcomeGreetingIcon,
  WelcomeWeatherCondition,
} from "#src/features/chat/welcome/welcome-weather-greetings.ts";
import { IrisMark } from "#src/features/shell/menu-hooks.tsx";
import { useTRPC } from "#src/sync/trpc.ts";

function WeatherGlyph({
  condition,
  isDay,
}: {
  readonly condition: WelcomeWeatherCondition;
  readonly isDay: boolean;
}) {
  switch (condition) {
    case "clear":
      return isDay ? (
        <Sun size={13} aria-hidden="true" />
      ) : (
        <Moon size={13} aria-hidden="true" />
      );
    case "partly_cloudy":
      return isDay ? (
        <CloudSun size={13} aria-hidden="true" />
      ) : (
        <Cloud size={13} aria-hidden="true" />
      );
    case "overcast":
      return <Cloud size={13} aria-hidden="true" />;
    case "fog":
      return <CloudFog size={13} aria-hidden="true" />;
    case "drizzle":
      return <CloudDrizzle size={13} aria-hidden="true" />;
    case "rain":
      return <CloudRain size={13} aria-hidden="true" />;
    case "snow":
      return <Snowflake size={13} aria-hidden="true" />;
    case "storm":
      return <CloudLightning size={13} aria-hidden="true" />;
  }
}

function GreetingGlyph({ icon }: { readonly icon: WelcomeGreetingIcon }) {
  const props = {
    size: 24,
    strokeWidth: 1.6,
    className: "iris-hero-glyph",
    "aria-hidden": true,
  };
  switch (icon) {
    case "sparkle":
      return <Sparkles {...props} />;
    case "sunrise":
      return <Sunrise {...props} />;
    case "sun":
      return <Sun {...props} />;
    case "sunset":
      return <Sunset {...props} />;
    case "moon":
      return <Moon {...props} />;
    case "coffee":
      return <Coffee {...props} />;
    case "cloud":
      return <Cloud {...props} />;
    case "partly_cloudy":
      return <CloudSun {...props} />;
    case "rain":
      return <CloudRain {...props} />;
    case "drizzle":
      return <CloudDrizzle {...props} />;
    case "snow":
      return <Snowflake {...props} />;
    case "storm":
      return <CloudLightning {...props} />;
    case "fog":
      return <CloudFog {...props} />;
    case "wind":
      return <Wind {...props} />;
  }
}

export function WelcomeHero({
  kind,
  clockMs,
}: {
  readonly kind: "home" | "topic";
  readonly clockMs: number;
}) {
  const trpc = useTRPC();
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 10_000));
  const ambientQuery = useQuery({
    ...trpc.host.ambient.queryOptions(),
    enabled: kind === "topic",
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
  });

  const ambient = ambientQuery.data;
  const greeting = pickWelcomeGreetingEntry({
    kind,
    clockMs,
    ambient,
    seed,
  });
  const weather = ambient?.weather ?? null;
  const city = ambient?.city ?? null;
  const dateLabel = formatAmbientDateLabel(clockMs);
  const showSubtitleWeatherIcon = !isWeatherGreetingIcon(greeting.icon);

  return (
    <div className="iris-hero">
      <h2 className="iris-hero-greeting">
        {kind === "home" ? (
          <>
            <IrisMark size={28} />
            <span>{greeting.text}</span>
          </>
        ) : (
          <>
            <GreetingGlyph icon={greeting.icon} />
            <button
              type="button"
              className="iris-hero-greeting-btn"
              data-iris-tooltip="Click for another greeting"
              onClick={() => {
                setSeed((n) => n + 1);
              }}
            >
              {greeting.text}
            </button>
          </>
        )}
      </h2>
      {kind === "topic" ? (
        <div className="iris-hero-ambient" aria-label="Current conditions">
          {weather === null ? null : (
            <span
              className="iris-hero-ambient-part"
              data-iris-tooltip={`Feels like ${String(weather.feelsLikeF)}°F · Wind ${String(weather.windMph)} mph`}
            >
              {showSubtitleWeatherIcon ? (
                <WeatherGlyph
                  condition={weather.condition}
                  isDay={weather.isDay}
                />
              ) : null}
              <span>
                {String(weather.temperatureF)}°F · {weather.label}
              </span>
            </span>
          )}
          {city === null ? null : (
            <>
              {weather === null ? null : <span aria-hidden="true">·</span>}
              <span className="iris-hero-ambient-part">{city}</span>
            </>
          )}
          {weather !== null || city !== null ? (
            <span aria-hidden="true">·</span>
          ) : null}
          <span className="iris-hero-ambient-part">{dateLabel}</span>
        </div>
      ) : null}
    </div>
  );
}
