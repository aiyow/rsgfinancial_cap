import express from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { requireAuth, allowRoles } from '../middleware/authMiddleware.js';
import { validateBody } from '../middleware/validate.js';
import { writeAuditLog } from '../services/audit.js';
import { isBillingDate } from '../services/billing.js';
import { calendarAsOf, loadCalendar, saveCalendarEvent } from '../services/forecastCalendar.js';
import { loadWeatherStatus, syncForecastWeather, weatherConfig } from '../services/forecastWeather.js';

const router = express.Router();
const eventSchema = z.object({
  id: z.string().regex(/^\d{1,18}$/).optional(),
  date: z.string().refine(isBillingDate, 'Enter a valid calendar date.'),
  name: z.string().trim().min(1).max(120),
  type: z.enum(['holiday', 'long_weekend', 'school_break']),
}).strict();

router.use(requireAuth, allowRoles('SUPER_ADMIN', 'ADMIN'));
router.get('/', async (_req, res, next) => {
  try {
    const [weather, calendar] = await Promise.all([loadWeatherStatus(pool), loadCalendar(pool)]);
    const entries = calendarAsOf(calendar.events, Infinity)
      .map(entry => ({ ...entry, editable: entry.source.startsWith('Staff (') }));
    res.json({ weather, calendar: { supported: calendar.supported, years: calendar.years, entries } });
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

router.post('/calendar', validateBody(eventSchema), async (req, res, next) => {
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const entry = await saveCalendarEvent(client, req.validatedBody, req.user.id);
    if (!entry) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'This calendar entry cannot be edited.' });
    }
    await writeAuditLog({ client, actorUserId: req.user.id, entityName: 'ANALYTICS',
      action: 'SAVE_FORECAST_CALENDAR_EVENT', newValues: entry });
    await client.query('COMMIT');
    return res.json({ entry });
  } catch (error) {
    await client?.query('ROLLBACK').catch(() => {});
    return next(error);
  } finally {
    client?.release();
  }
});

export default router;

