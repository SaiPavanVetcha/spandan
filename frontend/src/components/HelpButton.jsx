import React from 'react'
import useHelpStore from '../stores/helpStore'
import useAuthStore from '../stores/authStore'
import useUnreadNotifications from '../hooks/useUnreadNotifications'
import { Info } from 'lucide-react'

// The ⓘ button shown in every logged-in page header (left of the theme toggle). Opens the help
// drawer, which picks the section for the current page. data-tour lets the dashboard tour point at it.
export default function HelpButton({ style = {} }) {
  const open = useHelpStore(s => s.open)
  const { user } = useAuthStore()
  const role = user?.role
  const { unreadCount } = useUnreadNotifications(role)

  return (
    <button
      type="button"
      data-tour="help-button"
      onClick={() => open()}
      aria-label="Help"
      title={unreadCount > 0 ? `Help — ${unreadCount} pending class invitation${unreadCount > 1 ? 's' : ''}` : 'Help — guide for this page (press ? anytime)'}
      style={{
        position: 'relative',
        padding: '8px 12px',
        background: 'var(--nav-hover)',
        color: 'var(--text-primary)',
        border: '1px solid var(--border-color)',
        borderRadius: '8px',
        fontSize: '14px',
        fontWeight: '600',
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        gap: '6px',
        ...style
      }}
    >
      <Info size={18} aria-hidden="true" />
      {role === 'student' && unreadCount > 0 && (
        <span
          data-testid="help-unread-dot"
          style={{
            position: 'absolute',
            top: 5,
            right: 5,
            width: 8,
            height: 8,
            borderRadius: '50%',
            background: '#ef4444',
            boxShadow: '0 0 0 2px var(--bg-card, #fff)'
          }}
        />
      )}
    </button>
  )
}
