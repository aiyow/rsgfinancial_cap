import { randomUUID } from 'node:crypto';
import { cycleClimatology, forecastIsoDay, weatherConfig } from './forecastWeather.js';
import { meterCycleBounds } from './ridgeForecast.js';

// Signed annual proclamations, with public release dates used for historical replay.
// date-holidays supplies Philippine names. The proclamation date list overrides
// library rules where the government moves a date or announces a working day.
const annual = {
  2025: { issued: '2024-10-31', source: 'Philippine Proclamation 727 (s. 2024)',
    spring: ['01-29', '04-17', '04-18', '04-19'], heroes: '08-25', allSaints: '10-31' },
  2026: { issued: '2025-09-04', source: 'Philippine Proclamation 1006 (s. 2025)',
    spring: ['02-17', '04-02', '04-03', '04-04'], heroes: '08-31', allSaints: '11-02' },
  2027: { issued: '2026-09-11', source: 'Philippine Proclamation 1427 (s. 2026)',
    spring: ['02-06', '03-25', '03-26', '03-27'], heroes: '08-30', allSaints: '11-02' },
};
const fixed = {
  '01-01': "New Year's Day", '04-09': 'Araw ng Kagitingan', '05-01': 'Labor Day', '06-12': 'Independence Day',
  '08-21': 'Ninoy Aquino Day', '11-01': "All Saints' Day", '11-30': 'Bonifacio Day',
  '12-08': 'Feast of the Immaculate Conception', '12-24': 'Christmas Eve', '12-25': 'Christmas Day',
  '12-30': 'Rizal Day', '12-31': 'Last Day of the Year',
};
const additional = [
  ['2025-04-01', '2025-03-21', "Eid'l Fitr", 'Philippine Proclamation 839 (s. 2025)'],
  ['2025-05-12', '2025-05-06', 'National and local elections', 'Philippine Proclamation 878 (s. 2025)'],
  ['2025-06-06', '2025-05-23', "Eid'l Adha", 'Philippine Proclamation 911 (s. 2025)'],
  ['2025-07-27', '2024-10-31', 'Special non-working day', 'Philippine Proclamation 729 (s. 2024)'],
  ['2026-03-20', '2026-03-13', "Eid'l Fitr", 'Philippine Proclamation 1189 (s. 2026)'],
  ['2026-05-27', '2026-05-22', "Eid'l Adha", 'Philippine Proclamation 1264 (s. 2026)'],
];

export function philippinesHolidaySeed(library = null) {
  const years = Object.entries(annual).map(([year, details]) => ({ year: Number(year), source: details.source, known: details.issued }));
  const events = [];
  for (const [year, details] of Object.entries(annual)) {
    const byDate = new Map((library?.getHolidays(Number(year)) ?? []).map(row => [row.date.slice(0, 10), row]));
    const dates = { ...fixed, [details.heroes]: 'National Heroes Day',
      [details.allSaints]: details.allSaints === '10-31' ? "All Saints' Day Eve" : "All Souls' Day" };
    ['Chinese New Year', 'Maundy Thursday', 'Good Friday', 'Black Saturday'].forEach((name, index) => {
      dates[details.spring[index]] = name;
    });
    for (const [short, name] of Object.entries(dates)) {
      const date = year + '-' + short;
      const libraryName = byDate.get(date)?.name;
      events.push({ date, name: libraryName?.toLowerCase() === name.toLowerCase() ? libraryName : name,
        known: details.issued, source: details.source });
    }
  }
  for (const [date, known, name, source] of additional) events.push({ date, known, name, source });
  return { years, events };
}

