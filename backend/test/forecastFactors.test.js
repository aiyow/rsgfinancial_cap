import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import Holidays from 'date-holidays';
import { buildRidgeFeatures, buildRidgeForecast, loadWaterActivityEstimates } from '../services/analytics.js';
import { calendarAsOf, countCycleAcademicBreaks, countCycleHolidays, describeCalendarEntry, loadCalendar, philippinesHolidaySeed, removeCalendarEvent, saveCalendarEvent } from '../services/forecastCalendar.js';
import { aggregateCycleWeather, cycleClimatology, fetchWeatherRange, loadMonthlyWeatherHistory, weatherConfig } from '../services/forecastWeather.js';
import { buildRegisteredFeatures } from '../services/forecastFeatureRegistry.js';
import { evaluateForecastPolicy } from '../services/forecastPolicy.js';
import { explainRidge, fitMeterRidgeModel, selectMeterRidgeModels } from '../services/ridgeForecast.js';

test('weather archive validates rows and flags the previous seven days', async () => {
  const config = weatherConfig({ FORECAST_WEATHER_ACCESS: 'non-commercial' });
  assert.equal(config.enabled, true);
  assert.equal(weatherConfig({}).enabled, false);
  const result = await fetchWeatherRange('2026-06-01', '2026-06-21', '2026-06-22', config, async url => {
    assert.equal(url.hostname, 'archive-api.open-meteo.com');
    assert.equal(url.searchParams.get('timezone'), 'Asia/Manila');
    assert.equal(url.searchParams.get('daily'), 'temperature_2m_mean,precipitation_sum');
    return { ok: true, json: async () => ({ daily: { time: ['2026-06-01', '2026-06-20', '2026-06-21'],
      temperature_2m_mean: [30, 29, null], precipitation_sum: [0, 10, 15] } }) };
  });
  assert.deepEqual(result, [{ date: '2026-06-01', temp: 30, rain: 0, provisional: false },
    { date: '2026-06-20', temp: 29, rain: 10, provisional: true }]);
  await assert.rejects(fetchWeatherRange('2026-06-01', '2026-06-22', '2026-06-22', config,
    async () => ({ ok: false, status: 429 })), /429/);
});

test('monthly weather aggregates stored days by calendar month and location', async () => {
  const db = new PGlite({ parsers: { 1082: value => value } });
  try {
    await db.exec(await readFile(new URL('../database/migrations/059_forecast_input_data.sql', import.meta.url), 'utf8'));
    const config = { latitude: 14.6, longitude: 121.01 };
    assert.deepEqual(await loadMonthlyWeatherHistory(db, config), []);
    await db.exec(`
      INSERT INTO weather_daily (date, temp_mean_c, rain_mm, source, latitude, longitude, is_provisional)
      VALUES ('2024-02-28', 26, 0, 'test', 14.6, 121.01, FALSE),
        ('2024-02-29', 28, 8, 'test', 14.6, 121.01, TRUE),
        ('2024-03-01', 30, 0, 'test', 14.6, 121.01, FALSE),
        ('2024-03-02', 40, 50, 'test', 15.1, 121.01, FALSE),
        ('2024-03-03', 40, 50, 'test', 14.6, 122.01, FALSE)`);
    assert.deepEqual(await loadMonthlyWeatherHistory(db, config), [
      { month: '2024-03-01', averageTemperatureC: 30, totalRainfallMm: 0, storedDays: 1, provisionalDays: 0, daysInMonth: 31 },
      { month: '2024-02-01', averageTemperatureC: 27, totalRainfallMm: 8, storedDays: 2, provisionalDays: 1, daysInMonth: 29 },
    ]);
  } finally {
    await db.close();
  }
});

