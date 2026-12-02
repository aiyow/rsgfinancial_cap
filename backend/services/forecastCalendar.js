import { randomUUID } from 'node:crypto';
import { cycleClimatology, forecastIsoDay, weatherConfig } from './forecastWeather.js';
import { meterCycleBounds } from './ridgeForecast.js';

const dayMs = 86_400_000;
const pupCalendar = {
  source: 'PUP Sta. Mesa · AY 2026–2027',
  sourceUrl: 'https://www.pup.edu.ph/about/calendar',
  knownAt: '2026-03-26T00:00:00+08:00',
  start: '2026-08-17',
  end: '2027-08-15',
};
export const publishedAcademicBreaks = [
  { key: 'pup-2026-christmas-vacation', date: '2026-12-23', endDate: '2027-01-05', name: 'Christmas vacation' },
  { key: 'pup-2027-long-vacation', date: '2027-06-01', endDate: '2027-08-15', name: 'Long vacation' },
].map(event => ({ ...event, id: event.key, type: 'school_break',
  source: pupCalendar.source, sourceUrl: pupCalendar.sourceUrl, knownAt: pupCalendar.knownAt }));
const publishedByKey = new Map(publishedAcademicBreaks.map(event => [event.key, event]));

export function isPublishedAcademicBreak(id) {
  return publishedByKey.has(id);
}

export function describeCalendarEntry(entry) {
  const {
    date, endDate, name, source, sourceUrl,
  } = publishedByKey.get(entry.key) ?? {};
  return { ...entry, editable: Boolean(source) || entry.source.startsWith('Staff ('),
    ...(source ? { published: { date, endDate, name, source, sourceUrl }, revised: entry.id !== entry.key } : {}),
  };
}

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

async function calendarSchema(db) {
  const { rows: [schema] } = await db.query(`SELECT to_regclass('holiday_calendar') AS table,
    EXISTS (SELECT FROM pg_attribute WHERE attrelid=to_regclass('holiday_calendar')
      AND attname='end_date' AND NOT attisdropped) AS "rangeSupported",
    EXISTS (SELECT FROM pg_attribute WHERE attrelid=to_regclass('holiday_calendar')
      AND attname='is_deleted' AND NOT attisdropped) AS "deletionSupported"`);
  return schema;
}

export async function loadCalendar(db) {
  const schema = await calendarSchema(db);
  if (!schema?.table) return { supported: false, years: [], events: [] };
  const { rows: years } = await db.query('SELECT year,source,known_at AS "knownAt" FROM holiday_calendar_year ORDER BY year');
  const rangeFields = schema.rangeSupported ? ',end_date AS "endDate",source_url AS "sourceUrl"' : '';
  const deletionField = schema.deletionSupported ? ',is_deleted AS deleted' : '';
  const { rows: events } = await db.query(`SELECT id,calendar_key AS key,date,name,type,source,known_at AS "knownAt"${rangeFields}${deletionField}
    FROM holiday_calendar ORDER BY known_at,id`);
  return { supported: true, rangeSupported: schema.rangeSupported, deletionSupported: schema.deletionSupported,
    years, events: [...events, ...publishedAcademicBreaks] };
}

export function calendarAsOf(events, cutoff) {
  const current = new Map();
  for (const event of events) {
    const known = new Date(event.knownAt).getTime();
    const existing = current.get(event.key);
    if (known < cutoff && (!existing || known >= new Date(existing.knownAt).getTime())) current.set(event.key, event);
  }
  return [...current.values()].map(event => event.deleted ? publishedByKey.get(event.key) : event)
    .filter(Boolean).sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}

export function countCycleHolidays(calendar, opening, closing) {
  const startDate = forecastIsoDay(opening);
  const asOf = Date.parse(startDate + 'T00:00:00+08:00');
  const years = new Set(calendar.years.filter(row => new Date(row.knownAt).getTime() < asOf).map(row => row.year));
  const from = Number(startDate.slice(0, 4)), through = new Date(closing - 1).getUTCFullYear();
  for (let year = from; year <= through; year++) if (!years.has(year)) return null;
  // Legacy single-date entries retain their old holiday counts. New break ranges have their own factor.
  const holidays = calendarAsOf(calendar.events, asOf).filter(row => !(row.type === 'school_break' && row.endDate));
  return countCoveredDays(holidays, opening, closing);
}

