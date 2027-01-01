export type WelcomeWeatherCondition =
  | "clear"
  | "partly_cloudy"
  | "overcast"
  | "fog"
  | "drizzle"
  | "rain"
  | "snow"
  | "storm";

export type WelcomeGreetingIcon =
  | "sparkle"
  | "sunrise"
  | "sun"
  | "sunset"
  | "moon"
  | "coffee"
  | "cloud"
  | "partly_cloudy"
  | "rain"
  | "drizzle"
  | "snow"
  | "storm"
  | "fog"
  | "wind";

export type WelcomeGreetingEntry = {
  readonly text: string;
  readonly icon: WelcomeGreetingIcon;
};

export type WelcomeAmbient = {
  readonly city: string | null;
  readonly region: string | null;
  readonly timezone: string | null;
  readonly weather: {
    readonly condition: WelcomeWeatherCondition;
    readonly label: string;
    readonly temperatureF: number;
    readonly feelsLikeF: number;
    readonly isDay: boolean;
    readonly windMph: number;
  } | null;
};

type WeatherGreetingContext = {
  readonly citySuffix: string;
  readonly inCity: string;
  readonly overCity: string;
  readonly period: string;
  readonly temp: string;
  readonly name: string;
};

type WelcomeWeather = NonNullable<WelcomeAmbient["weather"]>;

function entry(text: string, icon: WelcomeGreetingIcon): WelcomeGreetingEntry {
  return { text, icon };
}

function collectConditionGreetings(
  weather: WelcomeWeather,
  ctx: WeatherGreetingContext,
): readonly WelcomeGreetingEntry[] {
  const { citySuffix, inCity, overCity, period, temp, name } = ctx;
  switch (weather.condition) {
    case "rain":
    case "drizzle": {
      const rainIcon = weather.condition === "drizzle" ? "drizzle" : "rain";
      return [
        entry(`Rainy ${period}${inCity}, ${name}`, rainIcon),
        entry(`Good ${period} to stay in, ${name}`, rainIcon),
        entry(`Rain on the glass — what’s on your mind, ${name}?`, rainIcon),
      ];
    }
    case "snow":
      return [
        entry(`Snowy ${period}${inCity}, ${name}`, "snow"),
        entry(`Bundle up — snow${inCity}, ${name}`, "snow"),
      ];
    case "storm":
      return [
        entry(`Storm rolling through${citySuffix}, ${name}`, "storm"),
        entry(`Good weather for staying indoors, ${name}`, "storm"),
      ];
    case "fog":
      return [
        entry(`Foggy ${period}${inCity}, ${name}`, "fog"),
        entry(`Low clouds${overCity}, ${name}`, "fog"),
      ];
    case "clear":
      return weather.isDay
        ? [
            entry(`Clear skies${overCity}, ${name}`, "sun"),
            entry(`Bright ${period}${inCity}, ${name}`, "sun"),
            entry(`Clear and ${temp}${inCity}, ${name}`, "sun"),
          ]
        : [entry(`Clear night${inCity}, ${name}`, "moon")];
    case "partly_cloudy":
      return [
        entry(`Partly cloudy ${period}${inCity}, ${name}`, "partly_cloudy"),
        entry(`${temp} and calm${inCity}, ${name}`, "partly_cloudy"),
      ];
    case "overcast":
      return [
        entry(`Gray skies${overCity}, ${name}`, "cloud"),
        entry(`Overcast ${period}${inCity}, ${name}`, "cloud"),
      ];
  }
}

function collectTempAndWindGreetings(
  weather: WelcomeWeather,
  ctx: WeatherGreetingContext,
): readonly WelcomeGreetingEntry[] {
  const lines: WelcomeGreetingEntry[] = [];
  if (weather.temperatureF <= 38) {
    lines.push(entry(`Crisp ${ctx.temp}${ctx.inCity}, ${ctx.name}`, "snow"));
  } else if (weather.temperatureF >= 80) {
    lines.push(
      entry(`Warm ${ctx.temp} ${ctx.period}${ctx.inCity}, ${ctx.name}`, "sun"),
    );
  }
  if (weather.windMph >= 18) {
    lines.push(entry(`Breezy ${ctx.period}${ctx.inCity}, ${ctx.name}`, "wind"));
  }
  return lines;
}

export function collectWeatherGreetings(
  ambient: WelcomeAmbient,
  period: string,
  name: string,
): readonly WelcomeGreetingEntry[] {
  const weather = ambient.weather;
  if (weather === null) return [];
  const city = ambient.city;
  const ctx: WeatherGreetingContext = {
    citySuffix: city === null ? "" : ` ${city}`,
    inCity: city === null ? "" : ` in ${city}`,
    overCity: city === null ? "" : ` over ${city}`,
    period,
    temp: `${String(weather.temperatureF)}°`,
    name,
  };
  return [
    ...collectConditionGreetings(weather, ctx),
    ...collectTempAndWindGreetings(weather, ctx),
  ];
}
