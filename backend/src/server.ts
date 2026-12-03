import "dotenv/config";
import bcrypt from "bcryptjs";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type RequestHandler } from "express";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { clearSession, createSession, loadUser, publicUser, requireAdmin, requireAuth } from "./auth.js";
import { db, getSetting, seedAdministrator, setSetting } from "./database.js";
import { getWeather, refreshSavedLocations, searchLocations, WeatherError } from "./weather.js";

const app = express();
const port = Number(process.env.PORT) || 4000;
const allowedOrigin = process.env.FRONTEND_ORIGIN || "http://localhost:3000";
const apiKeyConfigured = () => Boolean(process.env.OPENWEATHER_API_KEY?.trim());

seedAdministrator();
app.use(cors({ origin: allowedOrigin, credentials: true }));
app.use(express.json({ limit: "32kb" }));
app.use(cookieParser());
app.use(loadUser);

const authAttempts = new Map<string, { count: number; resetAt: number }>();
const limitAuthAttempts: RequestHandler = (request, response, next) => {
  const now = Date.now();
  const key = request.ip || "unknown";
  const current = authAttempts.get(key);
  if (!current || current.resetAt <= now) {
    authAttempts.set(key, { count: 1, resetAt: now + 60000 });
    next();
    return;
  }
  if (current.count >= 12) {
    response.status(429).json({ error: "Too many sign-in attempts. Wait a minute and try again." });
    return;
  }
  current.count += 1;
  next();
};

app.get("/api/health", (_request, response) => {
  response.json({ status: "ok", configured: apiKeyConfigured() });
});

app.post("/api/auth/register", limitAuthAttempts, async (request, response) => {
  const parsed = z.object({
    username: z.string().trim().min(2).max(40),
    email: z.string().trim().email().max(254),
    password: z.string().min(10).max(128).regex(/[A-Za-z]/).regex(/[0-9]/).regex(/[^A-Za-z0-9]/),
  }).safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "Enter a name, valid email, and password with at least 10 characters, a number, and a symbol." });
    return;
  }
  try {
    const result = db.prepare("INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)")
      .run(parsed.data.username, parsed.data.email.toLowerCase(), await bcrypt.hash(parsed.data.password, 12));
    const user = db.prepare("SELECT id, username, email, role, created_at FROM users WHERE id = ?").get(result.lastInsertRowid) as UserRow;
    createSession(user.id, response);
    response.status(201).json({ user: publicUser(user) });
  } catch (error) {
    if (isUniqueConstraint(error)) response.status(409).json({ error: "An account with that email already exists." });
    else response.status(500).json({ error: "Account could not be created." });
  }
});

app.post("/api/auth/login", limitAuthAttempts, async (request, response) => {
  const parsed = z.object({ email: z.string().trim().email().max(254), password: z.string().min(1).max(128) }).safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "Enter a valid email address and password." });
    return;
  }
  const user = db.prepare("SELECT id, username, email, role, created_at, password_hash, active FROM users WHERE email = ? COLLATE NOCASE")
    .get(parsed.data.email) as (UserRow & { password_hash: string; active: number }) | undefined;
  if (!user || !user.active || !(await bcrypt.compare(parsed.data.password, user.password_hash))) {
    response.status(401).json({ error: "Email or password is incorrect." });
    return;
  }
  createSession(user.id, response);
  response.json({ user: publicUser(user) });
});

app.post("/api/auth/logout", requireAuth, (request, response) => {
  clearSession(request, response);
  response.json({ status: "signed_out" });
});

app.get("/api/auth/session", (request, response) => {
  response.json({ user: request.user || null });
});

