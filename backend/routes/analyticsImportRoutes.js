import express from "express";
import { writeAuditLog, auditReadings, changedAuditRecords } from "../services/audit.js";
import { verifyPassword } from "../services/passwords.js";
import ExcelJS from "exceljs";
import multer from "multer";
import { z } from "zod";
import pool from "../config/db.js";
import { allowRoles, requireAuth } from "../middleware/authMiddleware.js";
import { queueForecastWeather } from '../services/forecastMaintenance.js';
import { validateBody } from "../middleware/validate.js";
import {
  nextMonthStart,
  regenerateForecastsFromPeriod,
  regeneratePrescriptiveRecommendations,
} from "../services/analytics.js";
import { forecastRebuildCutover } from '../services/ridgeForecast.js';

import {
  normalizeSpreadsheetNamespaces,
  exportAnalyticsWorkbook,
  workbookFilename,
  workbookMimeType,
} from "../services/spreadsheets.js";
import { validateMeterReading } from "../services/billing.js";

const router = express.Router();
const MAX_CONTINUITY_WARNING_UNITS = 9;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, callback) => {
    const valid = file.originalname.toLowerCase().endsWith(".xlsx")
      || file.mimetype === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    callback(valid ? null : new Error("Only .xlsx files are accepted."), valid);
  },
});

const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use YYYY-MM format.");
const readingSchema = z.object({
  unitId: z.coerce.number().int().positive(),
  previousReading: z.coerce.number().min(0),
  currentReading: z.coerce.number().min(0),
}).strict();
const importSchema = z.object({
  periodMonth: monthSchema,
  waterRatePerCubicM: z.coerce.number().min(0).optional(),
  readings: z.array(readingSchema).min(1).max(2000),
}).strict();
const clearImportsSchema = z.object({
  currentPassword: z.string().min(8).max(256),
}).strict();

function cellValue(cell) {
  const value = cell?.value;
  if (value && typeof value === "object" && "result" in value) return value.result;
  if (value && typeof value === "object" && "text" in value) return value.text;
  return value;
}

function normalizeUnit(value) {
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : String(value).replace(/\.0+$/, "");
  return String(value ?? "").trim().replace(/\.0+$/, "");
}

