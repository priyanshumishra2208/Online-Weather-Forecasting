"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  Activity, ArrowUp, Bell, Bookmark, Check, ChevronDown, Cloud, CloudDrizzle, CloudFog,
  CloudLightning, CloudRain, CloudSun, Droplets, FileText, Gauge, LocateFixed,
  LogIn, LogOut, MapPin, Moon, Plus, RefreshCw, Search, Settings, Shield, Sun, Sunrise,
  Sunset, Trash2, UserRound, Users, Wind, X,
} from "lucide-react";
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer,
  Tooltip, XAxis, YAxis,
} from "recharts";

const apiBase = process.env.NEXT_PUBLIC_WEATHER_API_URL || "http://localhost:4000";
type Role = "user" | "admin";
type User = { id: number; username: string; email: string; role: Role; createdAt: string };
type Location = { id: number; name: string; country: string; latitude: number; longitude: number; isDefault: boolean };
type LocationResult = { name: string; country: string; state: string; latitude: number; longitude: number; label: string };
type Weather = {
  location: { name: string; country: string; latitude: number; longitude: number; localTime: string };
  source: string; updatedAt: string; units: "celsius" | "fahrenheit";
  current: { temp: number; feelsLike: number; description: string; humidity: number; windSpeed: number; windUnit: string; windDirection: string; pressure: number; visibility: number; icon: string; precipitationMm: number; sunrise: string; sunset: string };
  hourly: Array<{ time: string; temp: number; humidity: number; windSpeed: number; windDirection: string; icon: string; precipitation: number; rainfallMm: number }>;
  daily: Array<{ date: string; high: number; low: number; icon: string; description: string; precipitation: number; rainfallMm: number }>;
};
type AlertRule = { id: number; locationId: number; locationName: string; kind: string; threshold: number; enabled: number };
type Alert = { id: number; locationName: string; kind: string; message: string; expectedValue: number; generatedAt: string; readAt: string | null };
type AlertDefaults = { temperature: number; wind: number; rainfall: number };
type AdminUser = { id: number; username: string; email: string; role: Role; active: number | boolean; createdAt: string };
type Page = "weather" | "locations" | "alerts" | "reports" | "profile" | "admin";

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiBase}${path}`, {
    ...init,
    credentials: "include",
    headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers },
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data as T;
}

function weatherIcon(code: string, size = 25) {
  const props = { size, strokeWidth: 1.7, "aria-hidden": true as const };
  if (code.startsWith("11")) return <CloudLightning {...props} />;
  if (code.startsWith("09") || code.startsWith("10")) return <CloudRain {...props} />;
  if (code.startsWith("13")) return <CloudDrizzle {...props} />;
  if (code.startsWith("50")) return <CloudFog {...props} />;
  if (code.startsWith("02") || code.startsWith("03") || code.startsWith("04")) return <CloudSun {...props} />;
  if (code.startsWith("01")) return <Sun {...props} />;
  return <Cloud {...props} />;
}

function localHour(value: string) {
  return new Date(`${value.replace(" ", "T")}Z`).toLocaleTimeString([], { hour: "numeric" });
}

function PageTitle({ eyebrow, title, action }: { eyebrow: string; title: string; action?: ReactNode }) {
  return <div className="page-title"><div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1></div>{action}</div>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

export default function Home() {
  const [user, setUser] = useState<User | null>(null);
  const [page, setPage] = useState<Page>("weather");
  const [authMode, setAuthMode] = useState<"login" | "register" | null>(null);
  const [authForm, setAuthForm] = useState({ username: "", email: "", password: "" });
  const [profileForm, setProfileForm] = useState({ username: "", email: "", currentPassword: "", newPassword: "" });
  const [forecast, setForecast] = useState<Weather | null>(null);
  const [locations, setLocations] = useState<Location[]>([]);
  const [selectedLocation, setSelectedLocation] = useState<Location | LocationResult | null>(null);
  const [locationId, setLocationId] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<LocationResult[]>([]);
  const [units, setUnits] = useState<"celsius" | "fahrenheit">("celsius");
  const [hours, setHours] = useState<24 | 48>(24);
  const [refreshKey, setRefreshKey] = useState(0);
  const [dark, setDark] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [alertDefaults, setAlertDefaults] = useState<AlertDefaults>({ temperature: 35, wind: 60, rainfall: 20 });
  const [ruleForm, setRuleForm] = useState({ locationId: "", kind: "temperature", threshold: "35" });
  const [reportDates, setReportDates] = useState({ start: "", end: "" });
  const [report, setReport] = useState<Record<string, unknown> | null>(null);
  const [adminUsers, setAdminUsers] = useState<AdminUser[]>([]);
  const [snapshots, setSnapshots] = useState<Array<Record<string, unknown>>>([]);
  const [settings, setSettings] = useState<Record<string, number | boolean | string>>({});
  const [providerKey, setProviderKey] = useState("");
  const [editLocation, setEditLocation] = useState<{ id: number; name: string } | null>(null);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setDark(localStorage.getItem("weather-theme") === "dark");
      const today = new Date().toISOString().slice(0, 10);
      setReportDates({ start: today, end: today });
    });
    api<{ user: User | null }>("/api/auth/session").then(({ user: sessionUser }) => {
      setUser(sessionUser);
      if (sessionUser) setProfileForm({ username: sessionUser.username, email: sessionUser.email, currentPassword: "", newPassword: "" });
    }).catch(() => undefined);
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    if (query.trim().length < 2) return () => controller.abort();
    const timer = setTimeout(() => {
      api<{ results: LocationResult[] }>(`/api/locations/search?query=${encodeURIComponent(query.trim())}`, { signal: controller.signal })
        .then((data) => setResults(data.results))
        .catch((reason: unknown) => { if (reason instanceof Error && reason.name !== "AbortError") showError(reason); });
    }, 350);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query]);

  useEffect(() => {
    if (!user) return;
    api<{ locations: Location[] }>("/api/locations").then(({ locations: saved }) => {
      setLocations(saved);
      setRuleForm((current) => ({ ...current, locationId: current.locationId || String(saved[0]?.id || "") }));
      const defaultLocation = saved.find((item) => item.isDefault) || saved[0];
      if (defaultLocation && !selectedLocation) {
        setSelectedLocation(defaultLocation);
        setLocationId(defaultLocation.id);
      }
    }).catch((reason: unknown) => showError(reason));
  }, [user, selectedLocation]);

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams({ units, hours: String(hours) });
    if (locationId) params.set("locationId", String(locationId));
    else if (selectedLocation) {
      params.set("lat", String(selectedLocation.latitude));
      params.set("lon", String(selectedLocation.longitude));
    } else params.set("city", "London");
    api<Weather>(`/api/weather?${params}`)
      .then((data) => { if (active) { setForecast(data); setError(""); } })
      .catch((reason: unknown) => { if (active) showError(reason); });
    return () => { active = false; };
  }, [selectedLocation, locationId, units, hours, refreshKey]);

  useEffect(() => {
    if (!user || (page !== "alerts" && page !== "weather")) return;
    api<{ alerts: Alert[]; rules: AlertRule[]; defaults: AlertDefaults }>("/api/alerts")
      .then((data) => { setAlerts(data.alerts); setRules(data.rules); setAlertDefaults(data.defaults); })
      .catch(() => undefined);
  }, [user, page, forecast?.updatedAt]);

  useEffect(() => {
    if (!user || page !== "admin" || user.role !== "admin") return;
    Promise.all([
      api<{ users: AdminUser[] }>("/api/admin/users"),
      api<{ records: Array<Record<string, unknown>> }>("/api/admin/snapshots?limit=30"),
      api<Record<string, number | boolean | string>>("/api/admin/settings"),
    ]).then(([userData, snapshotData, settingData]) => {
      setAdminUsers(userData.users);
      setSnapshots(snapshotData.records);
      setSettings(settingData);
    }).catch((reason: unknown) => showError(reason));
  }, [user, page]);

  function showError(reason: unknown) {
    setError(reason instanceof Error ? reason.message : "Something went wrong.");
    setNotice("");
  }

  function showNotice(message: string) {
    setNotice(message);
    setError("");
  }

  async function handleAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!authMode) return;
    setBusy(true);
    try {
      const data = await api<{ user: User }>(`/api/auth/${authMode === "register" ? "register" : "login"}`, { method: "POST", body: JSON.stringify(authForm) });
      setUser(data.user);
      setProfileForm({ username: data.user.username, email: data.user.email, currentPassword: "", newPassword: "" });
      setAuthMode(null);
      setAuthForm({ username: "", email: "", password: "" });
      showNotice(authMode === "register" ? "Your account is ready." : `Welcome back, ${data.user.username}.`);
    } catch (reason) { showError(reason); }
    finally { setBusy(false); }
  }

  async function signOut() {
    try { await api("/api/auth/logout", { method: "POST" }); } catch { /* clear local state even if the session expired */ }
    setUser(null); setPage("weather"); setLocationId(null); setSelectedLocation(null); setForecast(null);
    showNotice("You have signed out.");
  }

  function toggleTheme() {
    const next = !dark;
    setDark(next);
    localStorage.setItem("weather-theme", next ? "dark" : "light");
  }

  function chooseLocation(location: LocationResult | Location) {
    setSelectedLocation(location);
    setLocationId("id" in location ? location.id : null);
    setQuery(""); setResults([]); setPage("weather");
  }

  function useBrowserLocation() {
    if (!navigator.geolocation) { showError(new Error("Location is not available in this browser.")); return; }
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      setLocationId(null);
      setSelectedLocation({ name: "My location", country: "", latitude: coords.latitude, longitude: coords.longitude, state: "", label: "My location" });
      setPage("weather");
    }, () => showError(new Error("Location permission was not granted.")));
  }

  async function saveCurrentLocation() {
    if (!forecast) return;
    try {
      const data = await api<{ location: Location }>("/api/locations", {
        method: "POST",
        body: JSON.stringify({ name: forecast.location.name, country: forecast.location.country, latitude: forecast.location.latitude, longitude: forecast.location.longitude }),
      });
      setLocations((old) => [...old, data.location]);
      setSelectedLocation(data.location); setLocationId(data.location.id);
      showNotice(`${data.location.name} was saved to your locations.`);
    } catch (reason) { showError(reason); }
  }

  async function saveRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editLocation) return;
    try {
      await api(`/api/locations/${editLocation.id}`, { method: "PATCH", body: JSON.stringify({ name: editLocation.name }) });
      setLocations((current) => current.map((item) => item.id === editLocation.id ? { ...item, name: editLocation.name } : item));
      setEditLocation(null); showNotice("Location name updated.");
    } catch (reason) { showError(reason); }
  }

  async function removeLocation(location: Location) {
    try {
      await api(`/api/locations/${location.id}`, { method: "DELETE" });
      const remaining = locations.filter((item) => item.id !== location.id);
      setLocations(remaining);
      if (locationId === location.id) { setLocationId(remaining[0]?.id || null); setSelectedLocation(remaining[0] || null); }
      showNotice(`${location.name} was removed.`);
    } catch (reason) { showError(reason); }
  }

  async function makeDefault(location: Location) {
    try {
      await api(`/api/locations/${location.id}`, { method: "PATCH", body: JSON.stringify({ isDefault: true }) });
      setLocations((old) => old.map((item) => ({ ...item, isDefault: item.id === location.id })));
      showNotice(`${location.name} is now your default location.`);
    } catch (reason) { showError(reason); }
  }

  async function addRule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      await api("/api/alerts/rules", { method: "POST", body: JSON.stringify({ locationId: Number(ruleForm.locationId), kind: ruleForm.kind, threshold: Number(ruleForm.threshold) }) });
      const data = await api<{ alerts: Alert[]; rules: AlertRule[]; defaults: AlertDefaults }>("/api/alerts");
      setAlerts(data.alerts); setRules(data.rules); setAlertDefaults(data.defaults); showNotice("Your alert rule is active.");
    } catch (reason) { showError(reason); }
  }

  async function removeRule(id: number) {
    try {
      await api(`/api/alerts/rules/${id}`, { method: "DELETE" });
      setRules((old) => old.filter((rule) => rule.id !== id)); showNotice("Alert rule removed.");
    } catch (reason) { showError(reason); }
  }

  async function toggleRule(rule: AlertRule) {
    try {
      const enabled = !Boolean(rule.enabled);
      await api(`/api/alerts/rules/${rule.id}`, { method: "PATCH", body: JSON.stringify({ enabled }) });
      setRules((old) => old.map((item) => item.id === rule.id ? { ...item, enabled: enabled ? 1 : 0 } : item));
      showNotice(enabled ? "Alert rule resumed." : "Alert rule paused.");
    } catch (reason) { showError(reason); }
  }

  async function generateReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setReport(null);
    const location = Number(ruleForm.locationId || locations[0]?.id);
    try {
      const data = await api<Record<string, unknown>>(`/api/reports?locationId=${location}&start=${reportDates.start}&end=${reportDates.end}`);
      setReport(data); showNotice("Weather report generated from stored snapshots.");
    } catch (reason) { showError(reason); }
  }

  async function updateProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const { currentPassword, newPassword, ...details } = profileForm;
      const data = await api<{ user: User }>("/api/auth/profile", { method: "PATCH", body: JSON.stringify({ ...details, ...(newPassword ? { currentPassword, newPassword } : {}) }) });
      setUser(data.user); setProfileForm({ ...profileForm, currentPassword: "", newPassword: "" }); showNotice("Profile updated.");
    } catch (reason) { showError(reason); }
  }

  async function updateAdminUser(account: AdminUser, change: Partial<AdminUser>) {
    try {
      await api(`/api/admin/users/${account.id}`, { method: "PATCH", body: JSON.stringify(change) });
      setAdminUsers((old) => old.map((item) => item.id === account.id ? { ...item, ...change } : item)); showNotice("Account permissions updated.");
    } catch (reason) { showError(reason); }
  }

  async function cleanupSnapshots() {
    try {
      const result = await api<{ removed: number }>("/api/admin/snapshots/cleanup", { method: "POST" });
      const data = await api<{ records: Array<Record<string, unknown>> }>("/api/admin/snapshots?limit=30");
      setSnapshots(data.records); showNotice(`${result.removed} outdated records removed.`);
    } catch (reason) { showError(reason); }
  }

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const numericSettings = Object.fromEntries(Object.entries(settings).filter(([key, value]) => key !== "provider" && key !== "providerKeyConfigured" && typeof value === "number"));
    try {
      const body = { ...numericSettings, ...(providerKey ? { providerApiKey: providerKey } : {}) };
      const data = await api<{ providerKeyConfigured: boolean }>("/api/admin/settings", { method: "PUT", body: JSON.stringify(body) });
      setSettings((old) => ({ ...old, providerKeyConfigured: data.providerKeyConfigured }));
      setProviderKey(""); showNotice("System settings saved. The provider key is never returned to the browser.");
    } catch (reason) { showError(reason); }
  }

  const nav: Array<{ id: Page; label: string; icon: ReactNode }> = [
    { id: "weather", label: "Weather", icon: <Activity size={17} /> },
    ...(user ? [
      { id: "locations" as Page, label: "Saved places", icon: <Bookmark size={17} /> },
      { id: "alerts" as Page, label: "Alerts", icon: <Bell size={17} /> },
      { id: "reports" as Page, label: "Reports", icon: <FileText size={17} /> },
    ] : []),
    ...(user?.role === "admin" ? [{ id: "admin" as Page, label: "Administration", icon: <Shield size={17} /> }] : []),
  ];
  const degrees = units === "celsius" ? "°C" : "°F";

  return (
    <main className={dark ? "weather-app dark" : "weather-app"}>
      <div className="shell app-shell">
        <header className="topbar">
          <a className="brand" href="#" onClick={(event) => { event.preventDefault(); setPage("weather"); }} aria-label="Atmos home"><span className="brand-mark"><Sun size={19} /></span><span>atmos<span className="brand-dot">.</span></span></a>
          <nav className="main-nav" aria-label="Main navigation">{nav.map((item) => <button key={item.id} className={page === item.id ? "nav-link selected" : "nav-link"} onClick={() => setPage(item.id)} aria-label={item.label} title={item.label}>{item.icon}<span>{item.label}</span></button>)}</nav>
          <div className="topbar-right">
            <button className="theme-toggle" onClick={toggleTheme} aria-label={`Switch to ${dark ? "light" : "dark"} mode`}>{dark ? <Sun size={16} /> : <Moon size={16} />}<span>{dark ? "Light" : "Dark"}</span></button>
            {user ? <div className="user-menu"><button className="user-trigger" onClick={() => setPage(page === "profile" ? "weather" : "profile")} aria-label="Open profile"><span className="avatar">{user.username.slice(0, 1).toUpperCase()}</span><span>{user.username}</span><ChevronDown size={14} /></button><button className="icon-button signout" title="Sign out" onClick={signOut}><LogOut size={17} /></button></div> : <button className="primary-button compact" onClick={() => setAuthMode("login")}><LogIn size={15} /> Sign in</button>}
          </div>
        </header>

        <section className="toolbar-row">
          <div><p className="eyebrow">YOUR LOCAL WEATHER, REIMAGINED</p><h1>{page === "weather" ? "A clearer view of the day." : page === "locations" ? "Places you keep close." : page === "alerts" ? "Weather worth watching." : page === "reports" ? "Patterns over time." : page === "profile" ? "Your account." : "System overview."}</h1></div>
          {page === "weather" && <div className="search-wrap"><form className="search-form" onSubmit={(event) => { event.preventDefault(); if (results[0]) chooseLocation(results[0]); }}><Search size={17} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search a city..." aria-label="Search city" /><button type="button" className="location-button" onClick={useBrowserLocation} title="Use my location"><LocateFixed size={17} /></button><button className="search-submit" aria-label="Search"><span>Go</span></button></form>{query.trim().length >= 2 && results.length > 0 && <div className="search-results">{results.map((result) => <button key={`${result.latitude}-${result.longitude}`} onClick={() => chooseLocation(result)}><MapPin size={15} /><span><strong>{result.name}</strong><small>{[result.state, result.country].filter(Boolean).join(", ")}</small></span><span className="result-save"><Plus size={14} /> Select</span></button>)}</div>}</div>}
        </section>

        {(notice || error) && <div className={error ? "notice error-notice" : "notice"} role="status"><span>{error || notice}</span><button onClick={() => { setError(""); setNotice(""); }} aria-label="Dismiss"><X size={15} /></button></div>}

        {page === "weather" && <>
          <div className="weather-controls"><span className="selected-place"><MapPin size={15} />{forecast ? `${forecast.location.name}, ${forecast.location.country}` : selectedLocation?.name || "London"}<span className="local-time">{forecast?.location.localTime || "Local time"}</span></span>
            <button className="icon-button" title="Refresh forecast" aria-label="Refresh forecast" onClick={() => setRefreshKey((key) => key + 1)}><RefreshCw size={16} /></button>
            <div className="segmented"><button className={units === "celsius" ? "active" : ""} onClick={() => setUnits("celsius")}>°C</button><button className={units === "fahrenheit" ? "active" : ""} onClick={() => setUnits("fahrenheit")}>°F</button></div>
            <div className="segmented hours-control"><button className={hours === 24 ? "active" : ""} onClick={() => setHours(24)}>24h</button><button className={hours === 48 ? "active" : ""} onClick={() => setHours(48)}>48h</button></div>
            <span className="data-source">{forecast ? `${forecast.source} · Updated ${new Date(forecast.updatedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "Provider forecast"}</span>{user && forecast && !locations.some((item) => item.latitude === forecast.location.latitude && item.longitude === forecast.location.longitude) && <button className="icon-button save-place" title="Save this place" onClick={saveCurrentLocation}><Bookmark size={16} /></button>}</div>

          {forecast ? <>
            <section className="weather-grid">
              <article className="current-panel"><div className="current-heading"><div><p className="eyebrow">RIGHT NOW</p><h2><MapPin size={17} />{forecast.location.name}, {forecast.location.country}</h2></div><span className="local-time">{forecast.location.localTime}</span></div><div className="temperature-row"><div className="temperature">{Math.round(forecast.current.temp)}<span>°</span></div><div className="condition">{weatherIcon(forecast.current.icon, 56)}<span>{forecast.current.description}</span></div></div><p className="feels-line">Feels like <strong>{Math.round(forecast.current.feelsLike)}{degrees}</strong><span className="weather-divider">/</span>{forecast.current.windDirection} wind</p><div className="sun-track"><div className="sun-times"><span><Sunrise size={15} />{forecast.current.sunrise}</span><span>{forecast.current.sunset}<Sunset size={15} /></span></div><div className="sun-line"><span /></div></div></article>
              <article className="details-panel"><div className="section-heading"><div><p className="eyebrow">AT A GLANCE</p><h2>Today&apos;s details</h2></div><span className="detail-date">{forecast.current.precipitationMm} mm rain</span></div><div className="metrics-grid"><Metric icon={<Droplets size={18} />} label="Humidity" value={`${forecast.current.humidity}%`} hint="Relative moisture" tone="aqua" /><Metric icon={<Wind size={18} />} label="Wind" value={`${Math.round(forecast.current.windSpeed)} ${forecast.current.windUnit}`} hint={`${forecast.current.windDirection} direction`} tone="coral" /><Metric icon={<Gauge size={18} />} label="Pressure" value={`${forecast.current.pressure} hPa`} hint="Sea-level reading" tone="blue" /><Metric icon={<Cloud size={18} />} label="Visibility" value={`${(forecast.current.visibility / 1000).toFixed(1)} km`} hint="Clear distance" tone="gold" /></div></article>
            </section>
            <section className="forecast-section"><div className="section-heading forecast-heading"><div><p className="eyebrow">PLAN AHEAD</p><h2>Next {hours} hours</h2></div></div><div className={`hourly-strip ${hours === 48 ? "long-hourly" : ""}`}>{forecast.hourly.map((hour, index) => <div className={`hour-item ${index === 0 ? "hour-now" : ""}`} key={hour.time}><span className="hour-time">{index === 0 ? "Now" : localHour(hour.time)}</span>{weatherIcon(hour.icon, 23)}<strong>{Math.round(hour.temp)}°</strong><span className="precip">{hour.precipitation > 0 ? `${hour.precipitation}% rain` : ""}</span></div>)}</div></section>
            <section className="forecast-section"><div className="section-heading forecast-heading"><div><p className="eyebrow">THE WEEK, IN BRIEF</p><h2>Five-day outlook</h2></div></div><div className="daily-list">{forecast.daily.map((day, index) => <div className="day-row" key={day.date}><span className="day-name">{index === 0 ? "Today" : new Date(`${day.date}T12:00:00`).toLocaleDateString([], { weekday: "long" })}</span><span className="day-condition">{weatherIcon(day.icon, 20)}{day.description}</span><div className="day-range"><span>{Math.round(day.low)}°</span><i><b style={{ left: `${Math.min(75, Math.max(8, (day.low + 5) * 2))}%`, right: `${Math.min(70, Math.max(8, (35 - day.high) * 2))}%` }} /></i><strong>{Math.round(day.high)}°</strong></div></div>)}</div></section>
            <section className="charts-grid"><ChartPanel title="Temperature trend" eyebrow="HOURLY TEMPERATURE"><ResponsiveContainer width="100%" height={220}><AreaChart data={forecast.hourly}><defs><linearGradient id="temperatureFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#168779" stopOpacity={0.28} /><stop offset="100%" stopColor="#168779" stopOpacity={0.02} /></linearGradient></defs><CartesianGrid strokeDasharray="3 5" stroke="var(--line)" vertical={false} /><XAxis dataKey="time" tickFormatter={localHour} tick={{ fill: "var(--muted)", fontSize: 10 }} axisLine={false} tickLine={false} /><YAxis unit="°" tick={{ fill: "var(--muted)", fontSize: 10 }} axisLine={false} tickLine={false} width={36} /><Tooltip contentStyle={{ background: "var(--surface)", border: "1px solid var(--line)", borderRadius: 8, color: "var(--ink)" }} labelFormatter={(value) => localHour(String(value))} formatter={(value) => [`${value}°`, "Temperature"]} /><Area type="monotone" dataKey="temp" stroke="#168779" strokeWidth={2.5} fill="url(#temperatureFill)" /></AreaChart></ResponsiveContainer></ChartPanel><ChartPanel title="Rain outlook" eyebrow="EXPECTED PRECIPITATION"><ResponsiveContainer width="100%" height={220}><BarChart data={forecast.hourly}><CartesianGrid strokeDasharray="3 5" stroke="var(--line)" vertical={false} /><XAxis dataKey="time" tickFormatter={localHour} tick={{ fill: "var(--muted)", fontSize: 10 }} axisLine={false} tickLine={false} /><YAxis unit="mm" tick={{ fill: "var(--muted)", fontSize: 10 }} axisLine={false} tickLine={false} width={36} /><Tooltip contentStyle={{ background: "var(--surface)", border: "1px solid var(--line)", borderRadius: 8, color: "var(--ink)" }} labelFormatter={(value) => localHour(String(value))} formatter={(value) => [`${value} mm`, "Expected rainfall"]} /><Bar dataKey="rainfallMm" fill="#df8a6c" radius={[4, 4, 0, 0]} maxBarSize={24} /></BarChart></ResponsiveContainer></ChartPanel></section>
          </> : <section className="empty-panel"><CloudSun size={34} /><h2>Weather data is not available</h2><p>{error || "Choose a location or check the provider configuration."}</p><button className="secondary-button" onClick={() => { setError(""); setSelectedLocation(null); setLocationId(null); setRefreshKey((key) => key + 1); }}>Retry London</button></section>}
        </>}

        {page === "locations" && <section className="content-section"><PageTitle eyebrow="LOCATION MANAGEMENT" title="Saved places" action={<span className="subtle">{locations.length} of 20 locations</span>} />{!user ? <SignInPrompt onSignIn={() => setAuthMode("login")} /> : locations.length ? <div className="location-list">{locations.map((location) => <div className="location-row" key={location.id}><button className="location-main" onClick={() => chooseLocation(location)}><MapPin size={19} /><span><strong>{location.name}</strong><small>{location.country || `${location.latitude.toFixed(2)}, ${location.longitude.toFixed(2)}`}</small></span>{location.isDefault && <span className="default-tag">DEFAULT</span>}</button><div className="row-actions"><button className="secondary-button small" onClick={() => makeDefault(location)}>Set default</button><button className="icon-button" title="Rename location" onClick={() => setEditLocation({ id: location.id, name: location.name })}><Settings size={16} /></button><button className="icon-button danger" title="Remove location" onClick={() => removeLocation(location)}><Trash2 size={16} /></button></div></div>)}</div> : <div className="empty-panel"><Bookmark size={30} /><h2>No saved places yet</h2><p>Search a city and save it from the weather page.</p><button className="secondary-button" onClick={() => setPage("weather")}>Find a place</button></div>}</section>}

        {page === "alerts" && <section className="content-section"><PageTitle eyebrow="NOTIFICATIONS & THRESHOLDS" title="Weather alerts" />{!user ? <SignInPrompt onSignIn={() => setAuthMode("login")} /> : <><form className="form-row rule-form" onSubmit={addRule}><Field label="Saved location"><select required value={ruleForm.locationId} onChange={(event) => setRuleForm({ ...ruleForm, locationId: event.target.value })}><option value="">Choose a location</option>{locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select></Field><Field label="Alert type"><select value={ruleForm.kind} onChange={(event) => { const kind = event.target.value as keyof AlertDefaults; setRuleForm({ ...ruleForm, kind, threshold: String(alertDefaults[kind]) }); }}><option value="temperature">Temperature (°C)</option><option value="wind">Wind speed (km/h)</option><option value="rainfall">Rainfall (mm)</option></select></Field><Field label="Alert above"><input type="number" min="0" step="1" required value={ruleForm.threshold} onChange={(event) => setRuleForm({ ...ruleForm, threshold: event.target.value })} /></Field><button className="primary-button" type="submit"><Plus size={16} /> Add alert</button></form><div className="two-columns"><section className="list-section"><h2>Active rules <span>{rules.length}</span></h2>{rules.length ? rules.map((rule) => <div className="rule-row" key={rule.id}><span className="rule-symbol"><Bell size={16} /></span><span className="rule-copy"><strong>{rule.locationName}</strong><small>{rule.kind} above {rule.threshold}{rule.kind === "temperature" ? "°C" : rule.kind === "wind" ? " km/h" : " mm"}</small></span><button className={rule.enabled ? "status-toggle enabled" : "status-toggle"} onClick={() => toggleRule(rule)}>{rule.enabled ? "On" : "Off"}</button><button className="icon-button danger" title="Remove rule" onClick={() => removeRule(rule.id)}><Trash2 size={16} /></button></div>) : <p className="empty-inline">No thresholds configured yet.</p>}</section><section className="list-section"><h2>Recent alerts <span>{alerts.length}</span></h2>{alerts.length ? alerts.map((alert) => <div className="alert-row" key={alert.id}><span className="alert-mark"><Bell size={16} /></span><span><strong>{alert.locationName}</strong><small>{alert.message}</small><small>{new Date(alert.generatedAt).toLocaleString()}</small></span></div>) : <p className="empty-inline">No weather alerts have been triggered.</p>}<p className="helper-note">Threshold alerts are checked whenever forecast data refreshes for a saved place. External severe-warning feeds and email delivery are not configured.</p></section></div></>}</section>}

        {page === "reports" && <section className="content-section"><PageTitle eyebrow="STORED WEATHER HISTORY" title="Weather reports" />{!user ? <SignInPrompt onSignIn={() => setAuthMode("login")} /> : <><form className="form-row report-form" onSubmit={generateReport}><Field label="Location"><select required value={ruleForm.locationId || String(locations[0]?.id || "")} onChange={(event) => setRuleForm({ ...ruleForm, locationId: event.target.value })}><option value="">Choose a saved location</option>{locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select></Field><Field label="From"><input required type="date" value={reportDates.start} onChange={(event) => setReportDates({ ...reportDates, start: event.target.value })} /></Field><Field label="Through"><input required type="date" value={reportDates.end} onChange={(event) => setReportDates({ ...reportDates, end: event.target.value })} /></Field><button className="primary-button"><FileText size={16} /> Generate report</button></form>{report ? <ReportResult report={report} /> : <div className="empty-panel report-empty"><FileText size={30} /><h2>Build a report from stored snapshots</h2><p>Weather records start accumulating when locations are forecast or refreshed. Reports summarize available history only.</p></div>}</>}</section>}

        {page === "profile" && <section className="content-section"><PageTitle eyebrow="ACCOUNT SETTINGS" title="Your profile" />{!user ? <SignInPrompt onSignIn={() => setAuthMode("login")} /> : <div className="settings-layout"><div className="profile-intro"><span className="avatar large">{user.username.slice(0, 1).toUpperCase()}</span><h2>{user.username}</h2><span className="role-tag">{user.role}</span><p>Member since {new Date(user.createdAt).toLocaleDateString()}</p></div><form className="settings-form" onSubmit={updateProfile}><Field label="Display name"><input required minLength={2} maxLength={40} value={profileForm.username} onChange={(event) => setProfileForm({ ...profileForm, username: event.target.value })} /></Field><Field label="Email address"><input required type="email" value={profileForm.email} onChange={(event) => setProfileForm({ ...profileForm, email: event.target.value })} /></Field><div className="form-separator" /><Field label="Current password (required to change password)"><input type="password" autoComplete="current-password" value={profileForm.currentPassword} onChange={(event) => setProfileForm({ ...profileForm, currentPassword: event.target.value })} /></Field><Field label="New password"><input type="password" minLength={10} autoComplete="new-password" value={profileForm.newPassword} onChange={(event) => setProfileForm({ ...profileForm, newPassword: event.target.value })} /></Field><button className="primary-button">Save profile</button></form></div>}</section>}

        {page === "admin" && <section className="content-section"><PageTitle eyebrow="RESTRICTED SYSTEM TOOLS" title="Administration" />{user?.role !== "admin" ? <SignInPrompt onSignIn={() => setAuthMode("login")} message="Administrator privileges are required." /> : <><div className="admin-tabs"><span><Users size={15} /> Accounts · {adminUsers.length}</span><span><Activity size={15} /> Stored snapshots · {snapshots.length}</span><span><Settings size={15} /> Provider & retention</span></div><div className="admin-grid"><section className="list-section admin-users"><h2>User accounts</h2><div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>Account</th><th>Role</th><th>Status</th><th>Created</th></tr></thead><tbody>{adminUsers.map((account) => <tr key={account.id}><td><input aria-label="Edit user name" className="admin-inline-input" defaultValue={account.username} onBlur={(event) => { if (event.target.value.trim() && event.target.value !== account.username) updateAdminUser(account, { username: event.target.value.trim() }); }} /><input aria-label="Edit user email" className="admin-inline-input secondary-inline" defaultValue={account.email} onBlur={(event) => { if (event.target.value.trim() && event.target.value !== account.email) updateAdminUser(account, { email: event.target.value.trim() }); }} /></td><td><select value={account.role} onChange={(event) => updateAdminUser(account, { role: event.target.value as Role })}><option value="user">User</option><option value="admin">Admin</option></select></td><td><button className={account.active ? "status-toggle enabled" : "status-toggle"} onClick={() => updateAdminUser(account, { active: !account.active })}>{account.active ? "Enabled" : "Disabled"}</button></td><td>{new Date(account.createdAt).toLocaleDateString()}</td></tr>)}</tbody></table></div></section><form className="settings-form admin-settings" onSubmit={saveSettings}><h2>System settings</h2><div className="settings-two"><Field label="Refresh interval (minutes)"><input type="number" min="5" max="1440" value={Number(settings.refreshIntervalMinutes ?? 30)} onChange={(event) => setSettings({ ...settings, refreshIntervalMinutes: Number(event.target.value) })} /></Field><Field label="Record retention (days)"><input type="number" min="1" max="3650" value={Number(settings.retentionDays ?? 90)} onChange={(event) => setSettings({ ...settings, retentionDays: Number(event.target.value) })} /></Field><Field label="Default temperature alert (°C)"><input type="number" min="-80" max="60" value={Number(settings.defaultTemperatureThresholdC ?? 35)} onChange={(event) => setSettings({ ...settings, defaultTemperatureThresholdC: Number(event.target.value) })} /></Field><Field label="Default wind alert (km/h)"><input type="number" min="0" max="500" value={Number(settings.defaultWindThresholdKmh ?? 60)} onChange={(event) => setSettings({ ...settings, defaultWindThresholdKmh: Number(event.target.value) })} /></Field><Field label="Default rainfall alert (mm)"><input type="number" min="0" max="2000" value={Number(settings.defaultRainfallThresholdMm ?? 20)} onChange={(event) => setSettings({ ...settings, defaultRainfallThresholdMm: Number(event.target.value) })} /></Field></div><Field label={`Weather provider key (${settings.providerKeyConfigured ? "configured" : "missing"})`}><input type="password" autoComplete="new-password" placeholder="Enter a new key to replace the current one" value={providerKey} onChange={(event) => setProviderKey(event.target.value)} /></Field><p className="helper-note">The provider key is stored in the backend environment file and is never returned to the browser.</p><button className="primary-button"><Check size={16} /> Save settings</button></form></div><section className="list-section snapshot-section"><div className="section-heading"><h2>Recent stored weather records</h2><button className="secondary-button small" onClick={cleanupSnapshots}>Remove outdated records</button></div><div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>Location</th><th>Temperature</th><th>Humidity</th><th>Wind</th><th>Captured</th></tr></thead><tbody>{snapshots.map((row, index) => <tr key={index}><td>{String(row.location_name)}</td><td>{Number(row.temperature_c).toFixed(1)}°C</td><td>{String(row.humidity)}%</td><td>{Number(row.wind_kmh).toFixed(0)} km/h</td><td>{new Date(String(row.captured_at)).toLocaleString()}</td></tr>)}</tbody></table>{snapshots.length === 0 && <p className="empty-inline">No snapshots have been recorded yet.</p>}</div></section></>}</section>}

      <footer className="footer"><span>atmos<span className="brand-dot">.</span> <span className="footer-copy">A little closer to the elements.</span></span><span>Forecasts for wherever you are.</span></footer>
      </div>

      {authMode && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setAuthMode(null); }}><section className="auth-modal" role="dialog" aria-modal="true" aria-labelledby="auth-title"><button className="modal-close icon-button" onClick={() => setAuthMode(null)} aria-label="Close"><X size={18} /></button><span className="brand-mark auth-mark"><Sun size={19} /></span><p className="eyebrow">ATMOS ACCOUNT</p><h2 id="auth-title">{authMode === "register" ? "Make room for your weather." : "Good to see you again."}</h2><p className="modal-copy">{authMode === "register" ? "Save the places that matter and set your own weather alerts." : "Your saved places and alerts are right where you left them."}</p><form className="settings-form" onSubmit={handleAuth}>{authMode === "register" && <Field label="Your name"><input required minLength={2} autoComplete="name" value={authForm.username} onChange={(event) => setAuthForm({ ...authForm, username: event.target.value })} /></Field>}<Field label="Email address"><input required type="email" autoComplete="email" value={authForm.email} onChange={(event) => setAuthForm({ ...authForm, email: event.target.value })} /></Field><Field label="Password"><input required type="password" minLength={authMode === "register" ? 10 : 1} autoComplete={authMode === "register" ? "new-password" : "current-password"} value={authForm.password} onChange={(event) => setAuthForm({ ...authForm, password: event.target.value })} /></Field>{authMode === "register" && <small className="password-help">At least 10 characters, including a number and a symbol.</small>}<button className="primary-button full-button" disabled={busy}>{busy ? "Please wait..." : authMode === "register" ? "Create account" : "Sign in"}</button></form><p className="auth-switch">{authMode === "register" ? "Already have an account?" : "New to atmos?"} <button onClick={() => setAuthMode(authMode === "register" ? "login" : "register")}>{authMode === "register" ? "Sign in" : "Create an account"}</button></p></section></div>}

      {editLocation && <div className="modal-backdrop" role="presentation"><section className="auth-modal compact-modal" role="dialog" aria-modal="true"><button className="modal-close icon-button" onClick={() => setEditLocation(null)} aria-label="Close"><X size={18} /></button><p className="eyebrow">LOCATION NAME</p><h2>Give it a familiar name.</h2><form className="settings-form" onSubmit={saveRename}><Field label="Name"><input autoFocus minLength={2} maxLength={80} required value={editLocation.name} onChange={(event) => setEditLocation({ ...editLocation, name: event.target.value })} /></Field><button className="primary-button">Save name</button></form></section></div>}
    </main>
  );
}

