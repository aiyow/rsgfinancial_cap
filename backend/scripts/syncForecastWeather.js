import pool from '../config/db.js';
import { syncForecastWeather } from '../services/forecastWeather.js';

try {
  const result = await syncForecastWeather(pool);
  console.log(result);
  if (result.error || result.skipped || result.running) process.exitCode = 1;
} finally {
  await pool.end();
}

