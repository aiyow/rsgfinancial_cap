import { useEffect, useRef, useState } from 'react'
import { apiRequest } from '../services/api'
import { formatOccupancyDate } from '../utils/occupancyHistory'
import { Panel } from './DashboardLayout'

const labels = {
  existing: 'Existing Ridge policy', approved_artifact: 'Approved Ridge artifact', baseline: 'Lag 1, 3-cycle mean, and area',
  occupancy: 'Baseline + verified occupancy', move_in: 'Baseline + verified move-in', calendar: 'Baseline + calendar',
  academic_break: 'Baseline + academic vacation',
  weather: 'Baseline + weather', lag_2: 'Baseline + lag 2', lag_12: 'Baseline + lag 12',
  all: 'Baseline + combined factors', water_activity: 'Baseline + recent water activity',
  estimated_headcount: 'Baseline + estimated headcount',
  occupancy_with_estimates: 'Occupancy and headcount with water-use estimates',
  tenure_with_estimates: 'Move-in history or water-use streak',
  annual_with_estimates: 'Annual usage or recent median',
  break_with_estimates: 'Academic vacation or holiday calendar',
  combined_with_estimates: 'Combined factors with estimates',
  log_recent_patterns: 'Log-scale Ridge with recent usage patterns',
  last_month: 'Last month', three_month_average: 'Three-month average',
}
const number = value => Number.isFinite(value) ? value.toFixed(3) : '—'
const pct = value => Number.isFinite(value) ? (value * 100).toFixed(1) + '%' : '—'
const wape = value => Number.isFinite(value) ? value.toFixed(2) + '%' : '—'
const inputLabels = { lag_1: 'Last cycle usage', mean_3: 'Three-cycle mean', lag_2: 'Two cycles ago', lag_12: 'Same cycle last year',
  area: 'Billable area', days_in_cycle: 'Cycle days', holiday_days: 'Holiday days', occupied_ratio: 'Occupied share',
  avg_headcount: 'Average headcount', headcount_known: 'Known headcount', months_since_move_in: 'Months since move-in',
  move_in_known: 'Known move-in date', avg_temp_c: 'Climatology temperature', total_rain_mm: 'Climatology precipitation',
  month_sin: 'Closing month sine', month_cos: 'Closing month cosine', recent_water_activity: 'Recent water activity',
  estimated_headcount: 'Water-based headcount equivalent',
  academic_break_days: 'Academic vacation days', occupied_fraction: 'Occupied share',
  average_residents: 'Average headcount', cycle_days: 'Billing cycle days',
  occupancy_input: 'Occupied share or water activity', occupancy_verified: 'Verified share (1 = yes)',
  headcount_input: 'Headcount or water-use equivalent', headcount_verified: 'Verified headcount (1 = yes)',
  tenure_input: 'Months since move-in or active cycles', tenure_verified: 'Verified move-in interval (1 = yes)',
  annual_input: 'Annual usage or recent median', annual_observed: 'Annual reading available (1 = yes)',
  break_input: 'Vacation days or known holidays', break_known: 'Academic calendar available (1 = yes)',
  weighted_usage: 'Recency-weighted usage', window_mean: 'Mean over available history',
  recent_median: 'Recent median usage', cycle_adjusted_usage: 'Cycle-adjusted recent usage',
}
const nameOf = value => inputLabels[value] ?? String(value).replaceAll('_', ' ')
const estimateFor = {
  occupancy: 'occupancy_with_estimates', move_in: 'tenure_with_estimates',
  lag_12: 'annual_with_estimates', academic_break: 'break_with_estimates', all: 'combined_with_estimates',
}

function comparisonsWithEstimates(rows) {
  const byId = new Map(rows.map(row => [row.id, row]))
  const paired = new Set(Object.entries(estimateFor).filter(([id]) => byId.has(id)).map(([, id]) => id))
  return rows.filter(row => !paired.has(row.id)).flatMap(row => {
    const estimate = byId.get(estimateFor[row.id])
    return estimate ? [row, estimate] : [row]
  })
}
const cell = 'whitespace-nowrap px-3 py-2 text-right tabular-nums'
const button = 'rounded-lg border border-emerald-600 px-3 py-2 text-sm font-bold text-emerald-800 hover:bg-emerald-50 disabled:opacity-50'