function Metric({ icon, label, value, hint, tone }: { icon: ReactNode; label: string; value: string; hint: string; tone: string }) {
  return <div className="metric"><span className={`metric-icon ${tone}`}>{icon}</span><span className="metric-label">{label}</span><strong>{value}</strong><span className="metric-foot">{hint}</span></div>;
}

function ChartPanel({ eyebrow, title, children }: { eyebrow: string; title: string; children: ReactNode }) {
  return <article className="chart-panel"><div className="section-heading"><div><p className="eyebrow">{eyebrow}</p><h2>{title}</h2></div></div>{children}</article>;
}

function SignInPrompt({ onSignIn, message = "Sign in to use your saved weather tools." }: { onSignIn: () => void; message?: string }) {
  return <div className="empty-panel"><UserRound size={30} /><h2>{message}</h2><p>Create an account to save locations, alerts, and reports.</p><button className="primary-button" onClick={onSignIn}><LogIn size={16} /> Sign in</button></div>;
}

function ReportResult({ report }: { report: Record<string, unknown> }) {
  const summary = report.summary as Record<string, number>;
  const rows = report.records as Array<{ capturedAt: string; temperatureC: number; humidity: number; windKmh: number; rainfallMm: number; condition: string }>;
  return <div className="report-results"><div className="report-summary"><Metric icon={<Activity size={18} />} label="Average temperature" value={`${summary.averageTemperatureC}°C`} hint={`${report.sampleCount} stored readings`} tone="aqua" /><Metric icon={<ArrowUp size={18} />} label="High / low" value={`${summary.highestTemperatureC}° / ${summary.lowestTemperatureC}°`} hint="Temperature range" tone="coral" /><Metric icon={<Droplets size={18} />} label="Total rainfall" value={`${summary.totalRainfallMm} mm`} hint="Across selected dates" tone="blue" /><Metric icon={<Wind size={18} />} label="Average wind" value={`${summary.averageWindKmh} km/h`} hint={`${summary.averageHumidity}% average humidity`} tone="gold" /></div><ChartPanel eyebrow="STORED OBSERVATIONS" title="Conditions over time"><ResponsiveContainer width="100%" height={245}><AreaChart data={rows}><CartesianGrid strokeDasharray="3 5" stroke="var(--line)" vertical={false} /><XAxis dataKey="capturedAt" tickFormatter={(value) => new Date(value).toLocaleDateString()} tick={{ fill: "var(--muted)", fontSize: 10 }} axisLine={false} tickLine={false} /><YAxis tick={{ fill: "var(--muted)", fontSize: 10 }} axisLine={false} tickLine={false} /><Tooltip labelFormatter={(value) => new Date(String(value)).toLocaleString()} contentStyle={{ background: "var(--surface)", border: "1px solid var(--line)", borderRadius: 8, color: "var(--ink)" }} /><Area type="monotone" dataKey="temperatureC" name="Temperature °C" stroke="#168779" fill="#168779" fillOpacity={0.12} /><Area type="monotone" dataKey="rainfallMm" name="Rainfall mm" stroke="#df8a6c" fill="#df8a6c" fillOpacity={0.1} /></AreaChart></ResponsiveContainer></ChartPanel></div>;
}