test('water estimates use only preceding consecutive valid, observed months', async () => {
  const db = new PGlite({ parsers: { 1082: value => value } });
  try {
    await db.exec(`
      CREATE TABLE units (id integer, unit_number text);
      CREATE TABLE billing_periods (id integer, period_start date, period_type text,
        status text, readings_visible_at timestamptz, import_workbook_name text);
      CREATE TABLE meter_readings (unit_id integer, billing_period_id integer,
        current_reading numeric, previous_reading numeric, validation_status text);
      INSERT INTO units VALUES (1, '513'), (2, '812');
      INSERT INTO billing_periods
      SELECT month, make_date(2025, month, 1), 'HISTORICAL_ANALYTICS', NULL, now(),
        CASE WHEN month = 9 THEN 'simulated.xlsx' ELSE 'observed.xlsx' END
      FROM generate_series(5, 12) AS month;
      INSERT INTO meter_readings VALUES (1, 5, 500, 0, 'VALID'), (1, 6, 5, 0, 'VALID'),
        (1, 7, 5, 5, 'VALID'), (1, 8, 10, 5, 'FLAGGED'), (1, 9, 50, 10, 'VALID'),
        (1, 10, 50, 50, 'VALID'), (1, 11, 50, 50, 'VALID'), (1, 12, 65, 50, 'VALID')`);
    const months = await loadWaterActivityEstimates(db, 'closing');
    assert.deepEqual(months.map(({ month, rows }) => [month, rows[0].signal, rows[0].cyclesObserved]), [
      ['2025-06-01', 'INSUFFICIENT_DATA', 0], ['2025-07-01', 'WATER_ACTIVITY', 1],
      ['2025-08-01', 'WATER_ACTIVITY', 2], ['2025-09-01', 'INSUFFICIENT_DATA', 0],
      ['2025-10-01', 'INSUFFICIENT_DATA', 0], ['2025-11-01', 'NO_WATER_ACTIVITY', 1],
      ['2025-12-01', 'NO_WATER_ACTIVITY', 2],
    ]);
    assert.ok(months.every(({ rows }) => rows[1].signal === 'INSUFFICIENT_DATA'));
    assert.equal(months[0].rows[0].headcount, null);
    assert.deepEqual(months[1].rows[0].headcount.range, { min: 1, max: 3 });
    assert.equal(months[2].rows[0].headcount.litersPerDay, 5000 / 61);
    assert.deepEqual(months[2].rows[0].headcount.range, { min: 1, max: 2 });
    assert.deepEqual(months.at(-1).rows[0].headcount, { litersPerDay: 0, equivalentResidents: 0, range: null });
  } finally {
    await db.close();
  }
});

test('Ridge water activity counts only the three readings through the source month', () => {
  const history = [30, 12, 0, 0, 5, 100].map((consumption, index) => ({
    periodStart: '2025-' + String(index + 6).padStart(2, '0') + '-01', consumption, validationStatus: 'VALID',
  }));
  const options = { unitId: 513, sourceMonth: '2025-10-01', area: 28, cycleMonthLabel: 'closing', cycleInputs: () => ({}) };
  const { features } = buildRidgeFeatures(history, options);
  assert.equal(features.recent_water_activity, 1 / 3);
  assert.equal(features.estimated_headcount, (5000 / 92) / 115);
  assert.equal(buildRidgeFeatures(history, { ...options, cycleInputs: undefined }).features.recent_water_activity, undefined);
  assert.equal(buildRidgeFeatures(history, { ...options, cycleInputs: undefined }).features.estimated_headcount, undefined);
});

