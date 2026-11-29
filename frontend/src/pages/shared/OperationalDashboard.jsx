import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { AlertTriangle, Building2, CircleDollarSign, Droplets, FileText, Gauge, ScrollText, ReceiptText, RefreshCw, TrendingUp, UserRoundCheck, WalletCards } from 'lucide-react'
import DashboardLayout, { EmptyRow, Panel } from '../../components/DashboardLayout'
import useAuth from '../../hooks/useAuth'
import { apiRequest } from '../../services/api'
import { chartNumber, connectForecastLine } from '../../utils/forecastChart'
import AdminWaterGuidance from '../../components/AdminWaterGuidance'

const paymentStatusColors = {
  Paid: '#2f8f5b',
  'Partially paid': '#e3a326',
  Overdue: '#d85c4a',
  Unpaid: '#64748b',
}

const dashboardCache = new Map()
const dashboardCacheLifetimeMs = 90 * 1000

function money(value) {
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', maximumFractionDigits: 0 }).format(Number(value || 0))
}

function month(value, format = 'short') {
  return value ? new Date(`${String(value).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-PH', { month: format, year: 'numeric', timeZone: 'UTC' }) : 'No billing yet'
}

function ratio(value, total) {
  const denominator = Number(total || 0)
  if (denominator <= 0) return null
  return Number(((Number(value || 0) / denominator) * 100).toFixed(1))
}

function percent(value) {
  return value === null || value === undefined ? '—' : `${Number(value).toFixed(1)}%`
}

function Metric({ label, value, detail, subdetail, icon: Icon, tone = 'green', accent }) {
  const tones = { green: 'border-l-[var(--primary)] bg-emerald-50/40', amber: 'border-l-amber-500 bg-amber-50/40', red: 'border-l-red-500 bg-red-50/40', blue: 'border-l-sky-600 bg-sky-50/40' }
  return <article className={`min-w-0 rounded-xl border border-[var(--border)] border-l-[3px] p-3 shadow-sm sm:p-4 ${tones[tone]} ${accent ? `collector-metric collector-metric-${accent}` : ''}`}>
    <div className="flex items-start justify-between gap-2"><p className="capitalize text-[11px] font-black leading-snug tracking-wide text-[var(--muted)]">{label}</p><span className="grid size-8 shrink-0 place-items-center rounded-lg bg-white text-[var(--primary)] shadow-sm"><Icon size={16} /></span></div>
    <p className="mt-2 truncate text-2xl font-black leading-tight tracking-tight text-[var(--ink)]">{value}</p>
    <p className="mt-1 text-xs leading-snug text-[var(--muted)]">{detail}</p>
    {subdetail && <p className="mt-0.5 text-xs font-semibold leading-snug text-[var(--primary)]">{subdetail}</p>}
  </article>
}

function ChartPanel({ title, description, descriptionBelow = false, variant, filter, footer, children }) {
  return <section className={`collector-chart-panel min-w-0 overflow-hidden rounded-2xl border border-[var(--border)] bg-gradient-to-b from-white to-slate-50/60 p-5 shadow-sm sm:p-6 ${variant === 'trend' ? 'collector-trend-chart' : ''}`}><div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between"><div><p className="capitalize text-[10px] font-black tracking-[0.14em] text-[var(--primary)]">Live insight</p><h2 className="mt-1 capitalize text-base font-black text-[var(--ink)]">{title}</h2>{!descriptionBelow && <p className="mt-1 text-sm text-[var(--muted)]">{description}</p>}</div>{filter}</div><div className="mt-5 h-72">{children}</div>{descriptionBelow && <p className="mt-5 text-sm text-[var(--muted)]">{description}</p>}{footer}</section>
}

const waterBillStatisticalRanges = [
  { value: 'twoMonths', label: '2 months', months: 2 },
  { value: 'fourMonths', label: '4 months', months: 4 },
  { value: 'sixMonths', label: '6 months', months: 6 },
  { value: 'twelveMonths', label: '12 months', months: 12 },
]

function filterChartRows(rows, range, ranges) {
  const months = ranges.find((option) => option.value === range)?.months || 12
  return rows.slice(-months)
}

function StatisticalFilter({ ranges, value, onChange }) {
  const [open, setOpen] = useState(false)
  const filterRef = useRef(null)
  const selectedOption = ranges.find((option) => option.value === value) || ranges[0]

  useEffect(() => {
    function closeOnOutsideClick(event) {
      if (!filterRef.current?.contains(event.target)) setOpen(false)
    }

    function closeOnEscape(event) {
      if (event.key === 'Escape') setOpen(false)
    }

    document.addEventListener('mousedown', closeOnOutsideClick)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [])

  return <div ref={filterRef} className="relative z-10 w-32 shrink-0"><p className="capitalize mb-1.5 text-[10px] font-black tracking-[0.12em] text-[var(--muted)]">Statistical filter</p><button type="button" onClick={() => setOpen((current) => !current)} aria-expanded={open} aria-haspopup="listbox" className="flex min-h-10 w-full items-center justify-between rounded-lg border border-[var(--primary)] bg-white px-3 text-left text-[11px] font-bold text-[var(--ink)] shadow-sm outline-none transition hover:border-emerald-700 focus:ring-2 focus:ring-emerald-100"><span>{selectedOption.label}</span><svg viewBox="0 0 20 20" aria-hidden="true" className={`size-4 text-[var(--primary)] transition ${open ? 'rotate-180' : ''}`} fill="currentColor"><path fillRule="evenodd" d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.17l3.71-3.94a.75.75 0 1 1 1.09 1.03l-4.25 4.51a.75.75 0 0 1-1.1 0L5.21 8.26a.75.75 0 0 1 .02-1.05Z" clipRule="evenodd" /></svg></button>{open && <div role="listbox" aria-label="Statistical filter" className="absolute right-0 top-[calc(100%+6px)] w-full overflow-hidden rounded-xl border border-[var(--border)] bg-white p-1.5 shadow-[0_12px_28px_rgba(15,44,29,0.18)]">{ranges.map((option) => <button key={option.value} type="button" role="option" aria-selected={option.value === value} onClick={() => { onChange(option.value); setOpen(false) }} className={`block w-full rounded-lg px-3 py-2 text-left text-[11px] font-semibold transition ${option.value === value ? 'bg-[var(--primary)] text-white shadow-sm' : 'text-[var(--muted)] hover:bg-[var(--app-bg)] hover:text-[var(--primary)]'}`}>{option.label}</button>)}</div>}</div>
}

function ProgressRow({ label, value, amount, tone = 'emerald' }) {
  const colors = { emerald: 'bg-emerald-600', amber: 'bg-amber-500', red: 'bg-rose-600', blue: 'bg-sky-600' }
  const width = Math.min(Math.max(Number(value || 0), 0), 100)
  return <div><div className="flex items-baseline justify-between gap-3 text-sm"><span className="capitalize font-bold text-[var(--ink)]">{label}</span><span className="text-right text-xs font-semibold text-[var(--muted)]">{amount} · {percent(value)}</span></div><div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100"><div className={`h-full rounded-full ${colors[tone]}`} style={{ width: `${width}%` }} /></div></div>
}

function QuickStat({ label, value, detail, tone = 'slate' }) {
  const tones = { slate: 'bg-slate-50 text-slate-800', emerald: 'bg-emerald-50 text-emerald-800', amber: 'bg-amber-50 text-amber-800', red: 'bg-rose-50 text-rose-800' }
  return <div className={`rounded-xl p-3 ${tones[tone]}`}><p className="capitalize text-[10px] font-black tracking-wide opacity-70">{label}</p><p className="mt-1 text-xl font-black">{value}</p><p className="text-xs opacity-75">{detail}</p></div>
}

const chartTooltipStyle = { borderRadius: 12, border: '1px solid #dbe5df', boxShadow: '0 10px 28px rgba(15, 44, 29, 0.12)', fontSize: 12 }

function BillingTrendChart({ monthly }) {
  const latestLiveBilling = monthly.slice(-1)
  return <ChartPanel title="Billing and collection trend" description="Billed amounts compared with payments applied in the current live billing month." variant="trend">
    {latestLiveBilling.length ? <ResponsiveContainer width="100%" height="100%"><BarChart data={latestLiveBilling} margin={{ top: 8, right: 8, left: -10, bottom: 0 }} barGap={7}><defs><linearGradient id="dashboardBilled" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#3b82f6" /><stop offset="100%" stopColor="#1d4ed8" /></linearGradient><linearGradient id="dashboardCollected" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#4ade80" /><stop offset="100%" stopColor="#15803d" /></linearGradient></defs><CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="4 4" /><XAxis dataKey="label" tick={{ fontSize: 12, fill: '#64748b' }} tickLine={false} axisLine={false} /><YAxis tick={{ fontSize: 11, fill: '#64748b' }} tickLine={false} axisLine={false} tickFormatter={(value) => `₱${Math.round(value / 1000)}k`} /><Tooltip contentStyle={chartTooltipStyle} cursor={{ fill: 'rgba(37, 99, 235, 0.06)' }} formatter={(value) => money(value)} /><Legend wrapperStyle={{ fontSize: 12, paddingTop: 12 }} /><Bar dataKey="billed" name="Billed" fill="url(#dashboardBilled)" radius={[6, 6, 0, 0]} maxBarSize={36} animationBegin={0} animationDuration={900} animationEasing="ease-out" /><Bar dataKey="collected" name="Collected" fill="url(#dashboardCollected)" radius={[6, 6, 0, 0]} maxBarSize={36} animationBegin={120} animationDuration={900} animationEasing="ease-out" /></BarChart></ResponsiveContainer> : <EmptyRow message="No billing periods are available yet." />}
  </ChartPanel>
}

function BillStatusChart({ billStatus }) {
  return <ChartPanel title="Statement payment status" description="How generated statements are currently paid, partly paid, or overdue.">
    {billStatus.length ? <ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={billStatus} dataKey="value" nameKey="name" innerRadius={60} outerRadius={90} paddingAngle={4} startAngle={90} endAngle={-270} isAnimationActive animationBegin={0} animationDuration={1000} animationEasing="ease-out">{billStatus.map((item) => <Cell key={item.name} fill={paymentStatusColors[item.name] || '#64748b'} stroke="#fff" strokeWidth={2} />)}</Pie><Tooltip contentStyle={chartTooltipStyle} formatter={(value) => Number(value)} /><Legend wrapperStyle={{ fontSize: 12, paddingTop: 12 }} /></PieChart></ResponsiveContainer> : <EmptyRow message="No statements have been generated yet." />}
  </ChartPanel>
}

function WaterTrendChart({ waterTrend, isAdmin, guidance }) {
  const [range, setRange] = useState('sixMonths')
  const filteredWaterTrend = filterChartRows(waterTrend, range, waterBillStatisticalRanges)
  return <ChartPanel title="Historical vs Projected Water Bill" description="Actual water charges compared with the projected water bill for the selected periods." descriptionBelow filter={<StatisticalFilter ranges={waterBillStatisticalRanges} value={range} onChange={setRange} />} footer={isAdmin ? <AdminWaterGuidance guidance={guidance} /> : null}>
    {filteredWaterTrend.length ? <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={filteredWaterTrend} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id="dashboardActualWater" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#60a5fa" stopOpacity={0.34} /><stop offset="100%" stopColor="#60a5fa" stopOpacity={0.02} /></linearGradient>
          <linearGradient id="dashboardForecastWater" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#a78bfa" stopOpacity={0.28} /><stop offset="100%" stopColor="#a78bfa" stopOpacity={0.02} /></linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="4 4" />
        <XAxis dataKey="label" angle={-25} textAnchor="end" height={70} interval={0} tickMargin={8} tick={{ fontSize: 11, fill: '#64748b' }} tickLine={false} axisLine={false} />
        <YAxis tick={{ fontSize: 11, fill: '#64748b' }} tickLine={false} axisLine={false} tickFormatter={(value) => `₱${Math.round(value / 1000)}k`} />
        <Tooltip contentStyle={chartTooltipStyle} formatter={(value, name) => [money(value), name]} />
        <Legend wrapperStyle={{ fontSize: 12, paddingTop: 12 }} />
        <Area type="monotone" dataKey="actualWaterBill" name="Historical water bill" stroke="#2563eb" fill="url(#dashboardActualWater)" strokeWidth={3} dot={{ r: 3, fill: '#2563eb', strokeWidth: 0 }} activeDot={{ r: 6, fill: '#2563eb' }} isAnimationActive animationBegin={0} animationDuration={1000} animationEasing="ease-out" />
        <Area type="monotone" dataKey="forecastWaterBill" name="Projected water bill" stroke="#7c3aed" fill="url(#dashboardForecastWater)" strokeWidth={3} strokeDasharray="7 5" dot={{ r: 3, fill: '#7c3aed', strokeWidth: 0 }} activeDot={{ r: 6, fill: '#7c3aed' }} connectNulls isAnimationActive animationBegin={140} animationDuration={1000} animationEasing="ease-out" />
      </AreaChart>
    </ResponsiveContainer> : <EmptyRow message="No water analytics data is available yet." />}
  </ChartPanel>
}

export default function OperationalDashboard({ role }) {
  const { token } = useAuth()
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [refreshing, setRefreshing] = useState(false)

  useEffect(() => {
    let active = true
    const cacheKey = `${role}:${token}`
    const cached = dashboardCache.get(cacheKey)
    const isManualRefresh = refreshKey > 0

    if (cached && !isManualRefresh && Date.now() - cached.savedAt < dashboardCacheLifetimeMs) {
      queueMicrotask(() => {
        if (!active) return
        setData(cached.data)
        setError('')
        setRefreshing(false)
      })
      return () => { active = false }
    }

    Promise.all([
      apiRequest('/api/dashboard/overview', { token }),
      apiRequest('/api/analytics/overview', { token }),
    ])
      .then(([dashboard, analytics]) => {
        if (!active) return
        const nextData = { ...dashboard, analytics }
        dashboardCache.set(cacheKey, { data: nextData, savedAt: Date.now() })
        setData(nextData)
        setError('')
      })
      .catch((requestError) => { if (active) setError(requestError.message) })
      .finally(() => { if (active) setRefreshing(false) })
    return () => { active = false }
  }, [refreshKey, role, token])

  const metrics = data?.metrics || {}
  const monthly = (data?.monthly || []).map((row) => ({ ...row, label: month(row.month), billed: Number(row.billed), collected: Number(row.collected), consumption: Number(row.consumption) }))
  const billStatus = (data?.billStatus || []).map((row) => ({ ...row, value: Number(row.value) }))
  const waterTrend = connectForecastLine((data?.analytics?.chartSeries || []).map((row) => ({
    label: month(row.month),
    actualConsumption: chartNumber(row.actualConsumption),
    projectedConsumption: chartNumber(row.projectedConsumption),
    actualWaterBill: chartNumber(row.actualWaterBill),
    projectedWaterBill: chartNumber(row.projectedWaterBill),
  })), 'actualWaterBill', 'projectedWaterBill', 'forecastWaterBill')
  const currentBilled = Number(metrics.currentBilled || 0)
  const currentCollected = Number(metrics.currentCollected || 0)
  const collectionRate = ratio(currentCollected, currentBilled)
  const collectionGap = Math.max(currentBilled - currentCollected, 0)
  const previousPeriod = monthly.length > 1 ? monthly.at(-2) : null
  const previousCollectionRate = previousPeriod ? ratio(previousPeriod.collected, previousPeriod.billed) : null
  const collectionRateChange = collectionRate !== null && previousCollectionRate !== null
    ? Number((collectionRate - previousCollectionRate).toFixed(1))
    : null
  const collectionComparison = collectionRateChange === null
    ? 'No previous month to compare'
    : `${collectionRateChange >= 0 ? '↗' : '↘'} ${collectionRateChange >= 0 ? '+' : ''}${collectionRateChange.toFixed(1)}% vs last month`
  const latestActualWater = [...waterTrend].reverse().find((row) => row.actualConsumption !== null)
  const latestWaterForecast = [...waterTrend].reverse().find((row) => row.projectedConsumption !== null)
  const isSuperAdmin = role === 'SUPER_ADMIN'
  const roleIsAdmin = isSuperAdmin || role === 'ADMIN'
  const analyticsPath = isSuperAdmin ? '/super-admin/analytics' : roleIsAdmin ? '/admin/analytics' : '/collector/analytics'
  const actions = isSuperAdmin
    ? [
      { title: 'User management', value: metrics.activeResidentAccounts || 0, description: 'Active resident accounts', to: '/super-admin/users', icon: UserRoundCheck },
      { title: 'Financial reports', value: metrics.overdueBills || 0, description: 'Overdue statements', to: '/super-admin/reports', icon: FileText },
      { title: 'Water analytics', value: metrics.openRecommendations || 0, description: 'Open water recommendations', to: analyticsPath, icon: Gauge },
      { title: 'Activity log', value: metrics.pendingAccountVerifications || 0, description: 'Pending registration requests', to: '/super-admin/activity-log', icon: ScrollText },
    ]
    : roleIsAdmin
    ? [
      { title: 'Payment verification', value: metrics.pendingPayments || 0, description: 'Payment proof(s) waiting for review', to: '/admin/payments', icon: ReceiptText },
      { title: 'Registration requests', value: metrics.pendingAccountVerifications || 0, description: 'Resident applications awaiting review', to: '/admin/registration-requests', icon: UserRoundCheck },
      { title: 'Overdue SOAs', value: metrics.overdueBills || 0, description: 'Account(s) still have a balance', to: '/admin/soa', icon: AlertTriangle },
      { title: 'Water recommendations', value: metrics.openRecommendations || 0, description: `${metrics.highPriorityRecommendations || 0} high priority`, to: '/admin/analytics', icon: Gauge },
    ]
    : [
      { title: 'Latest billing', value: metrics.latestPeriodStatus || 'Not started', description: metrics.latestPeriodStart ? `${month(metrics.latestPeriodStart, 'long')} billing period` : 'Create the first billing period', to: '/collector/billing', icon: FileText },
      { title: 'Overdue SOAs', value: metrics.overdueBills || 0, description: 'Account(s) still have a balance', to: '/collector/bills', icon: AlertTriangle },
      { title: 'Water recommendations', value: metrics.openRecommendations || 0, description: `${metrics.highPriorityRecommendations || 0} high priority`, to: '/collector/analytics', icon: Gauge },
    ]

  const waterOutlook = data && (
    <Panel title="Water outlook" description="Latest validated use and the next available forecast.">
          <div className="space-y-4"><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1"><div className="rounded-xl bg-sky-50 p-4"><div className="flex items-center gap-2 text-sky-800"><Droplets size={17} /><p className="capitalize text-xs font-black tracking-wide">Latest actual use</p></div><p className="mt-2 text-2xl font-black text-slate-900">{latestActualWater ? `${latestActualWater.actualConsumption.toFixed(1)} m³` : '—'}</p><p className="mt-1 text-xs text-slate-600">{latestActualWater ? `${latestActualWater.label} · ${money(latestActualWater.actualWaterBill)}` : 'No validated reading yet'}</p></div><div className="rounded-xl bg-violet-50 p-4"><div className="flex items-center gap-2 text-violet-800"><TrendingUp size={17} /><p className="capitalize text-xs font-black tracking-wide">Next forecast</p></div><p className="mt-2 text-2xl font-black text-slate-900">{latestWaterForecast ? `${latestWaterForecast.projectedConsumption.toFixed(1)} m³` : '—'}</p><p className="mt-1 text-xs text-slate-600">{latestWaterForecast ? `${latestWaterForecast.label} · est. ${money(latestWaterForecast.projectedWaterBill)}` : 'No ready forecast yet'}</p></div></div><div className="rounded-xl border border-[var(--border)] bg-[var(--app-bg)] p-3"><p className="capitalize text-sm font-bold text-[var(--ink)]">Forecast coverage</p><p className="mt-1 text-xs text-[var(--muted)]">{data.analytics?.latestForecast?.ready || 0} of {data.analytics?.latestForecast?.total || 0} homes have a ready forecast; {data.analytics?.latestForecast?.excluded || 0} need more valid meter history.</p></div><Link to={analyticsPath} className="capitalize inline-flex items-center gap-2 text-sm font-bold text-[var(--primary)] hover:underline">Open Water Usage <span aria-hidden="true">→</span></Link></div>
        </Panel>
  )

  const financialHealth = (
    <Panel title="Financial health" description="Track the current billing period at a glance.">
      <div className="space-y-5">
        <ProgressRow label="Collected from current billing" value={collectionRate || 0} amount={`${money(currentCollected)} of ${money(currentBilled)}`} tone={collectionRate !== null && collectionRate < 70 ? 'amber' : 'emerald'} />
        <div className="grid gap-3 sm:grid-cols-3">
          <QuickStat label="Fully paid" value={metrics.currentPaidBills || 0} detail="statements cleared" tone="emerald" />
          <QuickStat label="Partly paid" value={metrics.currentPartialBills || 0} detail="need a balance payment" tone="amber" />
          <QuickStat label="Not yet paid" value={metrics.currentUnpaidBills || 0} detail="no payment applied" tone="red" />
        </div>
      </div>
    </Panel>
  )
  const waterBillChart = <WaterTrendChart waterTrend={waterTrend} isAdmin={roleIsAdmin} guidance={data?.analytics?.adminWaterGuidance} />

  return <DashboardLayout title={isSuperAdmin ? 'Super Admin Dashboard' : roleIsAdmin ? 'Dashboard' : 'Billing Associate Dashboard'} description="Live operational overview of billing, payments, occupancy, and water use.">
    {error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {!data ? <Panel title="Loading dashboard"><EmptyRow message="Loading your latest billing summary..." /></Panel> : <>
      <div className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"><div><h1 className="text-2xl font-black tracking-tight text-[var(--ink)]">{roleIsAdmin ? 'Dashboard' : 'Billing Operations Dashboard'}</h1><p className="mt-1 text-sm text-[var(--muted)]">Current billing period: <strong className="text-[var(--ink)]">{month(metrics.latestPeriodStart, 'long')}</strong>{metrics.latestPeriodStatus ? ` (${metrics.latestPeriodStatus.toLowerCase()})` : ''}</p></div><button type="button" onClick={() => { setRefreshing(true); setRefreshKey((value) => value + 1) }} disabled={refreshing} className="inline-flex w-fit items-center gap-2 rounded-lg border border-[var(--border)] bg-white px-3 py-2 text-sm font-bold text-[var(--ink)] shadow-sm transition hover:bg-[var(--app-bg)] disabled:opacity-50"><RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />{refreshing ? 'Refreshing…' : 'Refresh overview'}</button></div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Metric label="Monthly billing" value={money(currentBilled)} detail={`${metrics.currentBills || 0} statement(s) issued`} icon={FileText} accent="blue" />
          <Metric label="Monthly collection" value={money(currentCollected)} detail={collectionRate === null ? 'No current billing to collect' : `${money(collectionGap)} still to collect`} icon={WalletCards} tone="blue" accent="green" />
          <Metric label="Collection efficiency" value={percent(collectionRate)} detail={collectionComparison} icon={TrendingUp} tone={collectionRate !== null && collectionRate < 70 ? 'amber' : 'green'} accent="blue" />
          <Metric label="Outstanding bills" value={metrics.overdueBills || 0} detail={`${money(metrics.overdueAmount)} overdue balance`} icon={CircleDollarSign} tone={metrics.overdueBills ? 'red' : 'green'} accent="red" />
          <Metric label="Occupied units" value={`${metrics.occupiedUnits || 0} / ${metrics.totalUnits || 0}`} detail={`${metrics.vacantUnits || 0} vacant units`} icon={Building2} tone="blue" accent="blue" />
          <Metric label="Active Resident Accounts" value={metrics.activeResidentAccounts || 0} detail="Enabled Resident accounts" icon={UserRoundCheck} accent="blue" />
          <Metric label="Pending payments" value={metrics.pendingPayments || 0} detail={roleIsAdmin ? 'proofs waiting for verification' : 'waiting for Admin verification'} subdetail={`${metrics.approvedPayments || 0} approved payment(s)`} icon={ReceiptText} tone={metrics.pendingPayments ? 'amber' : 'green'} accent="green" />
          <Metric label="High-priority water alerts" value={metrics.highPriorityRecommendations || 0} detail={`${metrics.openRecommendations || 0} recommendations open`} icon={Gauge} tone={metrics.highPriorityRecommendations ? 'red' : 'green'} accent="red" />
        </div>
      </div>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.65fr)_minmax(300px,1fr)]">
        <BillingTrendChart monthly={monthly} />
        <Panel title="Needs attention" description="Open the right page to continue the work.">
          <div className="space-y-3">{actions.map((action) => { const Icon = action.icon; return <Link key={action.title} to={action.to} className="flex items-center gap-3 rounded-xl border border-[var(--border)] p-3 transition hover:border-[var(--primary)] hover:bg-[var(--app-bg)]"><span className="grid size-9 shrink-0 place-items-center rounded-lg bg-[var(--active-bg)] text-[var(--primary)]"><Icon size={18} /></span><span className="min-w-0 flex-1"><span className="capitalize block text-sm font-bold text-[var(--ink)]">{action.title}</span><span className="normal-case block text-xs text-[var(--muted)]">{action.description}</span></span><strong className="text-lg font-black text-[var(--ink)]">{action.value}</strong></Link> })}</div>
        </Panel>
      </div>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.65fr)_minmax(300px,1fr)]">
        {roleIsAdmin ? financialHealth : waterBillChart}
        {roleIsAdmin ? <BillStatusChart billStatus={billStatus} /> : waterOutlook}
      </div>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.65fr)_minmax(300px,1fr)]">
        {roleIsAdmin ? waterBillChart : financialHealth}
        {roleIsAdmin ? waterOutlook : <BillStatusChart billStatus={billStatus} />}
      </div>
    </>}
  </DashboardLayout>
}
