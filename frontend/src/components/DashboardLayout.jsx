import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import {
  BarChart3,
  Bell,
  BookOpen,
  Building2,
  Calculator,
  ChevronDown,
  CreditCard,
  FileText,
  FolderKanban,
  CircleAlert,
  LayoutDashboard,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  Settings2,
  Upload,
  UserRound,
  Users,
  WalletCards,
  X,
} from 'lucide-react'
import useAuth from '../hooks/useAuth'
import BrandMark from './BrandMark'
import NotificationCenter from './NotificationCenter'
import OfflineNotice from './OfflineNotice'

const navigationByRole = {
  SUPER_ADMIN: {
    view: [
      { label: 'Dashboard', to: '/super-admin', end: true, icon: LayoutDashboard },
      { label: 'Financial Reports', to: '/super-admin/reports', icon: FolderKanban },
      { label: 'Water Analytics', to: '/super-admin/analytics', icon: BarChart3 },
      { label: 'Activity Log', to: '/super-admin/activity-log', icon: ScrollText },
      { label: 'Notifications', to: '/notifications', icon: Bell },
    ],
    manage: [
      { label: 'User Management', to: '/super-admin/users', icon: Users },
      { label: 'Unit Management', to: '/super-admin/units', icon: Settings2 },
      { label: 'Occupancy History', to: '/super-admin/occupancy-history', icon: Building2 },
      { label: 'Upload Water History', to: '/super-admin/history-import', icon: Upload },
    ],
  },
  ADMIN: {
    view: [
      { label: 'Dashboard', to: '/admin', end: true, icon: LayoutDashboard },
      { label: 'Unit Directory', to: '/admin/units', end: true, icon: Building2 },
      { label: 'Billing Batches', to: '/admin/soa', icon: FileText },
      { label: 'Payment Records', to: '/admin/payments', icon: CreditCard },
      { label: 'Water Analytics', to: '/admin/analytics', icon: BarChart3 },
      { label: 'Financial Reports', to: '/admin/reports', icon: FolderKanban },
      { label: 'Billing Errors', to: '/admin/billing-errors', icon: CircleAlert },
    ],
    manage: [
      { label: 'Registration Requests', to: '/admin/registration-requests', icon: Users },
      { label: 'Resident Records', to: '/admin/resident-records', icon: UserRound },
      { label: 'SOA Template', to: '/admin/soa-template', icon: BookOpen },
      { label: 'Notifications', to: '/notifications', icon: Bell },
    ],
  },
  COLLECTOR: {
    view: [
      { label: 'Dashboard', to: '/collector', end: true, icon: LayoutDashboard },
      { label: 'Unit Directory', to: '/collector/units', icon: Building2 },
      { label: 'Billing Batches', to: '/collector/bills', icon: FileText },
      { label: 'Payment Records', to: '/collector/payments', icon: WalletCards },
      { label: 'Water Analytics', to: '/collector/analytics', icon: BarChart3 },
      { label: 'Financial Reports', to: '/collector/reports', icon: FolderKanban },
    ],
    manage: [
      { label: 'Create Billing', to: '/collector/billing', icon: Calculator },
      { label: 'Billing Errors', to: '/collector/billing-errors', icon: CircleAlert },
      { label: 'Notifications', to: '/notifications', icon: Bell },
    ],
  },
  RESIDENT: {
    view: [
      { label: 'Overview', to: '/resident', end: true, icon: LayoutDashboard },
      { label: 'My Bills', to: '/resident/bills', icon: FileText },
      { label: 'Payment History', to: '/resident/payments', icon: CreditCard },
    ],
    manage: [],
  },
}

const sectionLabels = {
  view: 'View',
  manage: 'Manage',
}

