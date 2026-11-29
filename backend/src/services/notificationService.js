import { Notification, Class, ClassMember, ClassInvite, User } from '../models/index.js'
import { getStudentClasses } from './classService.js'

export const getStudentNotifications = async (studentId) => {
  const notifications = await Notification.find({
    userId: studentId,
    status: 'pending'
  })
    .sort({ createdAt: -1 })
    .populate('fromUserId', 'name email profileImage')
    .populate('classId', 'name code isActive')
    .lean()

  const unreadCount = notifications.filter(n => !n.readAt).length

  return {
    notifications: notifications.map(n => ({
      _id: n._id,
      type: n.type,
      status: n.status,
      readAt: n.readAt,
      createdAt: n.createdAt,
      class: n.classId ? {
        _id: n.classId._id,
        name: n.classId.name,
        code: n.classId.code,
        isActive: n.classId.isActive !== false
      } : null,
      teacher: n.fromUserId ? {
        _id: n.fromUserId._id,
        name: n.fromUserId.name,
        email: n.fromUserId.email
      } : null,
      payload: n.payload || {}
    })),
    unreadCount
  }
}

export const acceptNotification = async (notificationId, studentId) => {
  const notification = await Notification.findOne({
    _id: notificationId,
    userId: studentId,
    status: 'pending'
  })

  if (!notification) {
    const err = new Error('Notification not found or already processed')
    err.status = 404
    throw err
  }

  const cls = await Class.findById(notification.classId)
  if (!cls) {
    const err = new Error('Class no longer exists')
    err.status = 404
    throw err
  }

  if (cls.isActive === false) {
    const err = new Error('This class is archived and can no longer be joined')
    err.status = 400
    throw err
  }

  const studentUser = await User.findById(studentId).select('email').lean()
  const studentEmail = studentUser?.email?.toLowerCase().trim()

  const invite = await ClassInvite.findOne({
    classId: cls._id,
    $or: [
      { studentId },
      ...(studentEmail ? [{ email: studentEmail }] : [])
    ],
    status: 'pending'
  })

  const now = new Date()
  if (invite) {
    invite.status = 'accepted'
    invite.resolvedAt = now
    invite.studentId = studentId
    await invite.save()
  }

  let member = await ClassMember.findOne({
    classId: cls._id,
    studentId
  })

  const officialInvitedAt = invite?.invitedAt || member?.invitedAt || now

  if (member) {
    member.status = 'active'
    member.invitedAt = officialInvitedAt
    member.joinedAt = member.joinedAt || now
    member.approvedAt = now
    await member.save()
  } else {
    member = await ClassMember.create({
      classId: cls._id,
      studentId,
      status: 'active',
      invitedAt: officialInvitedAt,
      joinedAt: now,
      approvedAt: now
    })
  }

  notification.status = 'accepted'
  notification.readAt = now
  await notification.save()

  const updatedClasses = await getStudentClasses(studentId).catch(() => [])

  return {
    success: true,
    message: 'Class invite accepted successfully',
    class: cls,
    member,
    classes: updatedClasses
  }
}

export const declineNotification = async (notificationId, studentId) => {
  const notification = await Notification.findOne({
    _id: notificationId,
    userId: studentId,
    status: 'pending'
  })

  if (!notification) {
    const err = new Error('Notification not found or already processed')
    err.status = 404
    throw err
  }

  const now = new Date()
  notification.status = 'declined'
  notification.readAt = now
  await notification.save()

  const studentUser = await User.findById(studentId).select('email').lean()
  const studentEmail = studentUser?.email?.toLowerCase().trim()

  const invite = await ClassInvite.findOne({
    classId: notification.classId,
    $or: [
      { studentId },
      ...(studentEmail ? [{ email: studentEmail }] : [])
    ],
    status: 'pending'
  })

  if (invite) {
    invite.status = 'declined'
    invite.resolvedAt = now
    await invite.save()
  }

  const member = await ClassMember.findOne({
    classId: notification.classId,
    studentId
  })

  if (member && member.status === 'invited') {
    member.status = 'declined'
    member.declinedAt = now
    await member.save()
  }

  return {
    success: true,
    message: 'Invite declined',
    classId: notification.classId
  }
}

export const markNotificationAsRead = async (notificationId, studentId) => {
  const notification = await Notification.findOneAndUpdate(
    { _id: notificationId, userId: studentId },
    { readAt: new Date() },
    { new: true }
  )
  return notification
}