export async function seedPhilippinesCalendar(db, library = null) {
  if (!library) {
    try {
      const { default: Holidays } = await import('date-holidays');
      library = new Holidays('PH');
    } catch (error) {
      if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    }
  }
  const { years, events } = philippinesHolidaySeed(library);
  await db.query(`WITH registered AS (
    INSERT INTO holiday_calendar_year (year,source,known_at)
    SELECT year,source,known::timestamp AT TIME ZONE 'Asia/Manila'
    FROM jsonb_to_recordset($1::jsonb) AS row(year integer,source text,known date)
    ON CONFLICT (year) DO NOTHING
  )
  INSERT INTO holiday_calendar (calendar_key,date,name,type,source,known_at)
  SELECT 'ph:' || date::text,date,name,'holiday',source,known::timestamp AT TIME ZONE 'Asia/Manila'
  FROM jsonb_to_recordset($2::jsonb) AS row(date date,name text,source text,known date)
  ON CONFLICT (calendar_key,known_at) DO NOTHING`, [JSON.stringify(years), JSON.stringify(events)]);
}

export async function loadCalendar(db) {
  const { rows: [schema] } = await db.query("SELECT to_regclass('holiday_calendar') AS table");
  if (!schema?.table) return { supported: false, years: [], events: [] };
  const { rows: years } = await db.query('SELECT year,source,known_at AS "knownAt" FROM holiday_calendar_year ORDER BY year');
  const { rows: events } = await db.query('SELECT id,calendar_key AS key,date,name,type,source,known_at AS "knownAt" FROM holiday_calendar ORDER BY known_at,id');
  return { supported: true, years, events };
}

export function calendarAsOf(events, cutoff) {
  const current = new Map();
  for (const event of events) {
    if (new Date(event.knownAt).getTime() < cutoff) current.set(event.key, event);
  }
  return [...current.values()].sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}

export function countCycleHolidays(calendar, opening, closing) {
  const startDate = forecastIsoDay(opening), endDate = forecastIsoDay(closing);
  const asOf = Date.parse(startDate + 'T00:00:00+08:00');
  const years = new Set(calendar.years.filter(row => new Date(row.knownAt).getTime() < asOf).map(row => row.year));
  const from = Number(startDate.slice(0, 4)), through = new Date(closing - 1).getUTCFullYear();
  for (let year = from; year <= through; year++) if (!years.has(year)) return null;
  return new Set(calendarAsOf(calendar.events, asOf).filter(row => row.date >= startDate && row.date < endDate).map(row => row.date)).size;
}

export async function saveCalendarEvent(db, input, actor) {
  let key = randomUUID();
  if (input.id) {
    const { rows: [existing] } = await db.query("SELECT calendar_key AS key FROM holiday_calendar WHERE id=$1 AND source LIKE 'Staff (%'", [input.id]);
    if (!existing) return null;
    key = existing.key;
  }
  const { rows: [entry] } = await db.query(`INSERT INTO holiday_calendar (calendar_key,date,name,type,source)
    VALUES ($1,$2,$3,$4,$5) RETURNING id,date,name,type,source`, [key, input.date, input.name, input.type, 'Staff (' + actor + ')']);
  return entry;
}

export async function loadCycleInputContext(db, label) {
  if (!label) return null;
  const { rows: [schema] } = await db.query("SELECT to_regclass('weather_daily') AS table");
  if (!schema?.table) return null;
  const config = weatherConfig();
  const { rows } = await db.query(`SELECT date,temp_mean_c AS temp,rain_mm AS rain,is_provisional AS "isProvisional"
    FROM weather_daily WHERE latitude=$1 AND longitude=$2`, [config.latitude, config.longitude]);
  const weather = new Map(rows.map(row => [row.date, row]));
  const calendar = await loadCalendar(db);
  const cache = new Map();
  return targetMonth => {
    if (!cache.has(targetMonth)) {
      const { opening, closing } = meterCycleBounds(targetMonth, label);
      const angle = 2 * Math.PI * new Date(closing).getUTCMonth() / 12;
      cache.set(targetMonth, {
        days_in_cycle: (closing - opening) / 86_400_000,
        month_sin: Math.sin(angle), month_cos: Math.cos(angle),
        holiday_days: countCycleHolidays(calendar, opening, closing),
        ...cycleClimatology(weather, opening, closing),
      });
    }
    return cache.get(targetMonth);
  };
}

