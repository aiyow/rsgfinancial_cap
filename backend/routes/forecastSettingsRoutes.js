import express from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { requireAuth, allowRoles } from '../middleware/authMiddleware.js';
import { validateBody } from '../middleware/validate.js';
import { writeAuditLog } from '../services/audit.js';
import { isBillingDate } from '../services/billing.js';
import { calendarAsOf, describeCalendarEntry, isPublishedAcademicBreak, loadCalendar, removeCalendarEvent, saveCalendarEvent } from '../services/forecastCalendar.js';
import { loadMonthlyWeatherHistory, loadWeatherStatus, syncForecastWeather, weatherConfig } from '../services/forecastWeather.js';

const router = express.Router();
const calendarId = /^\d{1,18}$/;
const calendarDate = z.string().refine(isBillingDate, 'Enter a valid calendar date.');
const eventSchema = z.object({
  id: z.string().refine(id => calendarId.test(id) || isPublishedAcademicBreak(id), 'Select an existing calendar entry.').optional(),
  date: calendarDate,
  name: z.string().trim().min(1).max(120),
  type: z.enum(['holiday', 'long_weekend', 'school_break']),
  endDate: calendarDate.optional(),
  sourceUrl: z.string().trim().max(500).url().refine(url => url.startsWith('https://'), 'Use an HTTPS source link.').optional(),
}).strict().refine(entry => !entry.endDate || entry.endDate >= entry.date,
  { path: ['endDate'], message: 'The end date must be on or after the start date.' });

router.use(requireAuth, allowRoles('SUPER_ADMIN', 'ADMIN'));
router.get('/', async (_req, res, next) => {
  try {
    const config = weatherConfig();
    const [weather, calendar] = await Promise.all([loadWeatherStatus(pool, config), loadCalendar(pool)]);
    const monthlyHistory = weather.available ? await loadMonthlyWeatherHistory(pool, config) : [];
    const entries = calendarAsOf(calendar.events, Infinity).map(describeCalendarEntry);
    res.json({ weather: { ...weather, monthlyHistory }, calendar: { supported: calendar.supported,
      rangeSupported: calendar.rangeSupported, deletionSupported: calendar.deletionSupported,
      years: calendar.years, entries } });
  } catch (error) {
    next(error);
  }
});

router.post('/weather/refresh', async (req, res, next) => {
  try {
    if (!weatherConfig().enabled) return res.status(409).json({ message: 'Configure forecast weather access on the server first.' });
    await writeAuditLog({ client: pool, actorUserId: req.user.id, entityName: 'ANALYTICS',
      action: 'REQUEST_WEATHER_SYNC' });
    void syncForecastWeather(pool).catch(() => console.warn('Could not start the weather sync.'));
    return res.status(202).json({ message: 'Weather sync requested. Check the status shortly.' });
  } catch (error) {
    return next(error);
  }
});

async function changeCalendar(res, next, work) {
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { status = 200, body } = await work(client);
    await client.query(status < 400 ? 'COMMIT' : 'ROLLBACK');
    return res.status(status).json(body);
  } catch (error) {
    await client?.query('ROLLBACK').catch(() => {});
    return next(error);
  } finally {
    client?.release();
  }
}

const staleEntry = { status: 409, body: { message: 'This calendar entry changed. Reload the calendar and try again.' } };

router.post('/calendar', validateBody(eventSchema), (req, res, next) =>
  changeCalendar(res, next, async client => {
    const entry = await saveCalendarEvent(client, req.validatedBody, req.user.id);
    if (!entry) return { status: 404, body: { message: 'This calendar entry cannot be edited.' } };
    if (entry.stale) return staleEntry;
    if (entry.migrationRequired) return { status: 409, body: { message: 'Apply the calendar range migration to save these changes.' } };
    if (entry.invalidPublishedType) return { status: 400, body: { message: 'A published PUP vacation must stay in Academic breaks.' } };
    await writeAuditLog({ client, actorUserId: req.user.id, entityName: 'ANALYTICS',
      action: 'SAVE_FORECAST_CALENDAR_EVENT', newValues: entry });
    return { body: { entry: describeCalendarEntry(entry) } };
  }));

router.delete('/calendar/:id', (req, res, next) => {
  if (!calendarId.test(req.params.id)) return res.status(400).json({ message: 'Select a saved staff calendar entry.' });
  return changeCalendar(res, next, async client => {
    const result = await removeCalendarEvent(client, req.params.id, req.user.id);
    if (!result) return { status: 404, body: { message: 'This calendar entry cannot be deleted.' } };
    if (result.stale) return staleEntry;
    if (result.migrationRequired) return { status: 409, body: { message: 'Apply the calendar removal migration to enable deletion.' } };
    if (result.removal) {
      await writeAuditLog({ client, actorUserId: req.user.id, entityName: 'ANALYTICS',
        action: result.entry ? 'RESET_PUBLISHED_FORECAST_CALENDAR_EVENT' : 'DELETE_FORECAST_CALENDAR_EVENT',
        newValues: result.removal });
    }
    return { body: { key: result.key, entry: result.entry } };
  });
});

export default router;

