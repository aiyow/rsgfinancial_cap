import cron from 'node-cron';
import { reevaluateLatestForecast } from './analytics.js';
import { supportsFactorEvaluation } from './forecastMonitoring.js';
import { syncForecastWeather, weatherConfig } from './forecastWeather.js';

let queued = false;

export function queueForecastWeather(pool) {
  if (!weatherConfig().enabled || queued) return;
  queued = true;
  setImmediate(async () => {
    try {
      await syncForecastWeather(pool);
    } catch {
      console.warn('Could not start the Open-Meteo sync. The next scheduled run will retry.');
    } finally {
      queued = false;
    }
  });
}

export function startForecastMaintenance(pool) {
  const run = async () => {
    try {
      if (!await supportsFactorEvaluation(pool)) return;
      if (weatherConfig().enabled) await syncForecastWeather(pool);
      await reevaluateLatestForecast(pool);
    } catch (error) {
      console.warn('Forecast maintenance failed:', error.message);
    }
  };
  queueForecastWeather(pool);
  return cron.schedule('15 2 * * *', run, { timezone: 'Asia/Manila', noOverlap: true });
}