app.patch("/api/auth/profile", requireAuth, async (request, response) => {
  const parsed = z.object({
    username: z.string().trim().min(2).max(40).optional(),
    email: z.string().trim().email().max(254).optional(),
    currentPassword: z.string().optional(),
    newPassword: z.string().min(10).max(128).regex(/[A-Za-z]/).regex(/[0-9]/).regex(/[^A-Za-z0-9]/).optional(),
  }).safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "Profile details are invalid, or the new password does not meet the requirements." });
    return;
  }
  const input = parsed.data;
  const current = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(request.user!.id) as { password_hash: string };
  if (input.newPassword && (!input.currentPassword || !(await bcrypt.compare(input.currentPassword, current.password_hash)))) {
    response.status(400).json({ error: "Current password is incorrect." });
    return;
  }
  try {
    const fields: string[] = [];
    const values: Array<string | number> = [];
    if (input.username) { fields.push("username = ?"); values.push(input.username); }
    if (input.email) { fields.push("email = ?"); values.push(input.email.toLowerCase()); }
    if (input.newPassword) { fields.push("password_hash = ?"); values.push(await bcrypt.hash(input.newPassword, 12)); }
    if (fields.length) db.prepare(`UPDATE users SET ${fields.join(", ")} WHERE id = ?`).run(...values, request.user!.id);
    const updated = db.prepare("SELECT id, username, email, role, created_at FROM users WHERE id = ?").get(request.user!.id) as UserRow;
    response.json({ user: publicUser(updated) });
  } catch (error) {
    if (isUniqueConstraint(error)) response.status(409).json({ error: "An account with that email already exists." });
    else response.status(500).json({ error: "Profile could not be updated." });
  }
});

app.get("/api/locations/search", async (request, response) => {
  try {
    const query = typeof request.query.query === "string" ? request.query.query : "";
    response.json({ results: await searchLocations(query) });
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/locations", requireAuth, (request, response) => {
  const locations = db.prepare("SELECT id, name, country, latitude, longitude, is_default AS isDefault FROM locations WHERE user_id = ? ORDER BY is_default DESC, name")
    .all(request.user!.id);
  response.json({ locations });
});

app.post("/api/locations", requireAuth, (request, response) => {
  const parsed = locationSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "Select a valid location from the search results." });
    return;
  }
  const count = db.prepare("SELECT COUNT(*) AS count FROM locations WHERE user_id = ?").get(request.user!.id) as { count: number };
  if (count.count >= 20) {
    response.status(400).json({ error: "You can save up to 20 locations." });
    return;
  }
  try {
    const makeDefault = Boolean(parsed.data.isDefault) || count.count === 0;
    const transaction = db.transaction(() => {
      if (makeDefault) db.prepare("UPDATE locations SET is_default = 0 WHERE user_id = ?").run(request.user!.id);
      return db.prepare("INSERT INTO locations (user_id, name, country, latitude, longitude, is_default) VALUES (?, ?, ?, ?, ?, ?)")
        .run(request.user!.id, parsed.data.name, parsed.data.country, parsed.data.latitude, parsed.data.longitude, makeDefault ? 1 : 0);
    });
    const result = transaction();
    response.status(201).json({ location: db.prepare("SELECT id, name, country, latitude, longitude, is_default AS isDefault FROM locations WHERE id = ?").get(result.lastInsertRowid) });
  } catch (error) {
    if (isUniqueConstraint(error)) response.status(409).json({ error: "That location is already saved." });
    else response.status(500).json({ error: "Location could not be saved." });
  }
});

app.patch("/api/locations/:id", requireAuth, (request, response) => {
  const parsed = z.object({ name: z.string().trim().min(2).max(80).optional(), isDefault: z.boolean().optional() }).safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ error: "Location changes are invalid." }); return; }
  const locationId = Number(request.params.id);
  const existing = db.prepare("SELECT id FROM locations WHERE id = ? AND user_id = ?").get(locationId, request.user!.id);
  if (!existing) { response.status(404).json({ error: "Saved location not found." }); return; }
  const update = db.transaction(() => {
    if (parsed.data.isDefault) db.prepare("UPDATE locations SET is_default = 0 WHERE user_id = ?").run(request.user!.id);
    if (parsed.data.name !== undefined || parsed.data.isDefault !== undefined) {
      db.prepare("UPDATE locations SET name = COALESCE(?, name), is_default = COALESCE(?, is_default) WHERE id = ? AND user_id = ?")
        .run(parsed.data.name ?? null, parsed.data.isDefault === undefined ? null : Number(parsed.data.isDefault), locationId, request.user!.id);
    }
  });
  update();
  response.json({ status: "updated" });
});

