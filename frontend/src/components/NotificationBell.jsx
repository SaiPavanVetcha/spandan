import React, { useState, useEffect } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { Bell } from 'lucide-react'
import useAuthStore from '../stores/authStore'
import useSocketStore from '../stores/socketStore'
import { notificationApi } from '../lib/api'

export default function NotificationBell({ style = {} }) {
  const { user } = useAuthStore()
  const { socket } = useSocketStore()
  const navigate = useNavigate()
  const location = useLocation()
  const role = user?.role

  const [unreadCount, setUnreadCount] = useState(0)

  const fetchUnread = () => {
    if (role !== 'student') return
    notificationApi.getAll()
      .then((res) => {
        const count = Array.isArray(res?.notifications)
          ? res.notifications.length
          : (res?.unreadCount ?? 0)
        setUnreadCount(count)
      })
      .catch(() => {})
  }

  // Refetch on mount or route changes
  useEffect(() => {
    fetchUnread()
  }, [role, location.pathname])

  // Listen for socket events and custom window events
  useEffect(() => {
    if (role !== 'student') return

    const handleUpdate = () => {
      fetchUnread()
    }

    if (socket) {
      socket.on('notification:new', handleUpdate)
      socket.on('notification:updated', handleUpdate)
      socket.on('class:member-updated', handleUpdate)
    }

    window.addEventListener('spandan:notifications-changed', handleUpdate)

    return () => {
      if (socket) {
        socket.off('notification:new', handleUpdate)
        socket.off('notification:updated', handleUpdate)
        socket.off('class:member-updated', handleUpdate)
      }
      window.removeEventListener('spandan:notifications-changed', handleUpdate)
    }
  }, [socket, role])

  // Only render for students
  if (role !== 'student') return null

  return (
    <button
      type="button"
      data-tour="notifications-bell"
      onClick={() => navigate('/student/notifications')}
      aria-label="Notifications"
      title={unreadCount > 0 ? `Notifications (${unreadCount} unread)` : 'Notifications'}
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
      <Bell size={18} aria-hidden="true" />
      {unreadCount > 0 && (
        <span
          style={{
            position: 'absolute',
            top: -4,
            right: -4,
            minWidth: 16,
            height: 16,
            padding: '0 4px',
            borderRadius: 999,
            background: '#ef4444',
            color: '#fff',
            fontSize: '10px',
            fontWeight: 750,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            lineHeight: 1,
            boxShadow: '0 2px 4px rgba(0,0,0,0.25)',
            boxSizing: 'border-box'
          }}
        >
          {unreadCount > 99 ? '99+' : unreadCount}
        </span>
      )}
    </button>
  )
}
