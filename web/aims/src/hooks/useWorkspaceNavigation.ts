import { useCallback, useEffect, useRef, useState } from 'react'

const preferenceKey = 'aims-web-sidebar-collapsed'

function readPreference() {
  try {
    return localStorage.getItem(preferenceKey) === 'true'
  } catch {
    return false
  }
}

export function useWorkspaceNavigation(drawerQuery: string) {
  const [narrow, setNarrow] = useState(() => window.matchMedia(drawerQuery).matches)
  const [open, setOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(readPreference)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const drawerOpen = narrow && open
  const desktopCollapsed = !narrow && collapsed
  const expanded = narrow ? drawerOpen : !collapsed

  const closeDrawer = useCallback(() => {
    setOpen(false)
    if (drawerOpen) requestAnimationFrame(() => toggleRef.current?.focus())
  }, [drawerOpen])

  useEffect(() => {
    const media = window.matchMedia(drawerQuery)
    const update = () => {
      setNarrow(media.matches)
      if (!media.matches) setOpen(false)
    }
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [drawerQuery])

  useEffect(() => {
    if (!drawerOpen) return
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeDrawer()
    }
    document.addEventListener('keydown', handleKey)
    return () => {
      document.body.style.overflow = overflow
      document.removeEventListener('keydown', handleKey)
    }
  }, [closeDrawer, drawerOpen])

  function toggle() {
    if (narrow) {
      setOpen(true)
      return
    }
    const next = !collapsed
    setCollapsed(next)
    try {
      localStorage.setItem(preferenceKey, String(next))
    } catch {
      // The sidebar can still be toggled when browser storage is unavailable.
    }
  }

  const label = narrow ? 'Open navigation' : expanded ? 'Collapse sidebar' : 'Expand sidebar'

  return { closeDrawer, closeRef, desktopCollapsed, drawerOpen, expanded, label, toggle, toggleRef }
}