app.delete("/api/locations/:id", requireAuth, (request, response) => {
  const locationId = Number(request.params.id);
  const existing = db.prepare("SELECT is_default FROM locations WHERE id = ? AND user_id = ?").get(locationId, request.user!.id) as { is_default: number } | undefined;
  if (!existing) { response.status(404).json({ error: "Saved location not found." }); return; }
  const transaction = db.transaction(() => {
    db.prepare("DELETE FROM locations WHERE id = ? AND user_id = ?").run(locationId, request.user!.id);
    if (existing.is_default) db.prepare("UPDATE locations SET is_default = 1 WHERE id = (SELECT id FROM locations WHERE user_id = ? ORDER BY id LIMIT 1)").run(request.user!.id);
  });
  transaction();
  response.json({ status: "deleted" });
});

app.get("/api/weather", async (request, response) => {
  const parsed = z.object({
    city: z.string().optional(),
    lat: z.coerce.number().min(-90).max(90).optional(),
    lon: z.coerce.number().min(-180).max(180).optional(),
    locationId: z.coerce.number().int().positive().optional(),
    units: z.enum(["celsius", "fahrenheit"]).default("celsius"),
    hours: z.coerce.number().pipe(z.union([z.literal(24), z.literal(48)])).default(24),
  }).safeParse(request.query);
  if (!parsed.success) { response.status(400).json({ error: "Weather request parameters are invalid." }); return; }
  try {
    const locationId = parsed.data.locationId;
    if (locationId && !request.user) { response.status(401).json({ error: "Sign in to use saved locations." }); return; }
    const savedLocation = locationId ? db.prepare("SELECT id, latitude, longitude FROM locations WHERE id = ? AND user_id = ?").get(locationId, request.user!.id) as { id: number; latitude: number; longitude: number } | undefined : undefined;
    if (locationId && !savedLocation) { response.status(404).json({ error: "Saved location not found." }); return; }
    const weather = await getWeather({
      city: parsed.data.city,
      latitude: savedLocation?.latitude ?? parsed.data.lat,
      longitude: savedLocation?.longitude ?? parsed.data.lon,
      units: parsed.data.units,
      hours: parsed.data.hours,
      locationId: savedLocation?.id,
      userId: request.user?.id,
    });
    response.json(weather);
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/alerts", requireAuth, (request, response) => {
  const alerts = db.prepare(`SELECT id, location_id AS locationId, location_name AS locationName, kind, message,
    expected_value AS expectedValue, generated_at AS generatedAt, read_at AS readAt
    FROM alerts WHERE user_id = ? ORDER BY generated_at DESC LIMIT 100`).all(request.user!.id);
  const rules = db.prepare(`SELECT rules.id, rules.location_id AS locationId, locations.name AS locationName,
    rules.kind, rules.threshold, rules.enabled FROM alert_rules rules
    JOIN locations ON locations.id = rules.location_id WHERE rules.user_id = ? ORDER BY locations.name, rules.kind`).all(request.user!.id);
  response.json({
    alerts,
    rules,
    defaults: {
      temperature: Number(getSetting("defaultTemperatureThresholdC")?.value || 35),
      wind: Number(getSetting("defaultWindThresholdKmh")?.value || 60),
      rainfall: Number(getSetting("defaultRainfallThresholdMm")?.value || 20),
    },
  });
});

app.post("/api/alerts/rules", requireAuth, (request, response) => {
  const parsed = z.object({ locationId: z.number().int().positive(), kind: z.enum(["temperature", "wind", "rainfall"]), threshold: z.number().min(0).max(1000) }).safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ error: "Choose a location, alert type, and valid threshold." }); return; }
  const ownsLocation = db.prepare("SELECT id FROM locations WHERE id = ? AND user_id = ?").get(parsed.data.locationId, request.user!.id);
  if (!ownsLocation) { response.status(404).json({ error: "Saved location not found." }); return; }
  const result = db.prepare("INSERT INTO alert_rules (user_id, location_id, kind, threshold) VALUES (?, ?, ?, ?)")
    .run(request.user!.id, parsed.data.locationId, parsed.data.kind, parsed.data.threshold);
  response.status(201).json({ ruleId: result.lastInsertRowid });
});

