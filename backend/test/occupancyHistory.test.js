import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRidgeFeatures, monthIndex } from '../services/analytics.js';
import { getOccupancyForInterval, occupancyCycleFeatures, summarizeOccupancyInterval } from '../services/occupancyHistory.js';
import { parseOccupancyCsv } from '../services/occupancyEntries.js';
import { predictRidge, selectMeterRidgeModels } from '../services/ridgeForecast.js';

const august = monthIndex('2026-08-01');
const entry = (effectiveDate, status, residentCount = null, recordedAt = '2026-07-04T15:59:59.000Z') =>
  ({ effectiveDate, status, residentCount, recordedAt });

test('baseline CSV keeps leading zeros and distinguishes explicit unknown from invalid counts', async () => {
  const rows = await parseOccupancyCsv('\uFEFFUNIT,EFFECTIVE DATE,STATUS,HEADCOUNT,TYPE\r\n' +
    '"005",2026-07-05,Occupied,Unknown,Long-term tenant\r\n' +
    '006,2026-07-05,Vacant,0,Under renovation\r\n' +
    '007,2026-07-05,Occupied,2.5,Owner-occupied');
  assert.equal(rows[0].unitNumber, '005');
  assert.equal(rows[0].entry.residentCount, null);
  assert.equal(rows[0].entry.headcountUnknown, true);
  assert.equal(rows[0].entry.occupancyType, 'LONG_TERM_TENANT');
  assert.equal(rows[1].entry.residentCount, 0);
  assert.ok(rows[2].errors.some(error => /whole number/i.test(error)));
});

test('occupancy aggregates half-open fifth-to-fifth windows using facts known in Manila', () => {
  const history = [
    entry('2026-06-21', 'OCCUPIED', 3),
    entry('2026-07-15', 'OCCUPIED', 2),
    entry('2026-07-15', 'OCCUPIED', 25, '2026-07-04T16:00:00.000Z'),
    entry('2026-08-05', 'VACANT'),
  ];
  assert.deepEqual(occupancyCycleFeatures(history, august, 'closing'),
    { occupied_fraction: 1, average_residents: 72 / 31 });
  assert.deepEqual(occupancyCycleFeatures([entry('2026-07-05', 'VACANT')], august, 'closing'),
    { occupied_fraction: 0, average_residents: 0 });
  assert.deepEqual(occupancyCycleFeatures([entry('2026-07-04', 'OCCUPIED', 2),
    entry('2026-07-15', 'VACANT')], august, 'closing'),
  { occupied_fraction: 10 / 31, average_residents: 20 / 31 });
  assert.deepEqual(occupancyCycleFeatures(history, august, null), {});
});

test('unknown occupancy, unknown headcount, and retracted revisions preserve fallback behavior', () => {
  assert.deepEqual(occupancyCycleFeatures([entry('2026-07-07', 'VACANT')], august, 'closing'),
    { occupied_fraction: null, average_residents: null });
  assert.deepEqual(occupancyCycleFeatures([entry('2026-07-05', 'OCCUPIED')], august, 'closing'),
    { occupied_fraction: 1, average_residents: null });
  assert.deepEqual(occupancyCycleFeatures([
    entry('2026-07-05', 'OCCUPIED', 2, '2026-07-01T00:00:00Z'),
    entry('2026-07-12', 'UNKNOWN', null, '2026-07-01T00:00:00Z'),
    entry('2026-07-12', 'REMOVED', null, '2026-07-04T00:00:00Z'),
    entry('2026-07-05', 'VACANT', null, '2026-07-06T00:00:00Z'),
  ], august, 'closing'), { occupied_fraction: 1, average_residents: 2 });
});

test('Ridge learns from useful occupancy without changing the five-reading rule', () => {
  const readings = ['03', '04', '05', '06', '07'].map(month =>
    ({ periodStart: '2026-' + month + '-01', consumption: 3, validationStatus: 'VALID' }));
  const settings = { unitId: 15, sourceMonth: '2026-07-01', cycleMonthLabel: 'closing',
    occupancyHistory: [entry('2026-07-05', 'OCCUPIED', 3)] };
  assert.equal(buildRidgeFeatures(readings, settings).features.average_residents, 3);
  assert.equal(buildRidgeFeatures(readings.slice(1), settings).status, 'INSUFFICIENT_DATA');

  const examples = ['03', '04', '05', '06', '07'].flatMap(month =>
    [0, 1, 2, 4, 5].map(count => ({ targetMonth: '2026-' + month + '-01', score: true,
      lag_1: 4, mean_3: 5, occupied_fraction: Number(count > 0), average_residents: count,
      actual: 2 + 2 * Number(count > 0) + 4 * count })));
  const { models, validation } = selectMeterRidgeModels(examples);
  assert.deepEqual(validation.filter(row => row.accepted).map(row => row.feature),
    ['occupied_fraction', 'average_residents']);
  const features = { lag_1: 4, mean_3: 5, occupied_fraction: 1, average_residents: null };
  assert.equal(predictRidge(features, models), predictRidge(features, [models[1]]));
  assert.equal(predictRidge({ lag_1: 4, mean_3: 5 }, models), predictRidge(features, [models.at(-1)]));
});