function numberValue(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function periodDates(periodMonth) {
  const [year, month] = periodMonth.split("-").map(Number);
  const periodStart = `${periodMonth}-01`;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const periodEnd = `${periodMonth}-${String(lastDay).padStart(2, "0")}`;
  return { periodStart, periodEnd };
}

function monthFromDate(value) {
  return String(value).slice(0, 7);
}

async function parseWorkbook(buffer, units) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await normalizeSpreadsheetNamespaces(buffer));
  const sheet = workbook.worksheets[0];
  if (!sheet) return { valid: false, rows: [], errors: ["The workbook has no worksheet."], warnings: [], waterRate: null };

  const headers = new Map();
  const rateColumns = [];
  sheet.getRow(1).eachCell((cell, column) => {
    const name = String(cellValue(cell) ?? '').trim().toUpperCase();
    if (name === 'WRATE' || /^WATER[ _-]*RATE(?:$|[\s(/])/.test(name)) rateColumns.push(column);
    headers.set(name === 'CURRENT' ? 'PRESENT' : name === 'UNITS' ? 'UNIT' : name, column);
  });
  const required = ["UNIT", "PREVIOUS", "PRESENT"];
  const missingHeaders = required.filter((header) => !headers.has(header));
  if (missingHeaders.length) {
    return { valid: false, rows: [], errors: [`Missing required columns: ${missingHeaders.join(", ")}.`], warnings: [], waterRate: null };
  }

  const unitMap = new Map(units.map((unit) => [String(unit.unit_number).trim().toLowerCase(), unit]));
  const seen = new Set();
  const rows = [];
  const errors = [];
  const warnings = [];
  const waterRates = new Set();
  if (rateColumns.length > 1) errors.push("Keep only one water rate column in the workbook.");

  for (let rowNumber = 2; rowNumber <= sheet.actualRowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    const unitNumber = normalizeUnit(cellValue(row.getCell(headers.get("UNIT"))));
    const previousReading = numberValue(cellValue(row.getCell(headers.get("PREVIOUS"))));
    const currentReading = numberValue(cellValue(row.getCell(headers.get("PRESENT"))));
    if (!unitNumber && previousReading === null && currentReading === null) continue;

    const rowErrors = [];
    const rowWarnings = [];
    const unit = unitMap.get(unitNumber.toLowerCase());
    if (!unit) rowErrors.push("Unit does not exist in the database.");
    if (seen.has(unitNumber.toLowerCase())) rowErrors.push("Duplicate unit in spreadsheet.");
    seen.add(unitNumber.toLowerCase());
    if (previousReading === null || previousReading < 0) rowErrors.push("Previous reading must be a non-negative number.");
    if (currentReading === null || currentReading < 0) rowErrors.push("Present reading must be a non-negative number.");

    let waterRate = null;
    const rateCell = rateColumns.length === 1 ? row.getCell(rateColumns[0]) : null;
    if (rateCell?.value != null && String(rateCell.value).trim() !== "") {
      const value = cellValue(rateCell);
      const rate = typeof value === "number" || typeof value === "string" ? numberValue(value) : null;
      if (rate === null || rate <= 0 || rate >= 10_000_000_000 || rate !== Number(rate.toFixed(2))) {
        rowErrors.push("Water rate must be a positive number with up to two decimal places.");
      } else {
        waterRate = rate;
        waterRates.add(rate);
      }
    }

    const consumption = previousReading !== null && currentReading !== null ? currentReading - previousReading : null;
    if (consumption !== null && consumption < 0) rowWarnings.push("Present reading is lower than the previous reading and will be flagged.");

    rows.push({
      rowNumber,
      unitId: unit?.id ?? null,
      unitNumber,
      previousReading,
      currentReading,
      consumption,
      waterRate,
      errors: rowErrors,
      warnings: rowWarnings,
    });
  }

  const missingUnits = units
    .filter((unit) => !seen.has(String(unit.unit_number).trim().toLowerCase()))
    .map((unit) => unit.unit_number);
  if (missingUnits.length) errors.push(`Missing meter readings for units: ${missingUnits.join(", ")}.`);
  if (rows.length === 0) errors.push("The workbook does not contain any meter readings.");
  if (waterRates.size > 1) errors.push("Water rates differ across rows. Use one water rate for the entire month.");

  const rowErrorCount = rows.reduce((sum, row) => sum + row.errors.length, 0);
  return {
    valid: errors.length === 0 && rowErrorCount === 0,
    rows,
    errors,
    warnings,
    waterRate: waterRates.size === 1 ? [...waterRates][0] : null,
    summary: {
      rowCount: rows.length,
      unitCount: units.length,
      missingReadingCount: missingUnits.length,
      errorCount: errors.length + rowErrorCount,
      warningCount: warnings.length + rows.reduce((sum, row) => sum + row.warnings.length, 0),
    },
  };
}

// Workbooks without a rate reuse the existing month's rate, the most recent
// preceding rate, or the earliest later rate when importing older history.
async function historyWaterRate(client, periodStart, existing) {
  if (existing && Number(existing.waterRate) > 0) return Number(existing.waterRate);
  const result = await client.query(`SELECT water_rate_per_cubic_m AS rate FROM billing_periods
    WHERE water_rate_per_cubic_m > 0
    ORDER BY CASE WHEN period_start <= $1::date THEN 0 ELSE 1 END,
      CASE WHEN period_start <= $1::date THEN period_start END DESC,
      CASE WHEN period_start > $1::date THEN period_start END ASC, id DESC LIMIT 1`, [periodStart]);
  if (result.rows[0]) return Number(result.rows[0].rate);
  throw Object.assign(new Error('Set a water rate in Create Billing before importing analytics history.'), { status: 409 });
}

