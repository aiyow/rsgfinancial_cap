import { manilaOccupancyDate } from './occupancyHistory.js';

const dayMs = 86_400_000;
const firstDate = '2020-01-01';
const source = 'Open-Meteo historical archive (ERA5)';
const advisoryLock = 2026111901;
export const forecastIsoDay = ms => new Date(ms).toISOString().slice(0, 10);
const shiftDay = (date, days) => forecastIsoDay(Date.parse(date) + days * dayMs);
export const weatherAttribution = 'Weather data by Open-Meteo, CC BY 4.0. ReSiDens aggregates daily ERA5 values.';

export function weatherConfig(env = process.env) {
  const latitude = Number(env.FORECAST_WEATHER_LATITUDE || '14.60');
  const longitude = Number(env.FORECAST_WEATHER_LONGITUDE || '121.01');
  const validLocation = Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
    Number.isFinite(longitude) && Math.abs(longitude) <= 180;
  const mode = env.FORECAST_WEATHER_ACCESS;
  const apiKey = mode === 'customer' ? env.FORECAST_WEATHER_API_KEY : undefined;
  const enabled = validLocation && (mode === 'non-commercial' || Boolean(apiKey));
  return { latitude, longitude, enabled, apiKey };
}

export async function loadWeatherStatus(db, config = weatherConfig()) {
  const { rows: [schema] } = await db.query("SELECT to_regclass('weather_daily') AS table");
  if (!schema?.table) return { available: false, rowCount: 0 };
  const { rows: [state] } = await db.query(`SELECT attempted_at AS "attemptedAt", succeeded_at AS "succeededAt", error
    FROM weather_sync_state WHERE id = TRUE`);
  const { rows: [coverage] } = await db.query(`SELECT COUNT(*)::int AS "rowCount", MIN(date) AS first, MAX(date) AS last,
    COUNT(*) FILTER (WHERE is_provisional)::int AS provisional FROM weather_daily WHERE latitude=$1 AND longitude=$2`,
    [config.latitude, config.longitude]);
  return { available: true, enabled: config.enabled, ...coverage, ...state, source, attribution: weatherAttribution };
}

export async function loadMonthlyWeatherHistory(db, config = weatherConfig()) {
  const { rows } = await db.query(`
    WITH months AS (
      SELECT DATE_TRUNC('month', date::timestamp)::date AS month,
        AVG(temp_mean_c) AS "averageTemperatureC",
        SUM(rain_mm) AS "totalRainfallMm",
        COUNT(*)::int AS "storedDays",
        COUNT(*) FILTER (WHERE is_provisional)::int AS "provisionalDays"
      FROM weather_daily
      WHERE latitude = $1 AND longitude = $2
      GROUP BY 1
    )
    SELECT months.*, (month + INTERVAL '1 month')::date - month AS "daysInMonth"
    FROM months
    ORDER BY month DESC`, [config.latitude, config.longitude]);
  return rows;
}

export async function fetchWeatherRange(start, end, today, config, fetchImpl = fetch) {
  const base = config.apiKey ? 'https://customer-archive-api.open-meteo.com' : 'https://archive-api.open-meteo.com';
  const url = new URL('/v1/archive', base);
  const params = { latitude: config.latitude, longitude: config.longitude, start_date: start, end_date: end,
    daily: 'temperature_2m_mean,precipitation_sum', timezone: 'Asia/Manila', models: 'era5' };
  if (config.apiKey) params.apikey = config.apiKey;
  url.search = new URLSearchParams(params);
  let reply;
  try {
    reply = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error('The Open-Meteo archive could not be reached.');
  }
  if (!reply.ok) throw new Error('Open-Meteo archive returned HTTP ' + reply.status + '.');
  const { daily } = await reply.json();
  if (!Array.isArray(daily?.time) || daily.time.length !== daily.temperature_2m_mean?.length ||
      daily.time.length !== daily.precipitation_sum?.length) throw new Error('Unexpected Open-Meteo archive response.');
  const cutoff = shiftDay(today, -7);
  return daily.time.flatMap((date, index) => {
    const temp = daily.temperature_2m_mean[index], rain = daily.precipitation_sum[index];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < start || date > end ||
        !Number.isFinite(temp) || !Number.isFinite(rain) || rain < 0) return [];
    return [{ date, temp, rain, provisional: date >= cutoff }];
  });
}