test('derived inputs use only the eligible prefix and distinguish verified zero from missing evidence', () => {
  const history = [2, 0, 1, 4, 8, 900].map((consumption, i) => ({
    consumption, validationStatus: 'VALID', periodStart: `2025-${String(i + 6).padStart(2, '0')}-01`,
  }));
  const options = { sourceMonth: '2025-10-01', area: 25, cycleMonthLabel: 'closing',
    cycleInputs: () => ({ academic_break_days: null, holiday_days: 2 }) };
  const { features } = buildRidgeFeatures(history, options);
  assert.deepEqual(features, buildRidgeFeatures(history.slice(0, -1), options).features);
  assert.equal(features.occupied_ratio, null);
  assert.equal(features.occupancy_verified, 0);
  assert.equal(features.occupancy_input, 1);
  assert.equal(features.headcount_verified, 0);
  assert.equal(features.headcount_input, features.estimated_headcount);
  assert.equal(features.tenure_input, 3);
  assert.equal(features.annual_input, 2);
  assert.equal(features.annual_observed, 0);
  assert.equal(features.break_input, 2);
  assert.equal(features.break_known, 0);
  assert.equal(buildRidgeFeatures(history, { ...options, cycleInputs: () => ({}) }).features.break_input, null);
  const covered = buildRidgeFeatures(history, { ...options,
    cycleInputs: () => ({ academic_break_days: 0, holiday_days: 2 }) }).features;
  assert.equal(covered.break_input, 0);
  assert.equal(covered.break_known, 1);
  assert.equal(buildRidgeFeatures(history.map((r, i) => i === 3 ? { ...r, validationStatus: 'FLAGGED' } : r),
    options).status, 'INSUFFICIENT_DATA');
});

test('log-scale Ridge standardizes log inputs and returns explanations in the fitted scale', () => {
  const model = { logScale: true, intercept: Math.log(2), features: [
    { name: 'lag_1', mean: Math.log(2), scale: 2, coefficient: 4 },
  ] };
  const explained = explainRidge({ lag_1: 3 }, [model]);
  assert.ok(Math.abs(explained.contributions[0].contribution - 2 * Math.log(2)) < 1e-10);
  assert.ok(Math.abs(explained.prediction - 7) < 1e-10);
});

test('prior-year climatology uses only complete windows and excludes target-year observations', () => {
  const date = Date.parse;
  const stored = new Map(Object.entries({
    '2025-07-05': { temp: 20, rain: 0 },
    '2025-07-06': { temp: 24, rain: 6 },
    '2024-07-05': { temp: 26, rain: 2 },
    '2024-07-06': { temp: 100, rain: 1000, isProvisional: true },
    '2026-07-05': { temp: 90, rain: 900 },
    '2026-07-06': { temp: 100, rain: 1000 },
  }));
  assert.deepEqual(aggregateCycleWeather(stored, date('2025-07-05'), date('2025-07-07')),
    { avg_temp_c: 22, total_rain_mm: 6 });
  assert.equal(aggregateCycleWeather(stored, date('2025-07-05'), date('2025-07-07'), date('2025-07-09')), null);
  assert.deepEqual(cycleClimatology(stored, date('2026-07-05'), date('2026-07-07')),
    { avg_temp_c: 22, total_rain_mm: 6 });
  assert.deepEqual(cycleClimatology(new Map(), date('2026-07-05'), date('2026-07-07')), {});
});

