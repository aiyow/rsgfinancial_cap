import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'

export default function RegistrationDropdown({
  id, label, placeholder, options, value, onChange, disabled, invalid,
}) {
  const labelId = useId()
  const listId = useId()
  const trigger = useRef(null)
  const popup = useRef(null)
  const list = useRef(null)
  const root = useRef(null)
  const search = useRef({ text: '', lastKeyAt: 0 })
  const [activeIndex, setActiveIndex] = useState(null)
  const open = activeIndex !== null && !disabled && options.length > 0
  const selectedIndex = options.findIndex(option => option.value === value)

  useEffect(() => {
    if (!open) return
    function closeOutside(event) {
      if (!root.current?.contains(event.target)) setActiveIndex(null)
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      search.current = { text: '', lastKeyAt: 0 }
    }
  }, [open])

  useLayoutEffect(() => {
    if (!open) return
    const anchor = trigger.current
    const menu = popup.current
    const rows = list.current
    // Put the menu above a dialog's scrolling area without changing its layout.
    menu.showPopover?.()
    const rowLimit = Number.parseFloat(getComputedStyle(rows).maxHeight)
    const menuFrameHeight = menu.offsetHeight - rows.offsetHeight
    const gap = 4
    const viewportInset = 8

    function position(event) {
      if (event?.target === rows) return
      const rect = anchor.getBoundingClientRect()
      const below = window.innerHeight - rect.bottom - gap - viewportInset
      const above = rect.top - gap - viewportInset
      const needed = Math.min(rows.scrollHeight, rowLimit) + menuFrameHeight
      const opensAbove = below < needed && above > below
      const available = opensAbove ? above : below
      rows.style.maxHeight = `${Math.min(rowLimit, Math.max(0, available - menuFrameHeight))}px`
      menu.style.width = `${rect.width}px`
      menu.style.left = `${rect.left}px`
      menu.style.top = opensAbove ? 'auto' : `${rect.bottom + gap}px`
      menu.style.bottom = opensAbove ? `${window.innerHeight - rect.top + gap}px` : 'auto'
    }

    position()
    window.addEventListener('resize', position)
    document.addEventListener('scroll', position, true)
    return () => {
      window.removeEventListener('resize', position)
      document.removeEventListener('scroll', position, true)
      if (menu.showPopover && menu.matches(':popover-open')) menu.hidePopover()
    }
  }, [open])

  useLayoutEffect(() => {
    if (!open) return
    const rows = list.current
    const option = rows.children[activeIndex]
    if (!option) return
    const boundary = rows.getBoundingClientRect()
    const row = option.getBoundingClientRect()
    if (row.top < boundary.top) rows.scrollTop += row.top - boundary.top
    else if (row.bottom > boundary.bottom) rows.scrollTop += row.bottom - boundary.bottom
  }, [open, activeIndex])

  function choose(index) {
    onChange(options[index].value)
    setActiveIndex(null)
    trigger.current.focus()
  }

  function handleKey(event) {
    const { key } = event
    if (open && /^[a-z0-9]$/i.test(key) && !event.altKey && !event.ctrlKey && !event.metaKey) {
      const now = Date.now()
      const text = (now - search.current.lastKeyAt < 650 ? search.current.text + key : key).toLowerCase()
      search.current = { text, lastKeyAt: now }
      const match = options.findIndex(option => (option.searchText ?? option.label).toLowerCase().startsWith(text))
      if (match >= 0) setActiveIndex(match)
      return
    }
    if (!open && !['ArrowDown', 'ArrowUp'].includes(key)) return
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape', 'Enter', ' '].includes(key)) return
    event.preventDefault()
    if (!open) {
      setActiveIndex(selectedIndex < 0 ? 0 : selectedIndex)
    } else if (key === 'Escape') {
      event.stopPropagation()
      setActiveIndex(null)
    } else if (key === 'Enter' || key === ' ') {
      choose(activeIndex)
    } else if (key === 'Home' || key === 'End') {
      setActiveIndex(key === 'Home' ? 0 : options.length - 1)
    } else {
      const offset = key === 'ArrowDown' ? 1 : -1
      setActiveIndex(Math.max(0, Math.min(options.length - 1, activeIndex + offset)))
    }
  }

  return (
    <div ref={root} className="relative min-w-0" onBlur={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setActiveIndex(null)
    }}>
      <span id={labelId} className="block text-sm font-semibold">{label}</span>
      <button id={id} ref={trigger} type="button" role="combobox" aria-labelledby={labelId} aria-required="true"
        aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${activeIndex}` : undefined} aria-invalid={invalid || undefined}
        disabled={disabled || !options.length} onKeyDown={handleKey}
        onClick={() => setActiveIndex(open ? null : Math.max(0, selectedIndex))}
        className="mt-1.5 flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-white px-3 py-2 text-left text-sm outline-none transition-colors hover:border-emerald-400 focus-visible:ring-2 focus-visible:ring-emerald-600 disabled:opacity-50 aria-expanded:border-emerald-500 aria-expanded:bg-emerald-50/50 aria-invalid:border-red-500">
        <span className={selectedIndex < 0 ? 'text-slate-600' : 'font-medium text-[var(--ink)]'}>
          {options[selectedIndex]?.label ?? placeholder}
        </span>
        <ChevronDown size={16} aria-hidden="true" className={`shrink-0 ${open ? 'rotate-180 text-emerald-700' : 'text-slate-500'}`} />
      </button>
      {open && (
        <div ref={popup} popover="manual" className="fixed inset-auto z-50 m-0 rounded-lg border border-emerald-200 bg-white p-1 shadow-lg">
          <ul ref={list} id={listId} role="listbox" aria-labelledby={labelId}
            className="max-h-[13.75rem] overflow-y-auto overscroll-contain">
            {options.map((option, index) => (
              <li key={option.value} id={`${listId}-${index}`} role="option" aria-selected={selectedIndex === index}
                onMouseDown={event => event.preventDefault()} onClick={() => choose(index)}
                className={`flex h-11 cursor-pointer items-center justify-between gap-2 rounded-md px-3 text-sm hover:bg-emerald-50 ${index === activeIndex ? 'bg-emerald-50' : ''} ${selectedIndex === index ? 'font-semibold text-emerald-800' : 'text-slate-800'}`}>
                <span>{option.label}</span>
                {selectedIndex === index && <Check size={16} aria-hidden="true" className="shrink-0" />}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

