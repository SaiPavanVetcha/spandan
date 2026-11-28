import { useState, useEffect, useCallback } from 'react'
import useSocketStore from '../stores/socketStore'
import { notificationApi } from '../lib/api'

export default function useUnreadNotifications(role) {
  const [unreadCount, setUnreadCount] = useState(0)
  const { socket } = useSocketStore()

  const refresh = useCallback(() => {
    if (role !== 'student') {
      setUnreadCount(0)
      return
    }
    notificationApi?.getAll?.()
      ?.then((res) => {
        const count = Array.isArray(res?.notifications)
          ? res.notifications.length
          : (res?.unreadCount ?? 0)
        setUnreadCount(count)
      })
      ?.catch(() => {})
  }, [role])

  useEffect(() => {
    refresh()
  }, [refresh])

  useEffect(() => {
    if (role !== 'student') return

    const handleUpdate = () => {
      refresh()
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
  }, [socket, role, refresh])

  return { unreadCount, setUnreadCount, refresh }
}
