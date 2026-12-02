import assert from "node:assert/strict";
import test from "node:test";
import { calculateAccuracy, selectConsecutiveReadings, regenerateForecasts } from "../services/analytics.js";

function reading(month, consumption, validationStatus = "VALID") {
  return { periodStart: `2026-${String(month).padStart(2, "0")}-01`, consumption, validationStatus };
}

test('missing values are rejected while real zero consumption is retained', () => {
  for (const missing of [null, undefined, '', '  ', NaN, Infinity, false]) {
    assert.equal(calculateAccuracy([{ predictedConsumption: missing, actualConsumption: 10 }]).evaluatedCount, 0);
    assert.equal(calculateAccuracy([{ predictedConsumption: 10, actualConsumption: missing }]).evaluatedCount, 0);
  }
  const metrics = calculateAccuracy([{ predictedConsumption: 2, actualConsumption: 0 }]);
  assert.equal(metrics.mae, 2);
  assert.equal(metrics.wape, null);
  assert.equal(metrics.accuracy, null);
});

test('training never bridges missing or invalid months and uses at most twelve months', () => {
  const history = Array.from({ length: 14 }, (_, i) => ({
    periodStart: new Date(Date.UTC(2025, i, 1)).toISOString().slice(0, 10), consumption: i, validationStatus: 'VALID',
  }));
  assert.equal(selectConsecutiveReadings(history).length, 12);
  assert.equal(selectConsecutiveReadings(history.filter((_, i) => i !== 11)).length, 2);
  assert.equal(selectConsecutiveReadings([...history.slice(0, 13), { ...history[13], consumption: null }]).length, 0);
});

test('accuracy excludes negative forecasts and reports an error above one hundred percent honestly', () => {
  const metrics = calculateAccuracy([{ predictedConsumption: -1, actualConsumption: 2 }, { predictedConsumption: 5, actualConsumption: 1 }]);
  assert.equal(metrics.evaluatedCount, 1);
  assert.equal(metrics.wape, 400);
  assert.equal(metrics.accuracy, 0);
});

test('persisted generation filters training visibility and marks units missing the source month insufficient', async () => {
  const queries = [];
  const client = { async query(sql, params) {
    queries.push({ sql, params });
    if (sql.startsWith('SELECT id, period_start')) return { rows: [{ id: 8, periodStart: '2026-08-01', waterRate: 23 }] };
    if (sql.includes('FROM meter_readings')) return { rows: Array.from({ length: 7 }, (_, i) => ({ ...reading(i + 1, 10), unitId: 1 })) };
    if (sql.includes('AS area FROM units ORDER BY id')) return { rows: [{ id: 1, area: 45 }] };
    return { rows: [] };
  } };
  await regenerateForecasts(client, 8, { ridge: null });
  assert.match(queries.find((row) => row.sql.includes('FROM meter_readings')).sql, /FORWARDED.*CLOSED/);
  assert.match(queries.find((row) => row.sql.includes('FROM meter_readings')).sql, /readings_visible_at IS NOT NULL/);
  const insert = queries.find((row) => row.sql.includes('INSERT INTO billing_forecasts'));
  assert.deepEqual(insert.params.slice(0, 3), [8, '2026-09-01', 'RIDGE_REGRESSION']);
  const [forecast] = JSON.parse(insert.params[3]);
  assert.equal(forecast.predicted_consumption, null);
  assert.equal(forecast.forecast_status, 'INSUFFICIENT_DATA');
});

test("only the latest consecutive valid segment is selected", () => {
  const history = [
    reading(1, 2), reading(2, 3, "FLAGGED"), reading(3, 4),
    reading(4, 5), reading(5, 6), reading(6, 7), reading(7, 8),
  ];
  assert.deepEqual(selectConsecutiveReadings(history).map((row) => row.consumption), [4, 5, 6, 7, 8]);
  assert.equal(selectConsecutiveReadings([...history, reading(9, 9)]).length, 1);
});

test("accuracy reports MAE, RMSE, WAPE, and bounded accuracy", () => {
  const result = calculateAccuracy([
    { predictedConsumption: 8, actualConsumption: 10 },
    { predictedConsumption: 4, actualConsumption: 5 },
  ]);
  assert.equal(result.evaluatedCount, 2);
  assert.equal(result.mae, 1.5);
  assert.equal(result.wape, 20);
  assert.equal(result.accuracy, 80);
});