test('published academic vacations follow cycle cutoffs and staff ranges preserve dated revisions', async () => {
  const db = new PGlite({ parsers: { 1082: value => value } });
  try {
    const migration = name => readFile(new URL('../database/migrations/' + name, import.meta.url), 'utf8');
    await db.exec(await migration('059_forecast_input_data.sql'));
    const date = Date.parse;
    const calendarBefore = await loadCalendar(db);
    const count = (calendar, opening, closing) => countCycleAcademicBreaks(calendar, date(opening), date(closing));
    assert.equal(calendarBefore.rangeSupported, false);
    assert.equal(count(calendarBefore, '2025-12-05', '2026-01-05'), null);
    assert.equal(count(calendarBefore, '2026-12-05', '2027-01-05'), 13);
    assert.equal(count(calendarBefore, '2027-01-05', '2027-02-05'), 1);
    assert.equal(count(calendarBefore, '2027-02-05', '2027-03-05'), 0);
    assert.equal(count(calendarBefore, '2027-06-05', '2027-07-05'), 30);
    const input = { date: '2026-12-28', endDate: '2027-01-06', type: 'school_break', name: 'Nearby campus vacation',
      sourceUrl: 'https://example.org/calendar' };
    assert.deepEqual(await saveCalendarEvent(db, input, 1), { migrationRequired: true });
    await db.exec(await migration('061_academic_break_ranges.sql'));
    const entry = await saveCalendarEvent(db, input, 1);
    assert.equal(entry.endDate, input.endDate);
    assert.equal(entry.sourceUrl, input.sourceUrl);
    await db.query("UPDATE holiday_calendar SET known_at = '2026-11-30T00:00:00+08:00' WHERE id = $1", [entry.id]);
    const revised = await saveCalendarEvent(db, { ...input, id: entry.id, endDate: '2027-01-09' }, 1);
    await db.query("UPDATE holiday_calendar SET known_at = '2027-01-05T10:00:00+08:00' WHERE id = $1", [revised.id]);
    const after = await loadCalendar(db);
    assert.equal(after.rangeSupported, true);
    assert.equal(count(after, '2026-12-05', '2027-01-05'), 13);
    assert.equal(count(after, '2027-01-05', '2027-02-05'), 2);
    assert.equal(after.events.find(event => event.name === input.name).sourceUrl, input.sourceUrl);
    assert.equal(countCycleHolidays({ ...after, years: [
      { year: 2026, knownAt: '2025-10-31' }, { year: 2027, knownAt: '2026-10-31' },
    ] }, date('2026-12-05'), date('2027-01-05')), 0);
    const original = after.events.find(event => event.key === 'pup-2026-christmas-vacation');
    assert.equal(describeCalendarEntry(original).editable, true);
    const override = await saveCalendarEvent(db, {
      id: original.id, date: original.date, endDate: '2027-01-08', name: original.name, type: original.type,
    }, 1);
    await db.query("UPDATE holiday_calendar SET known_at = '2026-12-08T00:00:00+08:00' WHERE id = $1", [override.id]);
    const overrideCalendar = await loadCalendar(db);
    const display = describeCalendarEntry(calendarAsOf(overrideCalendar.events, Infinity).find(event => event.key === original.key));
    assert.equal(display.revised, true);
    assert.equal(display.endDate, '2027-01-08');
    assert.equal(display.published.endDate, '2027-01-05');
    assert.equal(count(overrideCalendar, '2026-12-05', '2027-01-05'), 13);
    assert.equal(count(overrideCalendar, '2027-01-05', '2027-02-05'), 4);
    assert.deepEqual(await saveCalendarEvent(db, { ...override, id: override.id, type: 'holiday' }, 1),
      { invalidPublishedType: true });
    const weekend = await saveCalendarEvent(db, { date: '2026-12-08', endDate: '2026-12-10', type: 'long_weekend', name: 'Extended weekend' }, 1);
    const holiday = await saveCalendarEvent(db, { date: '2026-12-09', type: 'holiday', name: 'Holiday inside the weekend' }, 1);
    await db.query("UPDATE holiday_calendar SET known_at = '2026-11-30T00:00:00+08:00' WHERE id IN ($1, $2)", [weekend.id, holiday.id]);
    const publicRanges = await loadCalendar(db);
    assert.equal(countCycleHolidays({ ...publicRanges, years: [{ year: 2026, knownAt: '2025-10-31' }, { year: 2027, knownAt: '2026-10-31' }] },
      date('2026-12-05'), date('2027-01-05')), 3);
    assert.deepEqual(await removeCalendarEvent(db, weekend.id, 1), { migrationRequired: true });
    await db.exec(await migration('062_forecast_calendar_removals.sql'));
    const editedWeekend = await saveCalendarEvent(db, { ...weekend, id: weekend.id, name: 'Revised weekend' }, 1);
    await db.query("UPDATE holiday_calendar SET known_at = '2026-11-30T12:00:00+08:00' WHERE id=$1", [editedWeekend.id]);
    assert.deepEqual(await removeCalendarEvent(db, weekend.id, 1), { stale: true });
    const removed = await removeCalendarEvent(db, editedWeekend.id, 1);
    assert.equal(removed.entry, null);
    assert.equal(removed.removal.deleted, true);
    await db.query("UPDATE holiday_calendar SET known_at = '2026-12-06T00:00:00+08:00' WHERE id=$1", [removed.removal.id]);
    assert.deepEqual(await removeCalendarEvent(db, editedWeekend.id, 1), { key: weekend.key, entry: null });
    assert.deepEqual(await saveCalendarEvent(db, { ...editedWeekend, id: editedWeekend.id }, 1), { stale: true });
    assert.equal(await removeCalendarEvent(db, original.id, 1), null);
    const reset = await removeCalendarEvent(db, override.id, 1);
    assert.equal(reset.entry.id, original.id);
    await db.query("UPDATE holiday_calendar SET known_at = '2027-01-06T00:00:00+08:00' WHERE id=$1", [reset.removal.id]);
    const current = await loadCalendar(db);
    assert.equal(current.deletionSupported, true);
    assert.ok(calendarAsOf(current.events, date('2026-12-05')).some(event => event.key === weekend.key));
    assert.ok(!calendarAsOf(current.events, Infinity).some(event => event.key === weekend.key));
    assert.equal(calendarAsOf(current.events, date('2027-01-05')).find(event => event.key === original.key).endDate, '2027-01-08');
    assert.equal(calendarAsOf(current.events, Infinity).find(event => event.key === original.key).endDate, '2027-01-05');
  } finally {
    await db.close();
  }
});