async function revalidateAnalyticsReadings(client) {
  const result = await client.query(
    `SELECT m.id, m.unit_id AS "unitId", p.period_start AS "periodStart", m.previous_reading AS "previousReading",
      m.current_reading AS "currentReading", m.validation_status AS "validationStatus", m.validation_notes AS "validationNotes"
     FROM meter_readings m
     JOIN billing_periods p ON p.id = m.billing_period_id
     WHERE p.period_type = 'HISTORICAL_ANALYTICS'
     ORDER BY m.unit_id, p.period_start`,
  );
  const priorByUnit = new Map();
  const updates = [];
  for (const row of result.rows) {
    const prior = priorByUnit.get(row.unitId);
    const quality = validateMeterReading(Number(row.previousReading), Number(row.currentReading), prior?.currentReading);
    if (prior && nextMonthStart(prior.periodStart) === row.periodStart &&
        Number(prior.currentReading) !== Number(row.previousReading)) {
      quality.status = 'FLAGGED';
      quality.notes.push('Opening reading does not match the previous imported month at the saved meter precision.');
    }
    const notes = quality.notes.join(' ') || null;
    if (row.validationStatus !== quality.status || (row.validationNotes || null) !== notes) {
      updates.push({ id: row.id, status: quality.status, notes });
    }
    priorByUnit.set(row.unitId, row);
  }
  for (let offset = 0; offset < updates.length; offset += 500) {
    await client.query(`UPDATE meter_readings m SET validation_status=v.status,validation_notes=v.notes
      FROM jsonb_to_recordset($1::jsonb) AS v(id bigint,status varchar,notes text) WHERE m.id=v.id`,
    [JSON.stringify(updates.slice(offset, offset + 500))]);
  }
}

async function deleteForecastsFrom(client, periodStart) {
  await client.query(
    `DELETE FROM billing_forecasts
     WHERE based_on_period_id IN (
       SELECT id FROM billing_periods WHERE period_start >= $1
         AND ($2::date IS NULL OR period_start >= $2::date)
     )`,
    [periodStart, forecastRebuildCutover()],
  );
}

async function nextForecastPeriodId(client, periodStart) {
  const result = await client.query(
    `SELECT id FROM billing_periods
     WHERE period_start >= $1
     ORDER BY period_start LIMIT 1`,
    [periodStart],
  );
  return result.rows[0]?.id ?? null;
}

async function verifyLiveBillingReadings(client, billingPeriodId, readings) {
  const result = await client.query(
    `SELECT unit_id AS "unitId", previous_reading AS "previousReading", current_reading AS "currentReading"
     FROM meter_readings WHERE billing_period_id = $1`,
    [billingPeriodId],
  );
  const submittedByUnit = new Map(readings.map((reading) => [Number(reading.unitId), reading]));
  if (result.rowCount !== submittedByUnit.size) return "The workbook does not contain the same number of saved billing readings.";

  for (const saved of result.rows) {
    const imported = submittedByUnit.get(Number(saved.unitId));
    if (!imported
      || Math.abs(Number(saved.previousReading) - Number(imported.previousReading)) > 0.001
      || Math.abs(Number(saved.currentReading) - Number(imported.currentReading)) > 0.001) {
      return "The workbook readings do not match the saved billing data.";
    }
  }
  return null;
}

function lockHistoryImports(client) {
  return client.query("SELECT pg_advisory_xact_lock(hashtextextended('analytics-history-imports', 0))");
}

