import { meterCycleBounds } from './ridgeForecast.js';

const dayMs = 86_400_000;
const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
const isoDate = value => new Date(value).toISOString().slice(0, 10);
const dayValue = value => typeof value === 'string' && dateOnly.test(value) ? Date.parse(value) : NaN;

export function manilaOccupancyDate(now = new Date()) {
  const formatter = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const parts = Object.fromEntries(formatter.formatToParts(now).map(({ type, value }) => [type, value]));
  return parts.year + '-' + parts.month + '-' + parts.day;
}

export function elapsedOccupancyMonths(start, end) {
  if (!start || !end || start > end) return null;
  const [year, month, day] = start.split('-').map(Number);
  const [endYear, endMonth, endDay] = end.split('-').map(Number);
  const monthLength = new Date(Date.UTC(endYear, endMonth, 0)).getUTCDate();
  return (endYear - year) * 12 + endMonth - month - Number(endDay < Math.min(day, monthLength));
}

export async function loadOccupancyHistory(database, unitId = null) {
  const history = new Map();
  const { rows: [schema] } = await database.query(`SELECT
    to_regclass('unit_occupancy_history') IS NOT NULL AS available,
    to_regclass('unit_occupancy_events') IS NOT NULL AS "hasDetails"`);
  // The meter-only forecast can continue when the occupancy schema is unavailable.
  if (!schema?.available) return history;
  const metadata = schema.hasDetails ? ', event.occupancy_type AS "occupancyType", event.is_move_in AS "isMoveIn"' : '';
  const join = schema.hasDetails ? "LEFT JOIN unit_occupancy_events event ON event.revision_id = revision.id AND event.event_type = 'CHANGE'" : '';
  const { rows } = await database.query(`SELECT revision.unit_id AS "unitId",
    revision.effective_date AS "effectiveDate", revision.occupancy_status AS status,
    revision.resident_count AS "residentCount", revision.recorded_at AS "recordedAt"${metadata}
    FROM unit_occupancy_history revision ${join}
    WHERE ($1::bigint IS NULL OR revision.unit_id = $1)
    ORDER BY revision.unit_id, revision.effective_date, revision.id`, [unitId]);
  for (const row of rows) {
    const key = String(row.unitId);
    if (!history.has(key)) history.set(key, []);
    history.get(key).push(row);
  }
  return history;
}

export function effectiveOccupancyEntries(entries, asOf = null) {
  const byDate = new Map();
  const cutoff = asOf === null ? Infinity : new Date(asOf).getTime();
  for (const entry of entries ?? []) {
    const recorded = new Date(entry.recordedAt).getTime();
    const previous = byDate.get(entry.effectiveDate);
    if (recorded < cutoff && (!previous || recorded >= new Date(previous.recordedAt).getTime())) {
      byDate.set(entry.effectiveDate, entry);
    }
  }
  return [...byDate.values()].filter(entry => entry.status !== 'REMOVED')
    .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
}

function applyChange(state, entry) {
  const moveIn = entry.status === 'OCCUPIED'
    ? (entry.isMoveIn || state.status === 'VACANT' ? entry.effectiveDate : state.moveIn)
    : null;
  return { status: entry.status, moveIn, residentCount: entry.residentCount, occupancyType: entry.occupancyType ?? null };
}

export function occupancyAtDate(entries, date) {
  let state = { status: 'UNKNOWN', moveIn: null, residentCount: null, occupancyType: null };
  for (const entry of entries) {
    if (entry.effectiveDate > date) break;
    state = applyChange(state, entry);
  }
  return state;
}

export function summarizeOccupancyInterval(entries, startDate, endDate, { asOf = null } = {}) {
  const opening = dayValue(startDate);
  const closing = dayValue(endDate);
  if (!Number.isFinite(opening) || !Number.isFinite(closing) || closing <= opening ||
      isoDate(opening) !== startDate || isoDate(closing) !== endDate) {
    throw new RangeError('Use a valid start date and a later end date.');
  }
  const effective = effectiveOccupancyEntries(entries, asOf);
  const openingState = occupancyAtDate(effective, startDate);
  let state = openingState;
  let cursor = opening;
  let occupied = 0;
  let personDays = 0;
  let statusKnown = true;
  let headcountKnown = true;
  function countDays(until) {
    const days = (until - cursor) / dayMs;
    if (state.status === 'UNKNOWN') statusKnown = false;
    if (state.status === 'OCCUPIED') {
      occupied += days;
      if (state.residentCount == null) headcountKnown = false;
      else personDays += days * state.residentCount;
    }
    cursor = until;
  }
  for (const entry of effective) {
    if (entry.effectiveDate <= startDate) continue;
    if (entry.effectiveDate >= endDate) break;
    countDays(dayValue(entry.effectiveDate));
    state = applyChange(state, entry);
  }
  countDays(closing);
  headcountKnown = statusKnown && headcountKnown;
  return {
    days_occupied: statusKnown ? occupied : null,
    occupied_ratio: statusKnown ? occupied * dayMs / (closing - opening) : null,
    avg_headcount: headcountKnown && occupied > 0 ? personDays / occupied : null,
    person_days: headcountKnown ? personDays : null,
    headcount_known: headcountKnown,
    months_since_move_in: elapsedOccupancyMonths(openingState.moveIn, startDate),
    move_in_known: openingState.moveIn !== null,
    occupancy_type: openingState.occupancyType,
  };
}

export async function getOccupancyForInterval(unitId, startDate, endDate, options = {}) {
  const database = options.database ?? (await import('../config/db.js')).default;
  const history = await loadOccupancyHistory(database, unitId);
  return summarizeOccupancyInterval(history.get(String(unitId)), startDate, endDate, options);
}

export function occupancyCycleFeatures(entries, targetMonth, label, extended = false) {
  const cycle = meterCycleBounds(targetMonth, label);
  if (!cycle || !entries?.length) return {};
  const start = isoDate(cycle.opening);
  // A month label has no issue timestamp. Use opening midnight in Manila to
  // keep same-day revisions after forecast issuance out of the backtest.
  const asOf = start + 'T00:00:00+08:00';
  const occupancy = summarizeOccupancyInterval(entries, start, isoDate(cycle.closing), { asOf });
  return {
    occupied_fraction: occupancy.occupied_ratio,
    average_residents: occupancy.person_days === null ? null : occupancy.person_days * dayMs / (cycle.closing - cycle.opening),
    ...(extended ? {
      occupied_ratio: occupancy.occupied_ratio,
      avg_headcount: occupancy.avg_headcount ?? (occupancy.days_occupied === 0 ? 0 : null),
      headcount_known: Number(occupancy.headcount_known),
      months_since_move_in: occupancy.months_since_move_in,
      move_in_known: Number(occupancy.move_in_known),
    } : {}),
  };
}