test('interval math uses actual date-only bounds and weights only occupied days', async () => {
  const entries = [
    entry('2026-01-05', 'VACANT', 0),
    { ...entry('2026-02-07', 'OCCUPIED', 3), occupancyType: 'LONG_TERM_TENANT' },
    entry('2026-04-13', 'OCCUPIED', 1),
    entry('2026-04-17', 'VACANT', 0),
  ];
  const expected = { days_occupied: 9, occupied_ratio: 9 / 12, avg_headcount: 19 / 9,
    person_days: 19, headcount_known: true, months_since_move_in: 2, move_in_known: true, occupancy_type: 'LONG_TERM_TENANT' };
  assert.deepEqual(summarizeOccupancyInterval(entries, '2026-04-08', '2026-04-20'), expected);
  const database = { async query(sql, values) {
    if (sql.includes('to_regclass')) return { rows: [{ available: true, hasDetails: true }] };
    assert.deepEqual(values, ['11']);
    return { rows: entries.map(row => ({ ...row, unitId: '11' })) };
  } };
  assert.deepEqual(await getOccupancyForInterval('11', '2026-04-08', '2026-04-20', { database }), expected);
  assert.throws(() => summarizeOccupancyInterval(entries, '2026-02-30', '2026-03-05'), /valid start date/);
  assert.throws(() => summarizeOccupancyInterval(entries, '2026-01-07', '2026-01-07'), /later end date/);
});

test('vacancy, unknown and known move-in are distinguished across complete cycles', () => {
  const vacancy = summarizeOccupancyInterval([entry('2026-01-01', 'VACANT', 0)], '2026-01-03', '2026-02-03');
  assert.deepEqual(vacancy, { days_occupied: 0, occupied_ratio: 0, avg_headcount: null, person_days: 0,
    headcount_known: true, months_since_move_in: null, move_in_known: false, occupancy_type: null });
  const unknown = summarizeOccupancyInterval([entry('2026-01-01', 'OCCUPIED')], '2026-01-03', '2026-02-03');
  assert.equal(unknown.days_occupied, 31);
  assert.equal(unknown.headcount_known, false);
  assert.equal(unknown.person_days, null);
  assert.equal(unknown.move_in_known, false);
  const move = { ...entry('2026-01-31', 'OCCUPIED', 2), isMoveIn: true, occupancyType: 'OWNER_OCCUPIED' };
  const known = summarizeOccupancyInterval([move], '2026-02-28', '2026-03-03');
  assert.equal(known.months_since_move_in, 1);
  assert.equal(known.person_days, 6);
  assert.equal(known.occupancy_type, 'OWNER_OCCUPIED');
  assert.equal(summarizeOccupancyInterval([], '2026-01-03', '2026-02-03').days_occupied, null);
});

test('scheduled changes known before the cutoff apply while late corrections and voids do not', () => {
  const read = (date, status, count, recordedAt) => entry(date, status, count, recordedAt);
  const rows = [
    read('2026-06-01', 'VACANT', 0, '2026-06-01T08:00:00Z'),
    read('2026-07-12', 'OCCUPIED', 2, '2026-07-04T13:00:00Z'),
    read('2026-07-12', 'OCCUPIED', 50, '2026-07-04T16:30:00Z'),
    read('2026-07-12', 'REMOVED', null, '2026-07-05T11:00:00Z'),
    read('2026-08-05', 'VACANT', 0, '2026-07-01T07:00:00Z'),
  ];
  const before = summarizeOccupancyInterval(rows, '2026-07-05', '2026-08-05', { asOf: '2026-07-05T00:00:00+08:00' });
  assert.equal(before.person_days, 48);
  assert.equal(before.days_occupied, 24);
  assert.equal(before.move_in_known, false);
  assert.equal(summarizeOccupancyInterval(rows, '2026-07-05', '2026-08-05').person_days, 0);
  assert.deepEqual(occupancyCycleFeatures(rows, august, 'closing'),
    { occupied_fraction: 24 / 31, average_residents: 48 / 31 });
});