export async function syncForecastWeather(pool, { config = weatherConfig(), fetchImpl = fetch, today = manilaOccupancyDate() } = {}) {
  if (!config.enabled) return { skipped: true };
  const client = await pool.connect();
  let locked = false;
  try {
    const { rows: [result] } = await client.query('SELECT pg_try_advisory_lock($1) AS locked', [advisoryLock]);
    locked = result.locked;
    if (!locked) return { running: true };
    const end = shiftDay(today, -1);
    const { rows: [range] } = await client.query(`SELECT min(day::date) AS start FROM generate_series(
      $1::date::timestamp,$2::date::timestamp,'1 day') AS day LEFT JOIN weather_daily row
      ON row.date=day::date AND row.latitude=$3 AND row.longitude=$4
      WHERE row.date IS NULL OR row.is_provisional`, [firstDate, end, config.latitude, config.longitude]);
    let start = range.start;
    let rowCount = 0;
    while (start && start <= end) {
      const chunkEnd = [start.slice(0, 4) + '-12-31', end].sort()[0];
      const rows = await fetchWeatherRange(start, chunkEnd, today, config, fetchImpl);
      if (rows.length) {
        await client.query(`INSERT INTO weather_daily (date,temp_mean_c,rain_mm,source,latitude,longitude,is_provisional)
          SELECT date,temp,rain,$2,$3,$4,provisional FROM jsonb_to_recordset($1::jsonb)
          AS row(date date,temp float8,rain float8,provisional boolean)
          ON CONFLICT (date) DO UPDATE SET temp_mean_c=EXCLUDED.temp_mean_c,rain_mm=EXCLUDED.rain_mm,
          source=EXCLUDED.source,latitude=EXCLUDED.latitude,longitude=EXCLUDED.longitude,
          is_provisional=EXCLUDED.is_provisional,fetched_at=NOW()`, [JSON.stringify(rows), source, config.latitude, config.longitude]);
        rowCount += rows.length;
      }
      start = shiftDay(chunkEnd, 1);
    }
    if (range.start && !rowCount) throw new Error('The weather archive returned no new daily observations.');
    await client.query(`INSERT INTO weather_sync_state (id,attempted_at,succeeded_at) VALUES (TRUE,NOW(),NOW())
      ON CONFLICT (id) DO UPDATE SET attempted_at=NOW(),succeeded_at=NOW(),error=NULL`);
    return { rowCount };
  } catch (error) {
    const message = /^The Open-Meteo|^Open-Meteo|^Unexpected Open-Meteo|^The weather archive/.test(error.message)
      ? error.message : 'Weather sync failed. Check the forecast data migration and server logs.';
    console.warn(message);
    await client.query(`INSERT INTO weather_sync_state (id,error) VALUES (TRUE,$1)
      ON CONFLICT (id) DO UPDATE SET attempted_at=NOW(),error=EXCLUDED.error`, [message]).catch(() => {});
    return { error: message };
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock($1)', [advisoryLock]).catch(() => {});
    client.release();
  }
}

export function aggregateCycleWeather(weather, opening, closing, knownAt = Infinity) {
  let temp = 0, rain = 0, count = 0;
  for (let day = opening; day < closing; day += dayMs) {
    const row = weather.get(forecastIsoDay(day));
    if (!row || row.isProvisional || day + 7 * dayMs > knownAt ||
        !Number.isFinite(row.temp) || !Number.isFinite(row.rain)) return null;
    temp += row.temp;
    rain += row.rain;
    count++;
  }
  return count ? { avg_temp_c: temp / count, total_rain_mm: rain } : null;
}

function previousYear(ms, years) {
  const date = new Date(ms);
  const year = date.getUTCFullYear() - years, month = date.getUTCMonth();
  return Date.UTC(year, month, Math.min(date.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate()));
}

export function cycleClimatology(weather, opening, closing) {
  const years = [];
  for (let year = 1; year <= 5; year++) {
    const aggregate = aggregateCycleWeather(weather, previousYear(opening, year), previousYear(closing, year), opening);
    if (aggregate) years.push(aggregate);
  }
  if (!years.length) return {};
  return {
    avg_temp_c: years.reduce((sum, row) => sum + row.avg_temp_c, 0) / years.length,
    total_rain_mm: years.reduce((sum, row) => sum + row.total_rain_mm, 0) / years.length,
  };
}

