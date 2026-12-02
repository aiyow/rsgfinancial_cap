import { MONTH_RANGES } from '../utils/monthlyRange'

export default function MonthRangeSelect({ label = 'Month range', value, onChange, historyMonths }) {
  const show24 = historyMonths >= 24
  return (
    <label className="grid min-w-0 w-fit gap-1 text-xs font-semibold text-[var(--muted)]">
      {label}
      <select aria-label={label} value={value === '24' && !show24 ? 'ALL' : value}
        onChange={event => onChange(event.target.value)}
        className="min-h-10 min-w-36 max-w-full rounded-lg border border-[var(--border)] bg-white px-3 py-2 text-sm font-semibold text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-emerald-600">
        {MONTH_RANGES.filter(count => count !== 24 || show24).map(count =>
          <option key={count} value={String(count)}>Last {count} months</option>)}
        <option value="ALL">All history</option>
      </select>
    </label>
  )
}
