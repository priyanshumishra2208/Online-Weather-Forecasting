# atmos. Weather Forecast

A weather service with separate Next.js and Node.js/Express applications. It provides public provider forecasts plus registered-user profiles, saved places, personal threshold alerts, stored-weather reports, and administrator tools. SQLite stores accounts, sessions, saved locations, alert rules/events, settings, and weather snapshots.

## Requirements

- Node.js 20 or newer
- An OpenWeatherMap API key with access to Current Weather, 5 Day / 3 Hour Forecast, and Geocoding endpoints

## Configure the API key

Set `OPENWEATHER_API_KEY` in `backend/.env`. The file is already created and ignored by Git; keep the existing key there. The admin settings page can replace the key, but never returns it to the browser. Do not put the provider key in the frontend or commit it.

For administrator access, add `ADMIN_EMAIL` and `ADMIN_PASSWORD` to `backend/.env` before starting the API. Use a unique email and a strong password of at least 12 characters. The first configured admin is created at startup; public registration always creates a regular user and cannot self-assign an admin role. Sessions use random opaque tokens stored as hashes in SQLite and are sent in HTTP-only cookies.

## Run locally

Open two terminals from the project root.

```powershell
cd backend
npm install
npm run dev
```

```powershell
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000`. The API listens at `http://localhost:4000`; its health endpoint is `/api/health`.

The public dashboard supports selectable city-search matches, browser location, provider/update labels, Celsius/Fahrenheit, 24/48-hour forecasts, temperature and rain charts, and light/dark mode. After signing in, users can save, rename, remove, and default locations; configure threshold alerts; edit profiles; and generate reports from stored snapshots. Admins can manage accounts, review snapshots, set refresh/retention defaults and alert thresholds, and update the weather provider key.

Weather snapshots are collected when forecasts are requested and when the backend's scheduled refresh runs for saved locations. Reports only include history collected since setup; historical data is not backfilled. The app creates in-system threshold alerts when forecast data is refreshed. External severe-weather warning feeds and email delivery are provider integrations that are not configured in this build. Scheduled jobs run in the API process, so a production deployment should keep that service continuously running.

SQLite data is written to `backend/data/atmos.sqlite` and is ignored by Git. Back it up as part of deployment operations.

## Production checks

Run `npm run build` in both `frontend` and `backend`. Start the compiled backend with `npm start` in `backend`, and the frontend with `npm start` in `frontend`.