import "dotenv/config";
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import bcrypt from "bcryptjs";

const databasePath = resolve(process.env.DATABASE_PATH || "data/atmos.sqlite");
mkdirSync(dirname(databasePath), { recursive: true });

export const db = new Database(databasePath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS locations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    country TEXT NOT NULL DEFAULT '',
    latitude REAL NOT NULL,
    longitude REAL NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, latitude, longitude)
  );
  CREATE TABLE IF NOT EXISTS alert_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    location_id INTEGER NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('temperature', 'wind', 'rainfall')),
    threshold REAL NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    location_id INTEGER REFERENCES locations(id) ON DELETE SET NULL,
    rule_id INTEGER REFERENCES alert_rules(id) ON DELETE SET NULL,
    location_name TEXT NOT NULL,
    kind TEXT NOT NULL,
    message TEXT NOT NULL,
    expected_value REAL,
    generated_at TEXT NOT NULL,
    read_at TEXT
  );
  CREATE INDEX IF NOT EXISTS alerts_user_date ON alerts(user_id, generated_at DESC);
  CREATE TABLE IF NOT EXISTS weather_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    location_name TEXT NOT NULL,
    country TEXT NOT NULL DEFAULT '',
    latitude REAL,
    longitude REAL,
    captured_at TEXT NOT NULL,
    temperature_c REAL NOT NULL,
    humidity REAL NOT NULL,
    wind_kmh REAL NOT NULL,
    wind_direction INTEGER,
    rainfall_mm REAL NOT NULL DEFAULT 0,
    condition TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS snapshots_location_date ON weather_snapshots(location_name, captured_at);
  CREATE TABLE IF NOT EXISTS system_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

const defaultSettings: Record<string, string> = {
  refreshIntervalMinutes: process.env.REFRESH_INTERVAL_MINUTES || "30",
  retentionDays: process.env.WEATHER_RETENTION_DAYS || "90",
  defaultTemperatureThresholdC: "35",
  defaultWindThresholdKmh: "60",
  defaultRainfallThresholdMm: "20",
};
const insertSetting = db.prepare("INSERT OR IGNORE INTO system_settings (key, value) VALUES (?, ?)");
for (const [key, value] of Object.entries(defaultSettings)) insertSetting.run(key, value);

export function getSetting(key: string) {
  return db.prepare("SELECT value FROM system_settings WHERE key = ?").get(key) as { value: string } | undefined;
}

export function setSetting(key: string, value: string | number) {
  db.prepare("INSERT INTO system_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(value));
}

export function seedAdministrator() {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) return;
  if (password.length < 12) throw new Error("ADMIN_PASSWORD must contain at least 12 characters.");
  if (getSetting("adminBootstrapEmail")?.value === email) return;

  const adminCount = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'").get() as { count: number };
  const existing = db.prepare("SELECT id, role FROM users WHERE email = ? COLLATE NOCASE").get(email) as { id: number; role: string } | undefined;
  const passwordHash = bcrypt.hashSync(password, 12);
  if (existing) {
    if (existing.role !== "admin" && adminCount.count > 0) return;
    db.prepare("UPDATE users SET role = 'admin', password_hash = ?, active = 1 WHERE id = ?").run(passwordHash, existing.id);
    setSetting("adminBootstrapEmail", email);
    return;
  }

  if (adminCount.count > 0) return;
  db.prepare("INSERT INTO users (username, email, password_hash, role) VALUES (?, ?, ?, 'admin')").run("Administrator", email, passwordHash);
  setSetting("adminBootstrapEmail", email);
}