app.patch("/api/alerts/rules/:id", requireAuth, (request, response) => {
  const parsed = z.object({ enabled: z.boolean().optional(), threshold: z.number().min(0).max(1000).optional() }).safeParse(request.body);
  if (!parsed.success || (parsed.data.enabled === undefined && parsed.data.threshold === undefined)) { response.status(400).json({ error: "Provide a valid threshold or enabled state." }); return; }
  const ruleId = Number(request.params.id);
  const rule = db.prepare("SELECT id FROM alert_rules WHERE id = ? AND user_id = ?").get(ruleId, request.user!.id);
  if (!rule) { response.status(404).json({ error: "Alert rule not found." }); return; }
  db.prepare("UPDATE alert_rules SET enabled = COALESCE(?, enabled), threshold = COALESCE(?, threshold) WHERE id = ?")
    .run(parsed.data.enabled === undefined ? null : Number(parsed.data.enabled), parsed.data.threshold ?? null, ruleId);
  response.json({ status: "updated" });
});

app.delete("/api/alerts/rules/:id", requireAuth, (request, response) => {
  const result = db.prepare("DELETE FROM alert_rules WHERE id = ? AND user_id = ?").run(Number(request.params.id), request.user!.id);
  if (!result.changes) { response.status(404).json({ error: "Alert rule not found." }); return; }
  response.json({ status: "deleted" });
});

app.patch("/api/alerts/:id/read", requireAuth, (request, response) => {
  const result = db.prepare("UPDATE alerts SET read_at = ? WHERE id = ? AND user_id = ?").run(new Date().toISOString(), Number(request.params.id), request.user!.id);
  if (!result.changes) { response.status(404).json({ error: "Alert not found." }); return; }
  response.json({ status: "read" });
});

app.get("/api/reports", requireAuth, (request, response) => {
  const parsed = z.object({ locationId: z.coerce.number().int().positive(), start: z.string().date(), end: z.string().date() }).safeParse(request.query);
  if (!parsed.success || parsed.data.start > parsed.data.end) { response.status(400).json({ error: "Choose a location and a valid start and end date." }); return; }
  const location = db.prepare("SELECT id, name, country FROM locations WHERE id = ? AND user_id = ?").get(parsed.data.locationId, request.user!.id) as { id: number; name: string; country: string } | undefined;
  if (!location) { response.status(404).json({ error: "Saved location not found." }); return; }
  const records = db.prepare(`SELECT captured_at AS capturedAt, temperature_c AS temperatureC, humidity,
    wind_kmh AS windKmh, rainfall_mm AS rainfallMm, condition FROM weather_snapshots
    WHERE location_name = ? AND captured_at >= ? AND captured_at < ? ORDER BY captured_at`)
    .all(location.name, `${parsed.data.start}T00:00:00.000Z`, `${addDays(parsed.data.end, 1)}T00:00:00.000Z`) as WeatherSnapshot[];
  if (!records.length) { response.status(404).json({ error: "No stored weather data is available for that period. Snapshots accumulate as the service runs." }); return; }
  const temperatures = records.map((item) => item.temperatureC);
  response.json({
    location,
    period: { start: parsed.data.start, end: parsed.data.end },
    sampleCount: records.length,
    summary: {
      averageTemperatureC: round(temperatures.reduce((sum, value) => sum + value, 0) / temperatures.length),
      highestTemperatureC: Math.max(...temperatures),
      lowestTemperatureC: Math.min(...temperatures),
      totalRainfallMm: round(records.reduce((sum, item) => sum + item.rainfallMm, 0)),
      averageHumidity: round(records.reduce((sum, item) => sum + item.humidity, 0) / records.length),
      averageWindKmh: round(records.reduce((sum, item) => sum + item.windKmh, 0) / records.length),
    },
    records,
  });
});