function countCoveredDays(events, opening, closing) {
  const days = new Set();
  for (const event of events) {
    const start = Math.max(opening, Date.parse(event.date));
    const end = Math.min(closing, Date.parse(event.endDate ?? event.date) + dayMs);
    for (let day = start; day < end; day += dayMs) days.add(day);
  }
  return days.size;
}

export function countCycleAcademicBreaks(calendar, opening, closing) {
  const startDate = forecastIsoDay(opening);
  const asOf = Date.parse(startDate + 'T00:00:00+08:00');
  const breaks = calendarAsOf(calendar.events, asOf).filter(event => event.type === 'school_break');
  const vacationDays = countCoveredDays(breaks, opening, closing);
  if (vacationDays) return vacationDays;
  const withinPublishedCalendar = calendar.supported && Date.parse(pupCalendar.knownAt) < asOf &&
    startDate >= pupCalendar.start && forecastIsoDay(closing - 1) <= pupCalendar.end;
  return withinPublishedCalendar ? 0 : null;
}

async function lockCalendarEntry(db, id, deletionSupported) {
  let key = id;
  if (!isPublishedAcademicBreak(id)) {
    const { rows: [requested] } = await db.query("SELECT calendar_key AS key FROM holiday_calendar WHERE id=$1 AND source LIKE 'Staff (%'", [id]);
    if (!requested) return null;
    key = requested.key;
  }
  // Calendar mutations share this lock on the first stored revision of the entry.
  await db.query('SELECT id FROM holiday_calendar WHERE calendar_key=$1 ORDER BY id LIMIT 1 FOR UPDATE', [key]);
  const { rows: [latest] } = await db.query(`SELECT id${deletionSupported ? ',is_deleted AS deleted' : ''}
    FROM holiday_calendar WHERE calendar_key=$1 ORDER BY known_at DESC,id DESC LIMIT 1`, [key]);
  return { key, latest };
}

export async function saveCalendarEvent(db, input, actor) {
  const schema = await calendarSchema(db);
  let key = randomUUID();
  if (input.id) {
    const current = await lockCalendarEntry(db, input.id, schema.deletionSupported);
    if (!current) return null;
    const { latest } = current;
    key = current.key;
    const stale = isPublishedAcademicBreak(input.id)
      ? latest && !latest.deleted : latest?.deleted || String(latest?.id) !== String(input.id);
    if (stale) return { stale: true };
  }
  const published = publishedByKey.get(key);
  if (published && input.type !== 'school_break') return { invalidPublishedType: true };
  const saveRange = published || input.endDate || input.sourceUrl;
  if (saveRange && !schema.rangeSupported) return { migrationRequired: true };
  const common = [key, input.date, input.name, input.type, 'Staff (' + actor + ')'];
  const entryFields = 'id,calendar_key AS key,date,name,type,source,known_at AS "knownAt"';
  const { rows: [entry] } = saveRange
    ? await db.query(`INSERT INTO holiday_calendar (calendar_key,date,name,type,source,end_date,source_url,known_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,clock_timestamp()) RETURNING ${entryFields},end_date AS "endDate",source_url AS "sourceUrl"`,
    [...common, input.endDate ?? input.date, input.sourceUrl ?? null])
    : await db.query(`INSERT INTO holiday_calendar (calendar_key,date,name,type,source,known_at)
      VALUES ($1,$2,$3,$4,$5,clock_timestamp()) RETURNING ${entryFields}`, common);
  return entry;
}

export async function removeCalendarEvent(db, id, actor) {
  if (!(await calendarSchema(db)).deletionSupported) return { migrationRequired: true };
  const current = await lockCalendarEntry(db, id, true);
  if (!current || isPublishedAcademicBreak(id)) return null;
  const { key, latest } = current;
  const published = publishedByKey.get(key);
  const entry = published ? describeCalendarEntry(published) : null;
  if (latest.deleted) return { key, entry };
  if (String(latest.id) !== String(id)) return { stale: true };
  const { rows: [removal] } = await db.query(`INSERT INTO holiday_calendar (calendar_key,date,name,type,source,known_at,is_deleted)
    SELECT calendar_key,date,name,type,$2,clock_timestamp(),TRUE FROM holiday_calendar WHERE id=$1
    RETURNING id,calendar_key AS key,date,name,type,known_at AS "knownAt",is_deleted AS deleted`,
  [id, 'Staff (' + actor + ')']);
  return { key, entry, removal };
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
        academic_break_days: countCycleAcademicBreaks(calendar, opening, closing),
        ...cycleClimatology(weather, opening, closing),
      });
    }
    return cache.get(targetMonth);
  };
}

