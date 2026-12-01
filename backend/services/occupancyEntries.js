import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { isBillingDate } from './billing.js';
import { effectiveOccupancyEntries } from './occupancyHistory.js';

export const occupancyStatuses = ['OCCUPIED', 'VACANT', 'UNKNOWN'];
export const occupancyTypes = ['OWNER_OCCUPIED', 'LONG_TERM_TENANT', 'SHORT_TERM_RENTAL', 'UNDER_RENOVATION'];
const optionalNote = z.string().trim().max(500).optional().default('');
export const revisionIdSchema = z.union([z.string().regex(/^[1-9]\d{0,18}$/), z.number().int().positive()])
  .transform(String).refine(value => BigInt(value) <= 9223372036854775807n, 'Invalid occupancy revision.');
export const occupancyInput = z.object({
  effectiveDate: z.string().refine(isBillingDate, 'Choose a valid effective date.'),
  status: z.enum(occupancyStatuses),
  residentCount: z.number().int('Headcount must be a whole number.').min(0).max(2147483647).nullable().optional().default(null),
  headcountUnknown: z.boolean().optional().default(false),
  occupancyType: z.enum(occupancyTypes).nullable().optional().default(null),
  note: optionalNote,
  isMoveIn: z.boolean().optional().default(false),
  revisionId: revisionIdSchema.optional(),
}).strict().superRefine((entry, context) => {
  function issue(message) {
    context.addIssue({ code: 'custom', message });
  }
  if (entry.status === 'OCCUPIED') {
    if (entry.headcountUnknown ? entry.residentCount !== null : !(entry.residentCount > 0)) {
      issue('Enter a whole headcount of at least one or explicitly mark the headcount Unknown.');
    }
  } else if (entry.headcountUnknown || entry.isMoveIn || (entry.residentCount !== null &&
      !(entry.status === 'VACANT' && entry.residentCount === 0))) {
    issue('Only occupied entries can include a headcount or move-in. Vacancy is recorded as zero.');
  }
}).transform(entry => ({ ...entry, residentCount: entry.status === 'VACANT' ? 0 : entry.residentCount }));

const count = entry => entry.status === 'VACANT' ? 0 : entry.residentCount;
function sameStatusAndCount(left, right) {
  return !!right && left.status === right.status && count(left) === count(right);
}

export function assessOccupancyChange(entries, entry) {
  const effective = effectiveOccupancyEntries(entries);
  const current = effective.find(row => row.effectiveDate === entry.effectiveDate);
  if (entry.revisionId && String(current?.revisionId) !== entry.revisionId) {
    return 'This entry has changed. Reload history and edit the latest version.';
  }
  if (!entry.revisionId && current) return 'A change already exists for this unit and date. Edit it in History.';
  if (current && sameStatusAndCount(entry, current)) {
    if (entry.occupancyType === (current.occupancyType ?? null) && entry.note === (current.note ?? '') &&
      entry.isMoveIn === Boolean(current.isMoveIn)) return 'This correction does not change the saved entry.';
    return '';
  }
  const previous = effective.findLast(row => row.effectiveDate < entry.effectiveDate);
  if (sameStatusAndCount(entry, previous)) {
    return 'This repeats the previous occupancy status and headcount. Confirm the current entry if it is still accurate.';
  }
  return '';
}

const headerNames = ['UNIT', 'EFFECTIVE DATE', 'STATUS', 'HEADCOUNT', 'TYPE'];
const enumValue = value => value ? value.toUpperCase().replace(/[ -]+/g, '_') : null;

export async function parseOccupancyCsv(text) {
  const workbook = new ExcelJS.Workbook();
  const sheet = await workbook.csv.read(Readable.from([text.replace(/^\uFEFF/, '')]), {
    map: value => value.trim(),
    parserOptions: { ignoreEmpty: false },
  }).catch(() => { throw Object.assign(new Error('The file is not a readable CSV.'), { status: 400 }); });
  const headers = sheet.getRow(1).values.slice(1).map(value => String(value).trim().toUpperCase());
  if (headers.length !== headerNames.length || !headerNames.every(name => headers.includes(name))) {
    throw Object.assign(new Error('Use the CSV headers UNIT, EFFECTIVE DATE, STATUS, HEADCOUNT, TYPE.'), { status: 400 });
  }
  const rows = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1 || !row.values.some(Boolean)) return;
    const [unitNumber, effectiveDate, status, headcount, type] = headerNames.map(name =>
      String(row.getCell(headers.indexOf(name) + 1).value ?? '').trim());
    const errors = [];
    if (!unitNumber) errors.push('Enter a unit number.');
    if (row.values.slice(headerNames.length + 1).some(Boolean)) errors.push('This row has extra columns.');
    const headcountUnknown = headcount.toUpperCase() === 'UNKNOWN';
    const hasCount = headcount && !headcountUnknown;
    const badNumber = hasCount && !/^\d+$/.test(headcount);
    if (badNumber) errors.push('Enter a non-negative whole number or UNKNOWN in HEADCOUNT.');
    const parsed = occupancyInput.safeParse({
      effectiveDate,
      status: enumValue(status),
      residentCount: hasCount && !badNumber ? Number(headcount) : null,
      headcountUnknown,
      occupancyType: enumValue(type),
    });
    if (!parsed.success) errors.push(...parsed.error.issues.map(issue => issue.message));
    rows.push({ rowNumber, unitNumber, effectiveDate, status, headcount, type, entry: parsed.data, errors, warnings: [] });
  });
  if (!rows.length || rows.length > 1000) {
    throw Object.assign(new Error('Include between 1 and 1,000 occupancy rows per CSV.'), { status: 400 });
  }
  return rows;
}

