import { CalendarDays, CloudSun, Upload, Users } from 'lucide-react'
import { useState } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import DashboardLayout, { Panel } from '../../components/DashboardLayout'
import ForecastDataSettings from '../../components/ForecastDataSettings'
import useAuth from '../../hooks/useAuth'
import OccupancyHistoryPage from '../admin/OccupancyHistoryPage'
import WaterHistoryImportPage from '../admin/WaterHistoryImportPage'

const views = [
  { id: 'weather', label: 'Weather', icon: CloudSun },
  { id: 'calendar', label: 'Holiday Calendar', icon: CalendarDays },
  { id: 'occupancy', label: 'Occupancy History', icon: Users, superAdmin: true },
  { id: 'uploads', label: 'Upload Water History', icon: Upload, superAdmin: true },
]

export function WaterForecastDataRedirect({ view }) {
  const [params] = useSearchParams()
  const next = new URLSearchParams(params)
  next.set('view', view)
  return <Navigate to={{ pathname: '/super-admin/forecast-data', search: next.toString() }} replace />
}

export default function WaterForecastDataPage() {
  const { user, token } = useAuth()
  const [params, setParams] = useSearchParams()
  const [visitedViews, setVisitedViews] = useState([])
  const allowedViews = views.filter(view => !view.superAdmin || user.role === 'SUPER_ADMIN')
  const index = Math.max(0, allowedViews.findIndex(view => view.id === params.get('view')))
  const active = allowedViews[index].id

  function activate(view) {
    if (view === active) return
    setVisitedViews(previous => previous.includes(active) ? previous : [...previous, active])
    const next = new URLSearchParams(params)
    next.set('view', view)
    setParams(next)
  }

  function handleTabKey(event) {
    let next
    if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = allowedViews.length - 1
    else if (event.key === 'ArrowLeft') next = (index + allowedViews.length - 1) % allowedViews.length
    else if (event.key === 'ArrowRight') next = (index + 1) % allowedViews.length
    else return
    event.preventDefault()
    const view = allowedViews[next].id
    activate(view)
    document.getElementById('forecast-view-tab-' + view)?.focus()
  }

  return (
    <DashboardLayout title="Water Forecast Data">
      <Panel title="Water forecast data">
        <div role="tablist" aria-label="Water forecast data" onKeyDown={handleTabKey}
          className={'mb-5 grid grid-cols-2 gap-1 rounded-xl border border-[var(--border)] bg-[var(--app-bg)] p-1 '
            + (allowedViews.length > 2 ? 'lg:grid-cols-4' : '')}>
          {allowedViews.map(({ id, label, icon: Icon }) => (
            <button key={id} id={'forecast-view-tab-' + id} type="button" role="tab" aria-selected={id === active}
              aria-controls={'forecast-view-panel-' + id} tabIndex={id === active ? 0 : -1} onClick={() => activate(id)}
              className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-2 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-emerald-600 sm:px-4 ${id === active ? 'bg-emerald-700 text-white' : 'text-[var(--ink)] hover:bg-white'}`}>
              <Icon size={16} className="hidden shrink-0 sm:block" aria-hidden="true" />{label}
            </button>
          ))}
        </div>
        {allowedViews.map(({ id }) => (
          <section key={id} id={'forecast-view-panel-' + id} role="tabpanel" aria-labelledby={'forecast-view-tab-' + id}
            hidden={id !== active} tabIndex={0} className="min-w-0">
            {(id === active || visitedViews.includes(id)) && (id === 'occupancy' ? <OccupancyHistoryPage />
              : id === 'uploads' ? <WaterHistoryImportPage />
                : <ForecastDataSettings token={token} section={id} />)}
          </section>
        ))}
      </Panel>
    </DashboardLayout>
  )
}