app.get("/api/admin/users", requireAdmin, (_request, response) => {
  const users = db.prepare("SELECT id, username, email, role, active, created_at AS createdAt FROM users ORDER BY created_at DESC").all();
  response.json({ users });
});

app.patch("/api/admin/users/:id", requireAdmin, (request, response) => {
  const parsed = z.object({ username: z.string().trim().min(2).max(40).optional(), email: z.string().trim().email().max(254).optional(), role: z.enum(["user", "admin"]).optional(), active: z.boolean().optional() }).safeParse(request.body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) { response.status(400).json({ error: "Provide valid account fields to update." }); return; }
  const id = Number(request.params.id);
  const target = db.prepare("SELECT id, role, active FROM users WHERE id = ?").get(id) as { id: number; role: string; active: number } | undefined;
  if (!target) { response.status(404).json({ error: "Account not found." }); return; }
  if (id === request.user!.id && (parsed.data.active === false || parsed.data.role === "user")) { response.status(400).json({ error: "You cannot disable or demote your own administrator account." }); return; }
  if (target.role === "admin" && target.active && (parsed.data.role === "user" || parsed.data.active === false)) {
    const activeAdmins = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND active = 1").get() as { count: number };
    if (activeAdmins.count <= 1) { response.status(400).json({ error: "At least one active administrator must remain." }); return; }
  }
  try {
    db.prepare(`UPDATE users SET username = COALESCE(?, username), email = COALESCE(?, email), role = COALESCE(?, role), active = COALESCE(?, active) WHERE id = ?`)
      .run(parsed.data.username ?? null, parsed.data.email?.toLowerCase() ?? null, parsed.data.role ?? null, parsed.data.active === undefined ? null : Number(parsed.data.active), id);
    response.json({ status: "updated" });
  } catch (error) {
    if (isUniqueConstraint(error)) response.status(409).json({ error: "That email is already in use." });
    else response.status(500).json({ error: "Account could not be updated." });
  }
});

app.get("/api/admin/snapshots", requireAdmin, (request, response) => {
  const parsed = z.object({ limit: z.coerce.number().int().min(1).max(200).default(100), query: z.string().optional() }).safeParse(request.query);
  if (!parsed.success) { response.status(400).json({ error: "Snapshot filters are invalid." }); return; }
  const query = parsed.data.query?.trim();
  const records = query
    ? db.prepare("SELECT * FROM weather_snapshots WHERE location_name LIKE ? ORDER BY captured_at DESC LIMIT ?").all(`%${query.slice(0, 80)}%`, parsed.data.limit)
    : db.prepare("SELECT * FROM weather_snapshots ORDER BY captured_at DESC LIMIT ?").all(parsed.data.limit);
  response.json({ records });
});

app.post("/api/admin/snapshots/cleanup", requireAdmin, (_request, response) => {
  const retentionDays = Number(getSetting("retentionDays")?.value || 90);
  const result = db.prepare("DELETE FROM weather_snapshots WHERE captured_at < ?")
    .run(new Date(Date.now() - retentionDays * 86400000).toISOString());
  response.json({ removed: result.changes, retentionDays });
});

app.get("/api/admin/settings", requireAdmin, (_request, response) => {
  response.json({
    refreshIntervalMinutes: Number(getSetting("refreshIntervalMinutes")?.value || 30),
    retentionDays: Number(getSetting("retentionDays")?.value || 90),
    defaultTemperatureThresholdC: Number(getSetting("defaultTemperatureThresholdC")?.value || 35),
    defaultWindThresholdKmh: Number(getSetting("defaultWindThresholdKmh")?.value || 60),
    defaultRainfallThresholdMm: Number(getSetting("defaultRainfallThresholdMm")?.value || 20),
    provider: "OpenWeatherMap",
    providerKeyConfigured: apiKeyConfigured(),
  });
});

