import { useEffect, useId, useRef, useState } from 'react'
import { ChevronDown, Search } from 'lucide-react'

export default function OccupancyUnitPicker({ units, selectedUnit, onSelect, disabled, label = 'Unit' }) {
  const id = useId()
  const listId = id + '-units'
  const listRef = useRef(null)
  const activeRef = useRef(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(-1)
  const selection = selectedUnit ? 'Unit ' + selectedUnit.unitNumber : ''
  const search = query.trim().toLowerCase()
  const matches = units?.filter(unit => ('Unit ' + unit.unitNumber).toLowerCase().includes(search)) ?? []
  const activeUnit = matches[activeIndex]
  const expanded = open && !disabled

  useEffect(() => {
    const list = listRef.current
    const row = activeRef.current
    if (!list || !row) return
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop
    const bottom = row.offsetTop + row.offsetHeight
    if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight
  }, [activeUnit, expanded])

  function openList() {
    if (open) return
    setQuery('')
    setActiveIndex(-1)
    setOpen(true)
  }

  function choose(unit) {
    setOpen(false)
    if (unit.id !== selectedUnit?.id) onSelect(String(unit.id))
  }

  function navigate(event) {
    if (event.key === 'Escape' && expanded) {
      event.preventDefault()
      setOpen(false)
    }
    if (event.key === 'Enter' && expanded && (activeUnit || matches.length === 1)) {
      event.preventDefault()
      choose(activeUnit ?? matches[0])
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const down = event.key === 'ArrowDown'
    if (!expanded) {
      openList()
      setActiveIndex(down ? 0 : (units?.length ?? 0) - 1)
    } else if (matches.length) {
      const next = activeIndex < 0 ? (down ? 0 : matches.length - 1) : activeIndex + (down ? 1 : -1)
      setActiveIndex(Math.max(0, Math.min(matches.length - 1, next)))
    }
  }

  return (
    <div className="relative min-w-0">
      <label htmlFor={id} className="mb-1.5 block text-sm font-semibold">{label}</label>
      <div className="relative">
        <Search size={16} aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
        <input id={id} role="combobox" aria-autocomplete="list" aria-expanded={expanded}
          aria-controls={expanded ? listId : undefined} aria-activedescendant={expanded && activeUnit ? listId + '-' + activeUnit.id : undefined}
          autoComplete="off" disabled={disabled} value={expanded ? query : selection}
          placeholder={units ? selection || 'Search or select a unit' : 'Loading units…'}
          onFocus={openList} onClick={openList} onBlur={() => setOpen(false)} onKeyDown={navigate}
          onChange={event => { setQuery(event.target.value); setActiveIndex(0); setOpen(true); if (listRef.current) listRef.current.scrollTop = 0 }}
          className="w-full min-w-0 rounded-xl border border-[var(--border)] bg-white py-2.5 pl-10 pr-9 text-sm text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-emerald-600 disabled:bg-slate-100" />
        <ChevronDown size={16} aria-hidden="true" className={'pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-[var(--muted)] ' + (expanded ? 'rotate-180' : '')} />
      </div>
      {expanded && (
        <div className="absolute inset-x-0 top-[calc(100%+4px)] z-30 rounded-xl border border-[var(--border)] bg-white p-1 shadow-lg">
          <div id={listId} ref={listRef} role="listbox" aria-label="Units" className="relative max-h-[12.5rem] overflow-y-auto overscroll-contain">
            {matches.map((unit, index) => (
              <button key={unit.id} id={listId + '-' + unit.id} ref={index === activeIndex ? activeRef : null}
                type="button" role="option" tabIndex={-1} aria-selected={unit.id === selectedUnit?.id}
                onMouseDown={event => event.preventDefault()} onClick={() => choose(unit)}
                className={'flex h-10 w-full items-center justify-between gap-2 rounded-md px-3 text-left text-sm hover:bg-[var(--app-bg)] '
                  + (index === activeIndex ? 'bg-emerald-50 text-emerald-900' : '')}>
                <span className="truncate font-semibold">Unit {unit.unitNumber}</span>
                {unit.floor != null && unit.floor !== '' && <span className="shrink-0 text-xs text-[var(--muted)]">Floor {unit.floor}</span>}
              </button>
            ))}
          </div>
          {!matches.length && <p role="status" className="px-3 py-2 text-sm text-[var(--muted)]">No units match your search.</p>}
        </div>
      )}
    </div>
  )
}