test('verified national dates exclude a working holiday and revisions respect what was known', () => {
  const library = new Holidays('PH');
  assert.ok(library.getHolidays(2026).some(row => row.date.startsWith('2026-06-12')));
  const seed = philippinesHolidaySeed(library);
  assert.ok(seed.events.some(row => row.date === '2026-02-17'));
  assert.ok(seed.events.some(row => row.date === '2027-08-30'));
  assert.ok(!seed.events.some(row => row.date === '2026-02-25'));
  const year = { year: 2026, knownAt: '2025-09-04T00:00:00+08:00' };
  const events = [
    { key: 'a', date: '2026-02-17', name: 'Holiday', knownAt: '2025-09-04T00:00:00Z' },
    { key: 'b', date: '2026-02-17', name: 'Break', knownAt: '2026-01-01T00:00:00Z' },
    { key: 'a', date: '2026-02-18', name: 'Revised holiday', knownAt: '2026-02-16T00:00:00Z' },
  ];
  assert.equal(countCycleHolidays({ years: [year], events }, Date.parse('2026-02-05'), Date.parse('2026-03-05')), 1);
  assert.equal(calendarAsOf(events, Infinity).at(-1).date, '2026-02-18');
  assert.equal(countCycleHolidays({ years: [], events }, Date.parse('2026-02-05'), Date.parse('2026-03-05')), null);
});

test('rolling factor gate promotes only covered candidates on matched pairs', () => {
  const examples = Array.from({ length: 12 }, (_, i) => {
    const month = String(i + 1).padStart(2, '0');
    const weather = [8, 4, 15, 10, 17, 3, 22, 9, 20, 8, 14, 6][i];
    return Array.from({ length: 30 }, (_, unit) => ({ targetMonth: '2026-' + month + '-01', score: true,
      lag_1: 7, mean_3: 8, area: 25 + unit, avg_temp_c: weather, total_rain_mm: weather * 0.2,
      lag_12: i === 11 ? 2 : null, actual: 2 * weather + unit * 0.15,
    }));
  }).flat();
  const legacy = selectMeterRidgeModels(examples).models;
  const { models, report } = evaluateForecastPolicy(examples, legacy, null);
  assert.equal(report.active.id, 'weather');
  assert.equal(report.promoted, true);
  assert.equal(report.months.length, 5);
  const weather = report.comparisons.find(row => row.id === 'weather');
  assert.equal(weather.pairs, 150);
  assert.ok(weather.metrics.mae < weather.reference.mae);
  assert.ok(weather.metrics.wape < weather.reference.wape);
  const yearly = report.comparisons.find(row => row.id === 'lag_12');
  assert.equal(yearly.eligible, false);
  assert.equal(yearly.trainingCoverage, 1 / 12);
  assert.equal(evaluateForecastPolicy(examples, legacy, null, { locked: true }).report.promoted, false);
  assert.equal(models[0].trainingRows, examples.length);
  assert.equal(buildRegisteredFeatures({ months_since_move_in: 60 }).months_since_move_in, 24);
  assert.equal(buildRegisteredFeatures({ rain_mm: 0 }).total_rain_mm, null);
});