function displayName(value) {
  return String(value || '').split(/\s+/).filter(Boolean).map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1).toLowerCase()}`).join(' ')
}

function roleLabel(role) {
  return {
    SUPER_ADMIN: 'Super Admin',
    ADMIN: 'Admin',
    COLLECTOR: 'Billing Associate',
    RESIDENT: 'Resident',
  }[role] || displayName(role)
}

function NavigationLinks({ sections, collapsed, onNavigate }) {
  return (
    <nav className="space-y-5" aria-label="Main navigation">
      {Object.entries(sections).map(([sectionKey, items]) => {
        if (!items.length) return null

        return (
          <div key={sectionKey}>
            <p className={`mb-2 px-3 text-[9px] font-bold capitalize tracking-[0.18em] text-[var(--muted)] ${collapsed ? 'lg:text-center' : ''}`}>
              {collapsed ? sectionKey.slice(0, 1) : sectionLabels[sectionKey]}
            </p>
            <div className="space-y-1">
              {items.map((item) => {
                const Icon = item.icon

                return (
                  <NavLink
                    key={item.label}
                    to={item.to}
                    end={item.end}
                    title={collapsed ? item.label : undefined}
                    onClick={onNavigate}
                    className={({ isActive }) => `dashboard-nav-link flex items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-semibold transition motion-safe:active:scale-[0.98] motion-reduce:transition-none ${
                    collapsed ? 'lg:justify-center' : ''
                    } ${isActive
                      ? 'bg-[var(--active-bg)] text-[var(--primary)] shadow-sm'
                      : 'text-[var(--sidebar-ink)] hover:bg-white/70 hover:text-[var(--primary)]'
                    }`}
                  >
                    <Icon size={18} strokeWidth={2} aria-hidden="true" />
                    <span className={collapsed ? 'lg:sr-only' : ''}>{item.label}</span>
                  </NavLink>
                )
              })}
            </div>
          </div>
        )
      })}
    </nav>
  )
}

function ResidentMobileNavigation() {
  const items = [
    { label: 'Home', to: '/resident', end: true, icon: LayoutDashboard },
    { label: 'Bills', to: '/resident/bills', icon: FileText },
    { label: 'Payments', to: '/resident/payments', icon: CreditCard },
    { label: 'Profile', to: '/profile', icon: UserRound },
  ]

  return <nav className="print-hidden fixed inset-x-3 bottom-3 z-40 rounded-2xl border border-[var(--border)] bg-white/95 px-2 py-2 shadow-[0_12px_30px_rgba(28,78,48,0.18)] backdrop-blur lg:hidden" aria-label="Resident mobile navigation">
    <div className="grid grid-cols-4 gap-1">
      {items.map((item) => {
        const Icon = item.icon
        return <NavLink key={item.label} to={item.to} end={item.end} className={({ isActive }) => `dashboard-nav-link flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl px-1 text-[11px] font-bold transition motion-safe:active:scale-[0.98] motion-reduce:transition-none ${isActive ? 'bg-emerald-50 text-emerald-700' : 'text-[var(--muted)] hover:bg-[var(--app-bg)] hover:text-emerald-700'}`}>
          <Icon size={19} strokeWidth={2.2} aria-hidden="true" />
          <span>{item.label}</span>
        </NavLink>
      })}
    </div>
  </nav>
}

export default function DashboardLayout({ title, description, className = '', children }) {
  const { user, logout, token } = useAuth()
  const { pathname } = useLocation()
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('rsg_sidebar_collapsed') === 'true')
  const [mobileOpen, setMobileOpen] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const profileMenuRef = useRef(null)
  const accountButtonRef = useRef(null)
  const signOutDialogRef = useRef(null)
  const pageContentRef = useRef(null)
  const sections = navigationByRole[user.role] || navigationByRole.RESIDENT
  const usesGreenSidebar = ['SUPER_ADMIN', 'ADMIN', 'RESIDENT', 'COLLECTOR'].includes(user.role)
  const usesResidentMobileNavigation = user.role === 'RESIDENT'

  useLayoutEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const animation = pageContentRef.current?.animate?.(
      [
        { opacity: 0.25, marginBlockStart: '14px' },
        { opacity: 1, marginBlockStart: '0px' },
      ],
      { duration: 320, easing: 'ease-out' },
    )
    return () => animation?.cancel()
  }, [pathname])

  useEffect(() => {
    localStorage.setItem('rsg_sidebar_collapsed', String(collapsed))
  }, [collapsed])

  useEffect(() => {
    function applySidebarPreference(event) {
      if (typeof event.detail?.collapsed === 'boolean') setCollapsed(event.detail.collapsed)
    }

    window.addEventListener('rsg-sidebar-preference', applySidebarPreference)
    return () => window.removeEventListener('rsg-sidebar-preference', applySidebarPreference)
  }, [])

  useEffect(() => {
    if (!mobileOpen) return undefined

    function closeOnEscape(event) {
      if (event.key === 'Escape') setMobileOpen(false)
    }

    document.addEventListener('keydown', closeOnEscape)
    return () => document.removeEventListener('keydown', closeOnEscape)
  }, [mobileOpen])

  useEffect(() => {
    if (!profileOpen) return undefined

    function closeOnOutsideClick(event) {
      if (!profileMenuRef.current?.contains(event.target)) setProfileOpen(false)
    }

    document.addEventListener('mousedown', closeOnOutsideClick)
    return () => document.removeEventListener('mousedown', closeOnOutsideClick)
  }, [profileOpen])

  function openSignOutDialog() {
    setProfileOpen(false)
    signOutDialogRef.current?.showModal()
  }

  function confirmSignOut() {
    signOutDialogRef.current?.close()
    logout()
  }

  const portalLabel = {
    SUPER_ADMIN: 'Super Admin Portal',
    ADMIN: 'Admin Portal',
    COLLECTOR: 'Billing Associate Portal',
    RESIDENT: 'Resident Portal',
  }[user.role] || 'The ResiDens'
  const formattedName = displayName(user.fullName)
  const initials = user.fullName.split(' ').map((name) => name[0]).join('').slice(0, 2).toUpperCase()

  return (
    <div className={`dashboard-shell ${className} min-h-screen bg-[var(--app-bg)] text-[var(--ink)] lg:grid lg:transition-[grid-template-columns] lg:duration-200 lg:ease-out motion-reduce:transition-none ${usesGreenSidebar ? 'green-shell' : ''} ${collapsed ? 'lg:grid-cols-[64px_1fr]' : 'lg:grid-cols-[240px_1fr]'}`}>
      {mobileOpen && !usesResidentMobileNavigation && (
        <button
          type="button"
          aria-label="Close navigation"
          onClick={() => setMobileOpen(false)}
          className="print-hidden fixed inset-0 z-30 bg-[var(--ink)]/25 backdrop-blur-sm lg:hidden"
        />
      )}

      <aside className={`print-hidden fixed inset-y-0 left-0 z-40 ${usesResidentMobileNavigation ? 'hidden lg:flex' : 'flex'} w-[280px] flex-col border-r border-[var(--border)] bg-[var(--sidebar-bg)] transition-transform duration-200 lg:sticky lg:top-0 lg:h-screen lg:w-auto lg:translate-x-0 motion-reduce:transition-none ${usesGreenSidebar ? 'green-sidebar' : ''} ${
        mobileOpen ? 'translate-x-0' : '-translate-x-full'
      }`}>
        <div className={`flex h-14 shrink-0 items-center justify-between border-b border-[var(--border)] px-5 ${collapsed ? 'lg:justify-center lg:px-3' : ''}`}>
          <div className={`flex items-center gap-3 ${collapsed ? 'lg:gap-0' : ''}`}>
            <BrandMark />
            <div className={collapsed ? 'lg:sr-only' : ''}>
              <p className="text-sm font-black tracking-tight text-[var(--ink)]">The ResiDens</p>
              <p className="mt-0.5 text-[10px] font-black tracking-[0.16em] text-[var(--muted)]">Financial Platform</p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close navigation"
            title="Close navigation"
            onClick={() => setMobileOpen(false)}
            className="rounded-lg p-2 text-[var(--muted)] hover:bg-white/70 hover:text-[var(--ink)] lg:hidden"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className={`sidebar-scroll min-h-0 flex-1 overflow-y-auto px-3 py-5 ${collapsed ? 'lg:px-2' : ''}`}>
          <NavigationLinks sections={sections} collapsed={collapsed} onNavigate={() => setMobileOpen(false)} />
        </div>

        <div className={`shrink-0 border-t border-[var(--border)] p-3 ${collapsed ? 'lg:p-2' : ''}`}>
          <button
            type="button"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={() => setCollapsed((value) => !value)}
            className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-semibold text-[var(--muted)] transition hover:bg-white/70 hover:text-[var(--primary)] ${collapsed ? 'lg:justify-center lg:gap-0 lg:px-2' : ''}`}
          >
            {collapsed ? <PanelLeftOpen size={18} aria-hidden="true" /> : <PanelLeftClose size={18} aria-hidden="true" />}
            <span className={collapsed ? 'lg:sr-only' : ''}>{collapsed ? 'Expand' : 'Collapse'}</span>
          </button>
        </div>
      </aside>

      <main className={`min-w-0 bg-[var(--app-bg)] ${usesResidentMobileNavigation ? 'pb-24 lg:pb-0' : ''}`}>
        <header className="print-hidden sticky top-0 z-20 border-b border-[var(--border)] bg-white/95 shadow-[0_4px_18px_rgba(28,78,48,0.06)] backdrop-blur">
          <div className="mx-auto flex min-h-14 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
            <div className="flex min-w-0 items-center gap-3">
              {!usesResidentMobileNavigation && <button
                type="button"
                aria-label="Open navigation"
                title="Open navigation"
                onClick={() => setMobileOpen(true)}
                className="rounded-lg border border-[var(--border)] bg-[var(--app-bg)] p-2 text-[var(--primary)] hover:bg-[var(--active-bg)] lg:hidden"
              >
                <Menu size={19} aria-hidden="true" />
              </button>}
              <div className="flex min-w-0 items-center gap-2 text-sm">
                <span className="truncate font-bold text-[var(--ink)]">{portalLabel}</span>
                <span className="dashboard-breadcrumb-separator text-[var(--muted)]">/</span>
                <span className="ui-title truncate text-[var(--muted)]">{title}</span>
              </div>
            </div>

            <div className="flex items-center gap-2 sm:gap-3">
              <NotificationCenter token={token} />
              <div ref={profileMenuRef} className="relative shrink-0">
              <button
                ref={accountButtonRef}
                type="button"
                aria-expanded={profileOpen}
                aria-haspopup="menu"
                aria-label={`Open account menu for ${formattedName}`}
                onClick={() => setProfileOpen((value) => !value)}
                className="flex items-center gap-2 rounded-lg border border-[var(--border)] bg-white px-2 py-1.5 text-left transition hover:bg-[var(--app-bg)] motion-safe:active:scale-[0.98] motion-reduce:transition-none sm:gap-3 sm:px-2.5"
              >
                <span className="grid size-7 place-items-center rounded-sm bg-[var(--primary)] text-[10px] font-black text-white">{initials}</span>
                <span className="hidden min-w-0 sm:block">
                  <span className="block max-w-36 truncate text-xs font-bold text-[var(--ink)]">{formattedName}</span>
                  <span className="block max-w-36 truncate text-[10px] text-[var(--muted)]">{roleLabel(user.role)}</span>
                </span>
                <ChevronDown size={14} className={`text-[var(--muted)] transition-transform motion-reduce:transition-none ${profileOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
              </button>

              {profileOpen && (
                <div className="account-menu absolute right-0 top-[calc(100%+8px)] z-50 w-60 overflow-hidden rounded-lg border border-[var(--border)] bg-white shadow-lg" role="menu">
                  <div className="border-b border-[var(--border)] px-4 py-3">
                    <p className="truncate text-sm font-bold text-[var(--ink)]">{formattedName}</p>
                    <p className="mt-0.5 truncate text-xs text-[var(--muted)]">{user.email}</p>
                  </div>
                  <Link to="/profile" role="menuitem" onClick={() => setProfileOpen(false)} className="flex items-center gap-3 px-4 py-3 text-sm text-[var(--ink)] transition-colors hover:bg-[var(--app-bg)] motion-reduce:transition-none">
                    <UserRound size={17} aria-hidden="true" />
                    Profile
                  </Link>
                  <Link to="/settings" role="menuitem" onClick={() => setProfileOpen(false)} className="flex items-center gap-3 px-4 py-3 text-sm text-[var(--ink)] transition-colors hover:bg-[var(--app-bg)] motion-reduce:transition-none">
                    <Settings2 size={17} aria-hidden="true" />
                    Settings
                  </Link>
                  <div className="border-t border-[var(--border)]">
                    <button type="button" role="menuitem" onClick={openSignOutDialog} className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm text-[var(--ink)] transition-colors hover:bg-red-50 hover:text-red-700 motion-reduce:transition-none">
                      <LogOut size={17} aria-hidden="true" />
                      Sign out
                    </button>
                  </div>
                </div>
              )}
              </div>
            </div>
          </div>
        </header>

        <div ref={pageContentRef} className="dashboard-page-content mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
          {description && <div className="dashboard-description mb-6 sm:hidden">
            <p className="text-xs text-[var(--muted)]">{description}</p>
          </div>}
          <div className="space-y-8"><OfflineNotice />{children}</div>
        </div>
      </main>
      {usesResidentMobileNavigation && <ResidentMobileNavigation />}
      <dialog
        ref={signOutDialogRef}
        aria-labelledby="sign-out-title"
        aria-describedby="sign-out-description"
        onClose={() => accountButtonRef.current?.focus()}
        className="sign-out-dialog print-hidden fixed inset-0 m-auto h-fit max-h-[85dvh] w-[calc(100%_-_2rem)] max-w-sm overflow-y-auto rounded-2xl border border-[var(--border)] bg-white p-5 text-center text-[var(--ink)] shadow-2xl backdrop:bg-slate-950/40 sm:p-6"
      >
        <div className="mx-auto mb-4 grid size-11 place-items-center rounded-xl bg-rose-50 text-rose-700">
          <LogOut size={21} aria-hidden="true" />
        </div>
        <h2 id="sign-out-title" className="text-lg font-black">Sign out?</h2>
        <p id="sign-out-description" className="mt-2 text-sm leading-relaxed text-[var(--muted)]">Are you sure you want to sign out of your account?</p>
        <form method="dialog" className="mt-6 flex flex-wrap justify-center gap-2">
          <button type="submit" className="rounded-lg border border-[var(--border)] px-4 py-2.5 text-sm font-bold hover:bg-[var(--app-bg)]">Cancel</button>
          <button type="button" onClick={confirmSignOut} className="rounded-lg bg-rose-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-rose-800">Sign out</button>
        </form>
      </dialog>
    </div>
  )
}

export function Panel({ accent, id, title, description, className = '', children }) {
  return (
    <section id={id} className={`${className} ${accent ? `collector-step-card collector-step-${accent}` : ''} rounded-2xl border border-[var(--border)] bg-white p-5 shadow-sm sm:p-6`}>
      <h2 className="capitalize text-lg font-black text-[var(--ink)]">{title}</h2>
      {description && <p className="mt-1 text-sm text-[var(--muted)]">{description}</p>}
      <div className="mt-5">{children}</div>
    </section>
  )
}

export function EmptyRow({ message }) {
  return <p className="rounded-lg bg-[var(--app-bg)] p-4 text-center text-sm text-[var(--muted)]">{message}</p>
}