export function ForecastExplanation({ details, unitNumber }) {
  const dialog = useRef(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal()
  }, [open])
  if (!details) return null
  return (
    <>
      <button type="button" className={button + ' mt-2 text-xs'} onClick={() => setOpen(true)}>Why this forecast?</button>
      {open && <dialog ref={dialog} onClose={() => setOpen(false)} aria-label={'Forecast explanation for Unit ' + unitNumber}
        className="fixed inset-y-0 right-0 left-auto m-0 h-full max-h-full w-full max-w-xl overflow-y-auto border-l border-[var(--border)] bg-white p-5 text-[var(--ink)] shadow-xl backdrop:bg-slate-950/40">
        <div className="flex items-center justify-between gap-3"><h2 className="text-lg font-bold">Forecast explanation · Unit {unitNumber}</h2><button type="button" className={button} onClick={() => dialog.current.close()}>Close</button></div>
        <p className="mt-3 text-sm text-[var(--muted)]">{details.logScale
          ? 'Inputs are log-transformed before standardization. The intercept and contributions are summed on the log scale, then converted back to cubic meters.'
          : 'The intercept starts the estimate. Each input contributes its standardized value multiplied by its coefficient.'}</p>
        {details.fallback && <p className="mt-3 rounded-lg bg-[var(--app-bg)] px-3 py-2 text-sm">
          This unit used a simpler Ridge model.
          {details.missingPreferredInputs?.length > 0 && <> Missing inputs for the preferred model include {details.missingPreferredInputs.map(nameOf).join(', ')}.</>}
        </p>}
        <dl className="my-3 grid grid-cols-2 gap-2 text-sm">
          <div><dt>Feature-set version</dt><dd className="break-all font-semibold">{details.version}</dd></div>
          <div><dt>Alpha</dt><dd className="font-semibold">{details.alpha ?? '—'}</dd></div>
          <div><dt>Training rows</dt><dd className="font-semibold">{details.trainingRows ?? '—'}</dd></div>
          <div><dt>Trained on</dt><dd className="font-semibold">{formatOccupancyDate(details.trainedAt)}</dd></div>
          <div><dt>Intercept</dt><dd className="font-semibold">{number(details.intercept)}</dd></div>
          {details.multiplier !== 1 && <div><dt>Daily rate multiplier</dt><dd className="font-semibold">{details.multiplier} days</dd></div>}
        </dl>
        <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
          <table className="w-full min-w-[27rem] text-left text-sm">
            <thead className="bg-[var(--app-bg)]"><tr><th className="px-3 py-2" scope="col">Input used</th>{['Value', 'Standardized', 'Coefficient', 'Contribution'].map(title => <th key={title} className={cell} scope="col">{title}</th>)}</tr></thead>
            <tbody className="divide-y divide-[var(--border)]">{details.contributions.map((term, index) => <tr key={term.name + '-' + index}>
              <th className="px-3 py-2" scope="row">{nameOf(term.name)}</th><td className={cell}>{number(term.value)}</td>
              <td className={cell}>{number(term.standardized)}</td><td className={cell}>{number(term.coefficient)}</td><td className={cell}>{number(term.contribution)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </dialog>}
    </>
  )
}

export default function ForecastMonitoring({ monitoring, token, onEvaluated }) {
  const [notice, setNotice] = useState(null)
  const [busy, setBusy] = useState(false)
  const report = monitoring.latest?.report
  const quality = monitoring.quality
  const hasHeadcountComparison = report?.comparisons.some(row => row.id === 'estimated_headcount')
  const hasAcademicComparison = report?.comparisons.some(row => row.id === 'academic_break')

  async function evaluate() {
    setBusy(true)
    setNotice(null)
    try {
      const result = await apiRequest('/api/analytics/factor-comparison/evaluate', { token, method: 'POST' })
      setNotice({ text: result.message })
      await onEvaluated()
    } catch (error) {
      setNotice({ error: true, text: error.message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-5">
      <Panel title="Factor comparison" description="Rolling validation compares each candidate with the active policy on the same eligible forecasts.">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3 text-sm">
          <div>{report ? <><strong>{labels[report.active.id]}</strong> is active · Evaluated {formatOccupancyDate(monitoring.latest.evaluatedAt)}</> : 'No factor evaluation is available yet.'}</div>
          <button type="button" onClick={evaluate} disabled={busy} className={button}>{busy ? 'Evaluating…' : 'Evaluate factors'}</button>
        </div>
        {notice && <p role={notice.error ? 'alert' : 'status'} className={'mb-2 text-sm ' + (notice.error ? 'text-red-700' : 'text-emerald-800')}>{notice.text}</p>}
        {report && (
          <>
            <div className="mb-4 rounded-lg bg-[var(--app-bg)] p-3 text-sm">
              {report.active.fields?.length > 0 && <p className="mb-1">
                <strong>Preferred inputs</strong> · {[...new Set(report.active.fields)].map(nameOf).join(', ')}
              </p>}
              <p className="text-[var(--muted)]">
                Candidate rows show backtest results. A unit can use a simpler Ridge model if required inputs are missing. Open <strong>Why this forecast?</strong> to see the inputs used for that unit.
              </p>
              <p className="mt-1 text-[var(--muted)]">
                Adoption requires at least {pct(report.minimumCoverage)} coverage and {pct(report.margin)} improvement in MAE and WAPE.
                Reference WAPE uses the same unit-month pairs.
                {report.locked && ' The approved model controls live forecasts.'}
              </p>
              {report.comparisons.some(row => row.id === 'combined_with_estimates') && <p className="mt-1 text-[var(--muted)]">
                Rows with estimates use prior water activity, recent usage, or known holidays when a record is missing.
                Verification indicators identify which values came from records. Full coverage includes estimates.
              </p>}
              {(!hasHeadcountComparison || !hasAcademicComparison || !report.comparisons.some(row => row.id === 'combined_with_estimates')) && <p className="mt-1 text-[var(--muted)]">
                Run Evaluate factors to include the latest comparisons.
              </p>}
            </div>
            <div className="overflow-x-auto rounded-xl border border-[var(--border)]" role="region" aria-label="Forecast candidate comparisons" tabIndex={0}>
              <table className="w-full min-w-[43rem] text-left text-sm">
                <thead className="bg-[var(--app-bg)]"><tr><th scope="col" className="px-3 py-2">Candidate</th>
                  {['MAE', 'RMSE', 'WAPE', 'Reference WAPE', 'Pairs', 'Cycles', 'Training coverage', 'Scored coverage'].map(title =>
                    <th scope="col" key={title} className="max-w-24 px-2 py-2 text-right text-xs"
                      title={title === 'Reference WAPE' ? 'Active policy WAPE on the same unit-month pairs' : undefined}>{title}</th>)}</tr></thead>
                <tbody className="divide-y divide-[var(--border)]">{comparisonsWithEstimates(report.comparisons).map(row => <tr key={row.id} className={row.active ? 'bg-emerald-50' : ''}>
                  <th scope="row" className="min-w-40 px-3 py-2">{labels[row.id] ?? row.id}{row.active && <span className="ml-2 text-xs text-emerald-800">Active</span>}
                    {row.evaluationOnly && <span className="block text-xs font-normal text-[var(--muted)]">Evaluation only</span>}
                    {row.eligible === false && <span className="block text-xs font-normal text-[var(--muted)]">Insufficient coverage</span>}</th>
                  <td className={cell}>{number(row.metrics.mae)}</td><td className={cell}>{number(row.metrics.rmse)}</td>
                  <td className={cell}>{wape(row.metrics.wape)}</td><td className={cell}>{wape(row.reference?.wape)}</td>
                  <td className={cell}>{row.pairs}</td><td className={cell}>{row.cycles ?? '—'}</td><td className={cell}>{pct(row.trainingCoverage)}</td><td className={cell}>{pct(row.coverage)}</td>
                </tr>)}</tbody>
              </table>
            </div>
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer font-bold text-emerald-800">Coverage by input</summary>
              <dl className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {report.featureCoverage.map(feature => <div key={feature.name} className="flex justify-between gap-2 border-b border-[var(--border)] py-1">
                  <dt title={feature.data}>{nameOf(feature.name)}</dt><dd className="whitespace-nowrap">{feature.status === 'disabled' ? 'Unavailable' : pct(feature.coverage)}</dd>
                </div>)}
              </dl>
            </details>
          </>
        )}
      </Panel>
      <Panel title="Forecast data quality">
        <dl className="grid grid-cols-2 gap-4 text-sm lg:grid-cols-4">
          <div><dt>Units missing a verified occupancy baseline</dt><dd className="mt-1 text-lg font-bold">{quality.missingBaseline ?? '—'}</dd></div>
          <div><dt>Occupancy records to confirm</dt><dd className="mt-1 text-lg font-bold">{quality.stale ?? '—'}</dd></div>
          <div><dt>Weather archive</dt><dd className="mt-1 font-bold">{quality.weather.rowCount} stored days</dd>
            {quality.weather.succeededAt && <p className="text-xs text-[var(--muted)]">Synced {formatOccupancyDate(quality.weather.succeededAt)}</p>}
            {quality.weather.error && <p className="text-xs text-amber-800">{quality.weather.error}</p>}</div>
          <div><dt>{quality.calendar.year} holiday calendar</dt><dd className="mt-1 font-bold">
            {quality.calendar.verified ? quality.calendar.entryCount + ' entries' : 'Published dates missing'}
          </dd>{quality.calendar.verified && quality.calendar.pendingEidDates > 0 &&
            <p className="text-xs text-amber-800">{quality.calendar.pendingEidDates} Eid dates pending verification</p>}</div>
        </dl>
      </Panel>
    </div>
  )
}