async function findMeterContinuityErrors(client, periodStart, readings) {
  if (!readings.length) return [];
  // Compare the workbook at the same three-decimal precision as saved meter readings.
  const result = await client.query(
    `SELECT u.unit_number AS "unitNumber", u.id AS "unitId",
       TO_CHAR(p.period_start, 'FMMonth YYYY') AS "savedMonth",
       p.period_start < $1::date AS "isPreviousMonth",
       CASE WHEN p.period_start < $1::date THEN ROUND(r."previousReading", 3)
         ELSE ROUND(r."currentReading", 3) END AS "workbookReading",
       CASE WHEN p.period_start < $1::date THEN m.current_reading
         ELSE m.previous_reading END AS "savedReading"
     FROM billing_periods p
     JOIN meter_readings m ON m.billing_period_id = p.id
     JOIN units u ON u.id = m.unit_id
     JOIN jsonb_to_recordset($2::jsonb) AS r("unitId" bigint, "previousReading" numeric, "currentReading" numeric)
       ON r."unitId" = m.unit_id
     WHERE p.period_type = 'HISTORICAL_ANALYTICS'
       AND p.period_start IN ($1::date - INTERVAL '1 month', $1::date + INTERVAL '1 month')
       AND CASE WHEN p.period_start < $1::date THEN ROUND(r."previousReading", 3) <> m.current_reading
         ELSE ROUND(r."currentReading", 3) <> m.previous_reading END
     ORDER BY p.period_start, u.unit_number`,
    [periodStart, JSON.stringify(readings)],
  );
  return result.rows.map(row => {
    const [workbookColumn, savedColumn] = row.isPreviousMonth ? ["PREVIOUS", "CURRENT"] : ["CURRENT", "PREVIOUS"];
    return {
      unitId: String(row.unitId),
      unitNumber: row.unitNumber,
      message: `${workbookColumn} is ${Number(row.workbookReading)} m³. It must match the saved ${savedColumn} of ${Number(row.savedReading)} m³ for ${row.savedMonth}.`,
    };
  });
}

router.use(requireAuth);
router.use(allowRoles("SUPER_ADMIN"));