app.put("/api/admin/settings", requireAdmin, async (request, response) => {
  const parsed = z.object({
    refreshIntervalMinutes: z.number().int().min(5).max(1440).optional(),
    retentionDays: z.number().int().min(1).max(3650).optional(),
    defaultTemperatureThresholdC: z.number().min(-80).max(60).optional(),
    defaultWindThresholdKmh: z.number().min(0).max(500).optional(),
    defaultRainfallThresholdMm: z.number().min(0).max(2000).optional(),
    providerApiKey: z.string().trim().min(20).max(200).optional(),
  }).safeParse(request.body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) { response.status(400).json({ error: "Settings values are invalid." }); return; }
  const settings = parsed.data;
  for (const key of ["refreshIntervalMinutes", "retentionDays", "defaultTemperatureThresholdC", "defaultWindThresholdKmh", "defaultRainfallThresholdMm"] as const) {
    if (settings[key] !== undefined) setSetting(key, settings[key]!);
  }
  if (settings.providerApiKey) {
    if (/[\r\n]/.test(settings.providerApiKey)) { response.status(400).json({ error: "Provider key format is invalid." }); return; }
    try { await updateEnvProviderKey(settings.providerApiKey); }
    catch { response.status(500).json({ error: "Provider key could not be saved to backend/.env." }); return; }
  }
  restartRefreshLoop();
  response.json({ status: "updated", providerKeyConfigured: apiKeyConfigured() });
});

const refreshLoop: { timer?: ReturnType<typeof setTimeout> } = {};
function restartRefreshLoop() {
  if (refreshLoop.timer) clearTimeout(refreshLoop.timer);
  const minutes = Number(getSetting("refreshIntervalMinutes")?.value || 30);
  refreshLoop.timer = setTimeout(async () => {
    await refreshSavedLocations();
    restartRefreshLoop();
  }, minutes * 60000);
  refreshLoop.timer.unref?.();
}
restartRefreshLoop();

app.listen(port, () => {
  console.log(`Weather API listening on http://localhost:${port}`);
  if (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD) console.warn("Admin bootstrap is not configured. Set ADMIN_EMAIL and ADMIN_PASSWORD in backend/.env.");
});

function sendError(response: express.Response, error: unknown) {
  if (error instanceof WeatherError) response.status(error.status).json({ error: error.message });
  else {
    console.error("Request failed:", error instanceof Error ? error.message : "unknown error");
    response.status(500).json({ error: "The request could not be completed." });
  }
}

function isUniqueConstraint(error: unknown) {
  return error instanceof Error && error.message.includes("UNIQUE constraint failed");
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function round(value: number) {
  return Math.round(value * 10) / 10;
}

async function updateEnvProviderKey(key: string) {
  const envPath = resolve(process.cwd(), ".env");
  let contents = "";
  try { contents = await readFile(envPath, "utf8"); } catch { /* create the env file when it is missing */ }
  const lines = contents.split(/\r?\n/);
  const index = lines.findIndex((line) => /^\s*OPENWEATHER_API_KEY\s*=/.test(line));
  if (index >= 0) lines[index] = `OPENWEATHER_API_KEY=${key}`;
  else lines.push(`OPENWEATHER_API_KEY=${key}`);
  const updated = lines.filter((line, lineIndex) => line || lineIndex < lines.length - 1).join("\n");
  await writeFile(envPath, `${updated}\n`, { mode: 0o600 });
  process.env.OPENWEATHER_API_KEY = key;
}

const locationSchema = z.object({
  name: z.string().trim().min(2).max(80),
  country: z.string().max(80).default(""),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  isDefault: z.boolean().optional(),
});

type UserRow = { id: number; username: string; email: string; role: "user" | "admin"; created_at: string };
type WeatherSnapshot = { capturedAt: string; temperatureC: number; humidity: number; windKmh: number; rainfallMm: number; condition: string };