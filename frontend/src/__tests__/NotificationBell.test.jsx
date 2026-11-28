import React from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import NotificationBell from '../components/NotificationBell'
import { notificationApi } from '../lib/api'

let mockUser = null
jest.mock('../stores/authStore', () => () => ({
  user: mockUser,
  token: 'mock-token'
}))

const mockSocket = {
  on: jest.fn(),
  off: jest.fn(),
  emit: jest.fn()
}
jest.mock('../stores/socketStore', () => () => ({
  socket: mockSocket
}))

const mockNavigate = jest.fn()
jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNavigate
}))

jest.mock('../lib/api', () => ({
  notificationApi: {
    getAll: jest.fn()
  }
}))

describe('NotificationBell', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    notificationApi.getAll.mockReset()
  })

  it('renders nothing for teacher role', () => {
    mockUser = { role: 'teacher', name: 'Prof Miller' }

    const { container } = render(
      <MemoryRouter>
        <NotificationBell />
      </MemoryRouter>
    )

    expect(container.firstChild).toBeNull()
    expect(notificationApi.getAll).not.toHaveBeenCalled()
  })

  it('renders nothing when user is not logged in', () => {
    mockUser = null

    const { container } = render(
      <MemoryRouter>
        <NotificationBell />
      </MemoryRouter>
    )

    expect(container.firstChild).toBeNull()
    expect(notificationApi.getAll).not.toHaveBeenCalled()
  })

  it('renders bell button for student, fetches unread, and navigates on click', async () => {
    mockUser = { role: 'student', name: 'Alice Smith' }
    notificationApi.getAll.mockResolvedValue({
      notifications: [{ _id: 'n1' }, { _id: 'n2' }],
      unreadCount: 2
    })

    render(
      <MemoryRouter>
        <NotificationBell />
      </MemoryRouter>
    )

    const bell = await screen.findByRole('button', { name: 'Notifications' })
    expect(bell).toBeInTheDocument()
    expect(bell).toHaveAttribute('data-tour', 'notifications-bell')

    // Badge showing unread count
    await waitFor(() => {
      expect(screen.getByText('2')).toBeInTheDocument()
    })

    // Click navigates to /student/notifications
    fireEvent.click(bell)
    expect(mockNavigate).toHaveBeenCalledWith('/student/notifications')
  })

  it('hides badge when unread count is 0', async () => {
    mockUser = { role: 'student', name: 'Alice Smith' }
    notificationApi.getAll.mockResolvedValue({
      notifications: [],
      unreadCount: 0
    })

    render(
      <MemoryRouter>
        <NotificationBell />
      </MemoryRouter>
    )

    const bell = await screen.findByRole('button', { name: 'Notifications' })
    expect(bell).toBeInTheDocument()

    // No badge rendered
    await waitFor(() => {
      expect(screen.queryByText('0')).not.toBeInTheDocument()
    })
  })

  it('refetches unread on socket and window events', async () => {
    mockUser = { role: 'student', name: 'Alice Smith' }
    notificationApi.getAll
      .mockResolvedValueOnce({ notifications: [{ _id: 'n1' }], unreadCount: 1 })
      .mockResolvedValueOnce({ notifications: [], unreadCount: 0 })

    render(
      <MemoryRouter>
        <NotificationBell />
      </MemoryRouter>
    )

    await screen.findByText('1')

    // Verify socket listener was registered
    expect(mockSocket.on).toHaveBeenCalledWith('notification:new', expect.any(Function))
    expect(mockSocket.on).toHaveBeenCalledWith('notification:updated', expect.any(Function))
    expect(mockSocket.on).toHaveBeenCalledWith('class:member-updated', expect.any(Function))

    // Trigger window event
    await act(async () => {
      window.dispatchEvent(new CustomEvent('spandan:notifications-changed'))
    })

    await waitFor(() => {
      expect(screen.queryByText('1')).not.toBeInTheDocument()
    })
  })
})
