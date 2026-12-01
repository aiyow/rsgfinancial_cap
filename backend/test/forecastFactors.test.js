import assert from 'node:assert/strict';
import test from 'node:test';
import Holidays from 'date-holidays';
import { calendarAsOf, countCycleHolidays, philippinesHolidaySeed } from '../services/forecastCalendar.js';
import { aggregateCycleWeather, cycleClimatology, fetchWeatherRange, weatherConfig } from '../services/forecastWeather.js';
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

test('a forecast explanation uses the same intercept and standardized contributions', () => {
  const model = fitMeterRidgeModel([{ lag_1: 2, mean_3: 3, actual: 6 }, { lag_1: 4, mean_3: 5, actual: 12 }], undefined, false, 3);
  const explanation = explainRidge({ lag_1: 4, mean_3: 5 }, [model]);
  assert.equal(explanation.prediction, model.intercept + explanation.contributions.reduce((sum, term) => sum + term.contribution, 0));
  assert.equal(explanation.model.alpha, 3);
});