router.get("/", async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT p.id, p.period_start AS "periodStart", p.period_end AS "periodEnd",
        p.water_rate_per_cubic_m AS "waterRatePerCubicM", p.readings_visible_at AS "readingsVisibleAt",
        p.import_workbook_name AS "originalFilename",
        COUNT(DISTINCT m.id)::int AS "readingCount",
        COUNT(DISTINCT m.id) FILTER (WHERE m.validation_status = 'FLAGGED')::int AS "flaggedCount",
        MAX(f.forecast_for_month) AS "forecastForMonth",
        COUNT(DISTINCT f.id) FILTER (WHERE f.forecast_status = 'READY')::int AS "readyForecastCount"
       FROM billing_periods p
       LEFT JOIN meter_readings m ON m.billing_period_id = p.id
       LEFT JOIN billing_forecasts f ON f.based_on_period_id = p.id
       WHERE p.period_type = 'HISTORICAL_ANALYTICS'
       GROUP BY p.id
       ORDER BY p.period_start DESC`,
    );
    return res.json({ imports: result.rows.map((row) => ({ ...row, periodMonth: monthFromDate(row.periodStart) })) });
  } catch (error) { return next(error); }
});

router.get("/:periodMonth/workbook", async (req, res, next) => {
  const parsed = monthSchema.safeParse(req.params.periodMonth);
  if (!parsed.success) return res.status(400).json({ message: "Use YYYY-MM format." });
  try {
    const { periodStart } = periodDates(parsed.data);
    const result = await pool.query(
      `SELECT p.id, p.import_workbook_name AS "originalFilename", p.import_workbook_data AS "workbookData"
       FROM billing_periods p
       WHERE p.period_start = $1 AND p.period_type = 'HISTORICAL_ANALYTICS'`, [periodStart],
    );
    const period = result.rows[0];
    if (!period) return res.status(404).json({ message: "Imported analytics month not found." });
    let buffer = period.workbookData;
    if (!buffer) {
      const readings = await pool.query(
        `SELECT u.unit_number AS "unitNumber", m.previous_reading AS "previousReading", m.current_reading AS "currentReading",
          m.current_reading - m.previous_reading AS consumption, p.water_rate_per_cubic_m AS "waterRate",
          ROUND((m.current_reading - m.previous_reading) * p.water_rate_per_cubic_m, 2) AS "waterCharge",
          m.validation_status AS "validationStatus", m.validation_notes AS "validationNotes"
         FROM meter_readings m JOIN units u ON u.id = m.unit_id JOIN billing_periods p ON p.id = m.billing_period_id
         WHERE p.id = $1 ORDER BY u.unit_number`, [period.id],
      );
      buffer = await exportAnalyticsWorkbook(parsed.data, readings.rows);
    }
    res.set('Cache-Control', 'private, no-store');
    res.type(workbookMimeType);
    res.attachment(workbookFilename(period.originalFilename, parsed.data));
    return res.send(buffer);
  } catch (error) { return next(error); }
});

router.post("/preview", upload.single("file"), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ message: "Select an .xlsx file." });
    const parsedMonth = monthSchema.safeParse(req.body.periodMonth);
    if (!parsedMonth.success) return res.status(400).json({ message: "Select a valid month." });
    const { periodStart } = periodDates(parsedMonth.data);
    const existing = await pool.query(`SELECT period_type AS "periodType" FROM billing_periods
      WHERE DATE_TRUNC('month', period_start) = $1::date
      ORDER BY CASE WHEN period_type = 'LIVE_BILLING' THEN 0 ELSE 1 END, period_start DESC LIMIT 1`, [periodStart]);
    const unitsResult = await pool.query("SELECT id, unit_number FROM units ORDER BY unit_number");
    const preview = await parseWorkbook(req.file.buffer, unitsResult.rows);
    const comparableRows = preview.rows.filter(row => !row.errors.length);
    const continuityErrors = await findMeterContinuityErrors(pool, periodStart, comparableRows);
    const continuityUnits = new Set(continuityErrors.map(row => row.unitId));
    const usesExistingLiveBilling = existing.rows[0]?.periodType === "LIVE_BILLING";
    const blocksImport = usesExistingLiveBilling
      ? continuityUnits.size > 0
      : continuityUnits.size > MAX_CONTINUITY_WARNING_UNITS;
    const rowsByUnit = new Map(comparableRows.map(row => [String(row.unitId), row]));
    for (const { unitId, message } of continuityErrors) {
      rowsByUnit.get(unitId)[blocksImport ? 'errors' : 'warnings'].push(message);
    }
    return res.json({
      periodMonth: parsedMonth.data,
      usesExistingLiveBilling,
      ...preview,
      valid: preview.valid && !blocksImport,
      summary: {
        rowCount: preview.summary?.rowCount || 0,
        unitCount: preview.summary?.unitCount || unitsResult.rowCount,
        missingReadingCount: preview.summary?.missingReadingCount || 0,
        flaggedCount: preview.rows.filter((row) => row.currentReading !== null && row.previousReading !== null && row.currentReading < row.previousReading).length,
        errorCount: (preview.summary?.errorCount ?? preview.errors.length) + (blocksImport ? continuityErrors.length : 0),
        continuityErrorCount: blocksImport ? continuityUnits.size : 0,
        continuityWarningCount: blocksImport ? 0 : continuityUnits.size,
        warningCount: (preview.summary?.warningCount ?? preview.warnings.length) + (blocksImport ? 0 : continuityErrors.length),
      },
    });
  } catch (error) { return next(error); }
});

router.post("/", upload.single("file"), async (req, res, next) => {
  let client;
  try {
    let payload = req.body;
    if (req.file) {
      const selectedMonth = monthSchema.safeParse(req.body.periodMonth);
      if (!selectedMonth.success) return res.status(400).json({ message: 'Select a valid month.' });
      const units = await pool.query("SELECT id, unit_number FROM units ORDER BY unit_number");
      const preview = await parseWorkbook(req.file.buffer, units.rows);
      if (!preview.valid) return res.status(400).json({ message: preview.errors[0] || preview.rows.flatMap(row => row.errors)[0] || "The workbook contains invalid readings." });
      // Read both the rate and readings from the confirmed workbook on the server.
      payload = { periodMonth: selectedMonth.data, waterRatePerCubicM: preview.waterRate ?? undefined,
        readings: preview.rows.map(({ unitId, previousReading, currentReading }) => ({ unitId, previousReading, currentReading })) };
    }
    const parsed = importSchema.safeParse(payload);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message || "Invalid import payload." });
    const body = parsed.data;
    const { periodStart, periodEnd } = periodDates(body.periodMonth);
    client = await pool.connect();
    await client.query("BEGIN");
    await lockHistoryImports(client);

    const existing = await client.query(
      `SELECT id, period_type AS "periodType", water_rate_per_cubic_m AS "waterRate" FROM billing_periods
       WHERE DATE_TRUNC('month', period_start) = $1::date
       ORDER BY CASE WHEN period_type = 'LIVE_BILLING' THEN 0 ELSE 1 END, period_start DESC LIMIT 1 FOR UPDATE`,
      [periodStart],
    );

    const unitsResult = await client.query("SELECT id FROM units ORDER BY id");
    const expected = new Set(unitsResult.rows.map((unit) => Number(unit.id)));
    const submitted = new Set(body.readings.map((row) => Number(row.unitId)));
    if (submitted.size !== body.readings.length || submitted.size !== expected.size || [...submitted].some((id) => !expected.has(id))) {
      await client.query("ROLLBACK");
      return res.status(400).json({ message: "Submit one reading for every valid unit only." });
    }

    const continuityErrors = await findMeterContinuityErrors(client, periodStart, body.readings);
    const continuityUnitCount = new Set(continuityErrors.map(row => row.unitId)).size;
    const [mismatch] = continuityErrors;
    const usesExistingLiveBilling = existing.rows[0]?.periodType === "LIVE_BILLING";
    if (mismatch && (usesExistingLiveBilling || continuityUnitCount > MAX_CONTINUITY_WARNING_UNITS)) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        code: "METER_CONTINUITY_MISMATCH",
        message: `${continuityUnitCount} affected unit(s). Unit ${mismatch.unitNumber}. ${mismatch.message} Correct the workbook and preview it again.`,
      });
    }

    if (body.waterRatePerCubicM === undefined) body.waterRatePerCubicM = await historyWaterRate(client, periodStart, existing.rows[0]);

    const beforeReadings = existing.rows[0] ? await auditReadings(client, [existing.rows[0].id]) : [];
    if (usesExistingLiveBilling) {
      const livePeriod = existing.rows[0];
      if (Math.abs(Number(livePeriod.waterRate) - Number(body.waterRatePerCubicM)) > 0.001) {
        await client.query("ROLLBACK");
        return res.status(409).json({ message: "The workbook water rate does not match the saved live billing batch." });
      }
      const liveMismatch = await verifyLiveBillingReadings(client, livePeriod.id, body.readings);
      if (liveMismatch) {
        await client.query("ROLLBACK");
        return res.status(409).json({ message: `${liveMismatch} Update the billing batch instead.` });
      }
      await regenerateForecastsFromPeriod(client, livePeriod.id);
      await regeneratePrescriptiveRecommendations(client);
      await writeAuditLog({ client, actorUserId: req.user.id, entityName: "BILLING_PERIOD", entityId: livePeriod.id, action: "REFRESH_FORECASTS", newValues: { periodMonth: body.periodMonth, forecastsRefreshed: true, recommendationsRefreshed: true, verifiedReadingCount: body.readings.length } });
      await client.query("COMMIT");
      queueForecastWeather(pool);
      return res.json({
        message: `Verified the saved ${body.periodMonth} billing readings and refreshed predictions.`,
        reusedLiveBilling: true,
      });
    }

    await deleteForecastsFrom(client, periodStart);

    let periodId = existing.rows[0]?.id;
    if (periodId) {
      await client.query(
        `UPDATE billing_periods
         SET period_end = $2, due_date = $2, water_rate_per_cubic_m = $3,
           association_dues_rate_per_sqm = 0, status = 'CLOSED',
           created_by = $4, readings_visible_at = NOW()
         WHERE id = $1`,
        [periodId, periodEnd, body.waterRatePerCubicM, req.user.id],
      );
      await client.query("DELETE FROM meter_readings WHERE billing_period_id = $1", [periodId]);
    } else {
      const inserted = await client.query(
        `INSERT INTO billing_periods
          (period_start, period_end, due_date, water_rate_per_cubic_m,
           association_dues_rate_per_sqm, status, created_by, period_type, readings_visible_at)
         VALUES ($1, $2, $2, $3, 0, 'CLOSED', $4, 'HISTORICAL_ANALYTICS', NOW())
         RETURNING id`,
        [periodStart, periodEnd, body.waterRatePerCubicM, req.user.id],
      );
      periodId = inserted.rows[0].id;
    }

    const importedReadings = body.readings.map(row => {
      const localQuality = validateMeterReading(row.previousReading, row.currentReading);
      return { unit_id: row.unitId, previous_reading: row.previousReading, current_reading: row.currentReading,
        validation_status: localQuality.status, validation_notes: localQuality.notes.join(' ') || null };
    });
    await client.query(`INSERT INTO meter_readings
      (unit_id,billing_period_id,recorded_by,previous_reading,current_reading,validation_status,validation_notes)
      SELECT r.unit_id,$1,$2,r.previous_reading,r.current_reading,r.validation_status,r.validation_notes
      FROM jsonb_to_recordset($3::jsonb) AS r(unit_id bigint,previous_reading numeric,current_reading numeric,validation_status varchar,validation_notes text)`,
    [periodId, req.user.id, JSON.stringify(importedReadings)]);

    // JSON-only replacements clear the old original so its download reflects the new readings.
    await client.query(
      `UPDATE billing_periods
       SET import_workbook_name = $2, import_workbook_data = $3, import_workbook_uploaded_by = $4,
           import_workbook_uploaded_at = CASE WHEN $3::bytea IS NOT NULL THEN NOW() END
       WHERE id = $1`,
      [periodId, req.file ? workbookFilename(req.file.originalname, body.periodMonth) : null,
        req.file?.buffer ?? null, req.file ? req.user.id : null],
    );
    await revalidateAnalyticsReadings(client);
    await regenerateForecastsFromPeriod(client, periodId);
    await regeneratePrescriptiveRecommendations(client);
    await writeAuditLog({ client, actorUserId: req.user.id, entityName: "ANALYTICS_IMPORT", entityId: periodId, action: existing.rows[0] ? "REPLACE_IMPORT" : "IMPORT",
      oldValues: existing.rows[0] ? { periodMonth: body.periodMonth, waterRate: existing.rows[0].waterRate, readingCount: beforeReadings.length } : null,
      newValues: { periodMonth: body.periodMonth, periodStart, periodEnd, waterRate: body.waterRatePerCubicM, readingCount: body.readings.length, originalFilename: req.file?.originalname, forecastsRefreshed: true, recommendationsRefreshed: true },
      context: { affectedRecords: changedAuditRecords(beforeReadings, await auditReadings(client, [periodId])) } });
    await client.query("COMMIT");
    queueForecastWeather(pool);
    return res.status(201).json({ message: `Imported ${body.readings.length} readings for ${body.periodMonth} and updated predictions.` });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    return next(error);
  } finally { client?.release(); }
});

router.delete("/:periodMonth", async (req, res, next) => {
  const parsedMonth = monthSchema.safeParse(req.params.periodMonth);
  if (!parsedMonth.success) return res.status(400).json({ message: "Use YYYY-MM format." });

  let client;
  try {
    const { periodStart } = periodDates(parsedMonth.data);
    client = await pool.connect();
    await client.query("BEGIN");
    await lockHistoryImports(client);
    const period = await client.query(
      "SELECT id FROM billing_periods WHERE period_start = $1 AND period_type = 'HISTORICAL_ANALYTICS' FOR UPDATE",
      [periodStart],
    );
    if (!period.rows[0]) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "Imported analytics month not found." });
    }
    const removedReadings = await auditReadings(client, [period.rows[0].id]);
    await writeAuditLog({ client, actorUserId: req.user.id, entityName: "ANALYTICS_IMPORT", entityId: period.rows[0].id, action: "DELETE", oldValues: { ...periodDates(parsedMonth.data), periodMonth: parsedMonth.data, readingCount: removedReadings.length }, context: { affectedRecords: changedAuditRecords(removedReadings, []) } });
    await deleteForecastsFrom(client, periodStart);
    await client.query("DELETE FROM meter_readings WHERE billing_period_id = $1", [period.rows[0].id]);
    await client.query("DELETE FROM billing_periods WHERE id = $1", [period.rows[0].id]);
    await revalidateAnalyticsReadings(client);
    const nextPeriodId = await nextForecastPeriodId(client, periodStart);
    if (nextPeriodId) await regenerateForecastsFromPeriod(client, nextPeriodId);
    await regeneratePrescriptiveRecommendations(client);
    await client.query("COMMIT");
    return res.json({ message: `Removed imported analytics data for ${parsedMonth.data}.` });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    return next(error);
  } finally { client?.release(); }
});

router.delete("/", validateBody(clearImportsSchema), async (req, res, next) => {
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await lockHistoryImports(client);
    const actor = await client.query("SELECT password_hash AS \"passwordHash\" FROM users WHERE id = $1 FOR UPDATE", [req.user.id]);
    const passwordMatches = actor.rows[0] && await verifyPassword(req.validatedBody.currentPassword, actor.rows[0].passwordHash);
    if (!passwordMatches) {
      await client.query("ROLLBACK");
      return res.status(403).json({ message: "Your current password is incorrect. Imported analytics history was not changed." });
    }
    const periods = await client.query("SELECT id FROM billing_periods WHERE period_type = 'HISTORICAL_ANALYTICS' FOR UPDATE");
    const ids = periods.rows.map((period) => period.id);
    if (ids.length) {
      const removedReadings = await auditReadings(client, ids);
      const removedPeriods = (await client.query('SELECT id, period_start AS "periodStart", period_end AS "periodEnd" FROM billing_periods WHERE id=ANY($1::bigint[])', [ids])).rows;
      await writeAuditLog({ client, actorUserId: req.user.id, entityName: "ANALYTICS_IMPORT", action: "CLEAR_IMPORTS", oldValues: { periods: removedPeriods, periodCount: ids.length, readingCount: removedReadings.length }, context: { target: { label: "All imported analytics history" }, affectedRecords: changedAuditRecords(removedReadings, []) } });
    }
    if (ids.length) {
      await client.query("DELETE FROM billing_forecasts WHERE based_on_period_id = ANY($1::bigint[])", [ids]);
      await client.query("DELETE FROM meter_readings WHERE billing_period_id = ANY($1::bigint[])", [ids]);
      await client.query("DELETE FROM billing_periods WHERE id = ANY($1::bigint[])", [ids]);
    }
    const firstLivePeriod = await client.query(
      "SELECT id FROM billing_periods WHERE period_type = 'LIVE_BILLING' ORDER BY period_start LIMIT 1",
    );
    if (firstLivePeriod.rows[0]) await regenerateForecastsFromPeriod(client, firstLivePeriod.rows[0].id);
    await regeneratePrescriptiveRecommendations(client);
    await client.query("COMMIT");
    return res.json({ message: "Cleared imported analytics history." });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    return next(error);
  } finally { client?.release(); }
});

export default router;