test('experimental water-derived factors are scored without becoming the active Ridge policy', () => {
  const examples = Array.from({ length: 10 }, (_, month) => Array.from({ length: 24 }, (_, unit) => ({
    targetMonth: '2026-' + String(month + 1).padStart(2, '0') + '-01', score: true, lag_1: 7, mean_3: 8,
    area: 30, recent_water_activity: (unit % 4) / 3, estimated_headcount: 1 + (unit % 4), actual: 3 + 2 * (unit % 4),
  }))).flat();
  const { report } = evaluateForecastPolicy(examples, selectMeterRidgeModels(examples).models, null);
  for (const id of ['water_activity', 'estimated_headcount']) {
    const candidate = report.comparisons.find(row => row.id === id);
    assert.equal(candidate.evaluationOnly, true);
    assert.equal(candidate.eligible, true);
    assert.ok(candidate.metrics.mae < candidate.reference.mae);
    assert.equal(candidate.active, false);
  }
  assert.ok(!report.active.fields.includes('recent_water_activity'));
  assert.ok(!report.active.fields.includes('estimated_headcount'));
});

test('a forecast explanation uses the same intercept and standardized contributions', () => {
  const model = fitMeterRidgeModel([{ lag_1: 2, mean_3: 3, actual: 6 }, { lag_1: 4, mean_3: 5, actual: 12 }], undefined, false, 3);
  const explanation = explainRidge({ lag_1: 4, mean_3: 5 }, [model]);
  assert.equal(explanation.prediction, model.intercept + explanation.contributions.reduce((sum, term) => sum + term.contribution, 0));
  assert.equal(explanation.model.alpha, 3);
});

test('a unit can use the academic feature when covered and report its fallback when it is missing', () => {
  const examples = [{ lag_1: 2, mean_3: 3, academic_break_days: 4, actual: 6 },
    { lag_1: 4, mean_3: 5, academic_break_days: 0, actual: 12 }];
  const preferred = fitMeterRidgeModel(examples, ['lag_1', 'mean_3', 'academic_break_days']);
  const base = fitMeterRidgeModel(examples);
  const history = Array.from({ length: 5 }, (_, index) => ({
    periodStart: '2026-' + String(index + 6).padStart(2, '0') + '-01',
    consumption: index + 1, validationStatus: 'VALID',
  }));
  const options = { unitId: 513, sourceMonth: '2026-10-01', waterRate: 40, trackDetails: true,
    artifact: { modelVersion: 'test', models: [preferred, base], cycleMonthLabel: 'closing' } };
  const withBreak = buildRidgeForecast(history, { ...options, cycleInputs: () => ({ academic_break_days: 0 }) });
  assert.ok(withBreak.details.features.includes('academic_break_days'));
  assert.equal(withBreak.details.fallback, undefined);
  const withoutBreak = buildRidgeForecast(history, { ...options, cycleInputs: () => ({ academic_break_days: null }) });
  assert.deepEqual(withoutBreak.details.features, ['lag_1', 'mean_3']);
  assert.equal(withoutBreak.details.fallback, true);
  assert.deepEqual(withoutBreak.details.missingPreferredInputs, ['academic_break_days']);
});

