import { z } from "zod";
import { db, getSetting } from "./database.js";

const providerBase = "https://api.openweathermap.org/data/2.5";
const geocodingBase = "https://api.openweathermap.org/geo/1.0";
const currentSchema = z.object({
  name: z.string(),
  timezone: z.number(),
  coord: z.object({ lat: z.number(), lon: z.number() }),
  main: z.object({ temp: z.number(), feels_like: z.number(), humidity: z.number().min(0).max(100), pressure: z.number() }),
  weather: z.array(z.object({ description: z.string(), icon: z.string() })).min(1),
  wind: z.object({ speed: z.number(), deg: z.number().optional() }),
  visibility: z.number(),
  rain: z.object({ "1h": z.number().optional() }).optional(),
  sys: z.object({ country: z.string().optional(), sunrise: z.number(), sunset: z.number() }),
});
const forecastSchema = z.object({ list: z.array(z.object({
  dt: z.number(),
  dt_txt: z.string(),
  main: z.object({ temp: z.number(), temp_min: z.number(), temp_max: z.number(), humidity: z.number() }),
  weather: z.array(z.object({ description: z.string(), icon: z.string() })).min(1),
  pop: z.number().optional(),
  wind: z.object({ speed: z.number(), deg: z.number().optional() }),
  rain: z.object({ "3h": z.number().optional() }).optional(),
})).min(1) });

export class WeatherError extends Error {
  constructor(message: string, public readonly status = 502) {
    super(message);
  }
}

export type WeatherRequest = {
  city?: string;
  latitude?: number;
  longitude?: number;
  units?: "celsius" | "fahrenheit";
  hours?: 24 | 48;
  userId?: number;
  locationId?: number;
};

function apiKey() {
  const key = process.env.OPENWEATHER_API_KEY?.trim();
  if (!key) throw new WeatherError("Weather API key is missing. Set OPENWEATHER_API_KEY in backend/.env.", 503);
  return key;
}

async function providerJson(url: string) {
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  } catch {
    throw new WeatherError("The weather provider timed out or is unavailable. Please try again.", 504);
  }
  if (!response.ok) {
    if (response.status === 404) throw new WeatherError("We couldn't find that place. Check the spelling and select a matching location.", 404);
    if (response.status === 401) throw new WeatherError("The weather provider rejected its API key. Check backend/.env.", 502);
    if (response.status === 429) throw new WeatherError("The weather provider usage limit has been reached. Try again later.", 503);
    throw new WeatherError("The weather provider is temporarily unavailable.", 502);
  }
  return response.json() as Promise<unknown>;
}

function fahrenheit(celsius: number) {
  return celsius * 9 / 5 + 32;
}

function localTime(unixSeconds: number, offsetSeconds: number) {
  return new Date((unixSeconds + offsetSeconds) * 1000).toLocaleTimeString("en", { timeZone: "UTC", hour: "numeric", minute: "2-digit" });
}

function windDirection(degrees?: number) {
  if (degrees === undefined) return "Unknown";
  return ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(degrees / 45) % 8];
}

function createAlert(userId: number, locationId: number, locationName: string, kind: string, message: string, value: number, ruleId: number | null) {
  const recentlyCreated = db.prepare(`
    SELECT id FROM alerts WHERE user_id = ? AND location_id = ? AND kind = ?
      AND generated_at > datetime('now', '-6 hours')
  `).get(userId, locationId, kind);
  if (!recentlyCreated) {
    db.prepare(`
      INSERT INTO alerts (user_id, location_id, rule_id, location_name, kind, message, expected_value, generated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(userId, locationId, ruleId, locationName, kind, message, value, new Date().toISOString());
  }
}

function evaluateRules(input: { locationId?: number; locationName: string; userId?: number; tempC: number; windKmh: number; rainMm: number }) {
  if (!input.locationId) return;
  const rules = db.prepare(`
    SELECT id, user_id, kind, threshold FROM alert_rules
    WHERE location_id = ? AND enabled = 1
  `).all(input.locationId) as Array<{ id: number; user_id: number; kind: "temperature" | "wind" | "rainfall"; threshold: number }>;
  for (const rule of rules) {
    const value = rule.kind === "temperature" ? input.tempC : rule.kind === "wind" ? input.windKmh : input.rainMm;
    if (value > rule.threshold) {
      const label = rule.kind === "temperature" ? "temperature" : rule.kind === "wind" ? "wind speed" : "expected rainfall";
      const unit = rule.kind === "temperature" ? "°C" : rule.kind === "wind" ? "km/h" : "mm";
      createAlert(rule.user_id, input.locationId, input.locationName, rule.kind, `${label} is above your ${rule.threshold}${unit} alert threshold.`, value, rule.id);
    }
  }
}

export async function searchLocations(query: string) {
  const cleaned = query.trim();
  if (cleaned.length < 2) throw new WeatherError("Enter at least two characters to search.", 400);
  const url = new URL(`${geocodingBase}/direct`);
  url.search = new URLSearchParams({ q: cleaned.slice(0, 100), limit: "6", appid: apiKey() }).toString();
  const data = await providerJson(url.toString());
  const results = z.array(z.object({ name: z.string(), lat: z.number(), lon: z.number(), country: z.string().optional(), state: z.string().optional() })).safeParse(data);
  if (!results.success) throw new WeatherError("The location search returned incomplete data.");
  return results.data.map((item) => ({
    name: item.name,
    country: item.country || "",
    state: item.state || "",
    latitude: item.lat,
    longitude: item.lon,
    label: [item.name, item.state, item.country].filter(Boolean).join(", "),
  }));
}

export async function getWeather(input: WeatherRequest) {
  const params = new URLSearchParams({ appid: apiKey(), units: "metric" });
  if (Number.isFinite(input.latitude) && Number.isFinite(input.longitude)) {
    params.set("lat", String(input.latitude));
    params.set("lon", String(input.longitude));
  } else if (input.city?.trim()) {
    params.set("q", input.city.trim().slice(0, 100));
  } else {
    throw new WeatherError("Provide a city or valid latitude and longitude.", 400);
  }

  const [currentRaw, forecastRaw] = await Promise.all([
    providerJson(`${providerBase}/weather?${params}`),
    providerJson(`${providerBase}/forecast?${params}`),
  ]);
  const currentParsed = currentSchema.safeParse(currentRaw);
  const forecastParsed = forecastSchema.safeParse(forecastRaw);
  if (!currentParsed.success || !forecastParsed.success) throw new WeatherError("The weather provider returned incomplete or invalid data.");
  const current = currentParsed.data;
  const forecast = forecastParsed.data.list;
  const selectedHours = input.hours === 48 ? 16 : 8;
  const hourlyItems = forecast.slice(0, selectedHours);

  const days = new Map<string, typeof forecast>();
  for (const item of forecast) {
    const date = item.dt_txt.slice(0, 10);
    const entries = days.get(date) || [];
    entries.push(item);
    days.set(date, entries);
  }
  const daily = [...days.entries()].slice(0, 5).map(([date, entries]) => {
    const representative = entries.reduce((closest, entry) => Math.abs(Number(entry.dt_txt.slice(11, 13)) - 12) < Math.abs(Number(closest.dt_txt.slice(11, 13)) - 12) ? entry : closest);
    return {
      date,
      highC: Math.max(...entries.map((item) => item.main.temp_max)),
      lowC: Math.min(...entries.map((item) => item.main.temp_min)),
      icon: representative.weather[0].icon,
      description: representative.weather[0].description,
      precipitation: Math.max(...entries.map((item) => Math.round((item.pop || 0) * 100))),
      rainfallMm: entries.reduce((sum, item) => sum + (item.rain?.["3h"] || 0), 0),
    };
  });

  const rain24h = forecast.slice(0, 8).reduce((sum, item) => sum + (item.rain?.["3h"] || 0), 0);
  const capturedAt = new Date().toISOString();
  const windKmh = current.wind.speed * 3.6;
  const rainfallMm = current.rain?.["1h"] || rain24h;
  db.prepare(`
    INSERT INTO weather_snapshots (location_name, country, latitude, longitude, captured_at, temperature_c, humidity, wind_kmh, wind_direction, rainfall_mm, condition)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(current.name, current.sys.country || "", current.coord.lat, current.coord.lon, capturedAt, current.main.temp, current.main.humidity, windKmh, current.wind.deg ?? null, rainfallMm, current.weather[0].description);

  evaluateRules({ locationId: input.locationId, locationName: current.name, userId: input.userId, tempC: current.main.temp, windKmh, rainMm: rain24h });
  const useFahrenheit = input.units === "fahrenheit";
  const convertTemp = useFahrenheit ? fahrenheit : (value: number) => value;

  return {
    location: { name: current.name, country: current.sys.country || "", latitude: current.coord.lat, longitude: current.coord.lon, localTime: localTime(Math.floor(Date.now() / 1000), current.timezone) },
    source: "OpenWeatherMap",
    updatedAt: capturedAt,
    units: input.units || "celsius",
    current: {
      temp: convertTemp(current.main.temp),
      feelsLike: convertTemp(current.main.feels_like),
      description: current.weather[0].description,
      humidity: current.main.humidity,
      windSpeed: useFahrenheit ? current.wind.speed * 2.23694 : windKmh,
      windUnit: useFahrenheit ? "mph" : "km/h",
      windDirection: windDirection(current.wind.deg),
      pressure: current.main.pressure,
      visibility: current.visibility,
      icon: current.weather[0].icon,
      precipitationMm: rainfallMm,
      sunrise: localTime(current.sys.sunrise, current.timezone),
      sunset: localTime(current.sys.sunset, current.timezone),
    },
    hourly: hourlyItems.map((item) => ({
      time: item.dt_txt,
      temp: convertTemp(item.main.temp),
      humidity: item.main.humidity,
      windSpeed: useFahrenheit ? item.wind.speed * 2.23694 : item.wind.speed * 3.6,
      windDirection: windDirection(item.wind.deg),
      icon: item.weather[0].icon,
      precipitation: Math.round((item.pop || 0) * 100),
      rainfallMm: item.rain?.["3h"] || 0,
    })),
    daily: daily.map((item) => ({
      ...item,
      high: convertTemp(item.highC),
      low: convertTemp(item.lowC),
      highC: undefined,
      lowC: undefined,
    })),
  };
}

export async function refreshSavedLocations() {
  const locations = db.prepare("SELECT id, name, latitude, longitude FROM locations").all() as Array<{ id: number; name: string; latitude: number; longitude: number }>;
  for (const location of locations) {
    try {
      await getWeather({ latitude: location.latitude, longitude: location.longitude, locationId: location.id });
    } catch (error) {
      console.error(`Scheduled weather refresh failed for ${location.name}:`, error instanceof Error ? error.message : "unknown error");
    }
  }
  const retentionDays = Number(getSetting("retentionDays")?.value || 90);
  db.prepare("DELETE FROM weather_snapshots WHERE captured_at < ?").run(new Date(Date.now() - retentionDays * 86400000).toISOString());
}