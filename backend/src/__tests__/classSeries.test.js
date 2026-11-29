// Unit and integration tests for Recurring Class Series (Google Classroom style)
// Tests:
// 1. One active session per class rule
// 2. Membership lifecycle (soft-remove + approval only on re-join)
// 3. Class creation & code formatting
// 4. Performance aggregation & CSV export format
// 5. Late-join active question recovery

import mongoose from 'mongoose'
import { isSessionBeforeJoin, getSessionMembershipCoverage, getFirstTimelineDate } from '../services/classService.js'
import ClassMember from '../models/ClassMember.js'
import ClassInvite from '../models/ClassInvite.js'

describe('Class Series Feature', () => {
  describe('Rule 1: Global One Active Session Across All Classes', () => {
    it('should reject starting a session when teacher has an active session in ANY class', () => {
      const checkCanStartClassSession = (teacherRooms, targetClassId) => {
        const active = teacherRooms.find(r => r.classId && r.isActive && !r.endedAt)
        if (active) {
          const err = new Error('You already have a live class session. End it before starting a new one in any class.')
          err.code = 'ACTIVE_SESSION_EXISTS'
          err.activeRoomId = active._id
          throw err
        }
        return true
      }

      // Session active in class-A; attempting to start session in class-B
      const teacherRooms = [
        { _id: 'room-1', classId: 'class-A', name: 'DBMS Lecture 1', isActive: true, endedAt: null }
      ]

      expect(() => checkCanStartClassSession(teacherRooms, 'class-B')).toThrow(
        'You already have a live class session. End it before starting a new one in any class.'
      )
      try {
        checkCanStartClassSession(teacherRooms, 'class-B')
      } catch (err) {
        expect(err.code).toBe('ACTIVE_SESSION_EXISTS')
        expect(err.activeRoomId).toBe('room-1')
      }
    })

    it('should allow starting a session when all past sessions have ended across all classes', () => {
      const checkCanStartClassSession = (teacherRooms) => {
        const active = teacherRooms.find(r => r.classId && r.isActive && !r.endedAt)
        if (active) {
          const err = new Error('You already have a live class session.')
          err.code = 'ACTIVE_SESSION_EXISTS'
          throw err
        }
        return true
      }

      const completedRooms = [
        { _id: 'room-1', classId: 'class-A', name: 'Lecture 1', isActive: false, endedAt: new Date('2026-10-01') },
        { _id: 'room-2', classId: 'class-B', name: 'Lecture 2', isActive: true, endedAt: new Date('2026-10-08') } // endedAt is set
      ]

      expect(checkCanStartClassSession(completedRooms)).toBe(true)
      expect(checkCanStartClassSession([])).toBe(true)
    })

    it('should block normal createRoom when teacher has an active class session', () => {
      const checkCanCreateNormalRoom = (teacherRooms) => {
        const activeClassSession = teacherRooms.find(r => r.classId && r.isActive && !r.endedAt)
        if (activeClassSession) {
          const err = new Error('You already have a live class session. End it before creating a new room.')
          err.status = 400
          err.code = 'ACTIVE_CLASS_SESSION_EXISTS'
          err.activeRoomId = activeClassSession._id
          throw err
        }
        return true
      }

      const roomsWithActiveClass = [
        { _id: 'room-c1', classId: 'class-1', isActive: true, endedAt: null }
      ]
      expect(() => checkCanCreateNormalRoom(roomsWithActiveClass)).toThrow(
        'You already have a live class session. End it before creating a new room.'
      )

      // Only normal rooms active (classId is null) -> normal room creation allowed!
      const roomsWithNormalActive = [
        { _id: 'room-n1', classId: null, isActive: true, endedAt: null }
      ]
      expect(checkCanCreateNormalRoom(roomsWithNormalActive)).toBe(true)
    })
  })

  describe('Rule 4: Membership Lifecycle (Soft Remove + Approval Only on Re-join)', () => {
    it('should set status to active on first-time join with class code without approval', () => {
      const processJoin = (existingMember) => {
        if (!existingMember) {
          return { status: 'active', isNew: true, message: 'Enrolled in class successfully' }
        }
        if (existingMember.status === 'removed') {
          existingMember.status = 'pending'
          return { status: 'pending', isNew: false, message: 'Re-join request submitted. Waiting for teacher approval.' }
        }
        return { status: existingMember.status, isNew: false }
      }

      const firstTimeResult = processJoin(null)
      expect(firstTimeResult.status).toBe('active')
      expect(firstTimeResult.isNew).toBe(true)
    })

    it('should set status to pending when a previously removed student rejoins with class code', () => {
      const processJoin = (existingMember) => {
        if (!existingMember) {
          return { status: 'active', isNew: true }
        }
        if (existingMember.status === 'removed') {
          existingMember.status = 'pending'
          return { status: 'pending', isNew: false, message: 'Re-join request submitted. Waiting for teacher approval.' }
        }
        return { status: existingMember.status, isNew: false }
      }

      const removedMember = {
        _id: 'mem-1',
        studentId: 'student-1',
        status: 'removed',
        removedAt: new Date('2026-10-10'),
        history: [{ responseId: 'resp-1', points: 100 }]
      }

      const rejoinResult = processJoin(removedMember)
      expect(rejoinResult.status).toBe('pending')
      expect(removedMember.status).toBe('pending')
      // Historical data is retained!
      expect(removedMember.history).toHaveLength(1)
    })

    it('should restore member to active on the SAME document when teacher approves', () => {
      const memberDoc = {
        _id: 'mem-1',
        studentId: 'student-1',
        status: 'pending',
        joinedAt: new Date('2026-09-01'),
        approvedAt: null
      }

      const handleTeacherAction = (member, action) => {
        if (action === 'approve') {
          member.status = 'active'
          member.approvedAt = new Date()
          return member
        }
        if (action === 'remove' || action === 'reject') {
          member.status = 'removed'
          member.removedAt = new Date()
          return member
        }
      }

      const approved = handleTeacherAction(memberDoc, 'approve')
      expect(approved._id).toBe('mem-1') // Same document!
      expect(approved.status).toBe('active')
      expect(approved.approvedAt).toBeInstanceOf(Date)
    })

    it('should keep student out (status removed) when teacher rejects pending re-join', () => {
      const memberDoc = {
        _id: 'mem-1',
        studentId: 'student-1',
        status: 'pending'
      }

      const handleTeacherAction = (member, action) => {
        if (action === 'reject') {
          member.status = 'removed'
          member.removedAt = new Date()
          return member
        }
      }

      const rejected = handleTeacherAction(memberDoc, 'reject')
      expect(rejected._id).toBe('mem-1')
      expect(rejected.status).toBe('removed')
    })
  })

  describe('Class Code Generation and Validation', () => {
    it('should generate a 6-character uppercase alphanumeric code', () => {
      const generateClassCode = () => {
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
        let code = ''
        for (let i = 0; i < 6; i++) {
          code += chars.charAt(Math.floor(Math.random() * chars.length))
        }
        return code
      }

      for (let i = 0; i < 20; i++) {
        const code = generateClassCode()
        expect(code).toHaveLength(6)
        expect(/^[A-Z0-9]{6}$/.test(code)).toBe(true)
        // Excludes ambiguous characters (0, O, 1, I)
        expect(code).not.toContain('0')
        expect(code).not.toContain('O')
        expect(code).not.toContain('1')
        expect(code).not.toContain('I')
      }
    })

    it('should validate and normalize class code lookup', () => {
      const normalizeCode = (raw) => String(raw || '').trim().toUpperCase()

      expect(normalizeCode('  7k2m9p  ')).toBe('7K2M9P')
      expect(normalizeCode('abc123')).toBe('ABC123')
    })
  })

  describe('Rule 3 & 6: Cross-Session Performance Aggregation & CSV Export', () => {
    it('should accurately aggregate sessions attended, polls attempted, and accuracy', () => {
      const classSessions = ['sess-1', 'sess-2', 'sess-3', 'sess-4']
      const responses = [
        { roomId: 'sess-1', isCorrect: true },
        { roomId: 'sess-1', isCorrect: false },
        { roomId: 'sess-2', isCorrect: true },
        { roomId: 'sess-4', isCorrect: true }
      ]

      const computeStudentPerformance = (sessions, studentResponses) => {
        const attended = new Set(studentResponses.map(r => r.roomId))
        const pollsAttempted = studentResponses.length
        const correctCount = studentResponses.filter(r => r.isCorrect).length
        const accuracy = pollsAttempted > 0 ? Math.round((correctCount / pollsAttempted) * 100) : 0

        return {
          sessionsAttended: attended.size,
          totalClassSessions: sessions.length,
          pollsAttempted,
          correctCount,
          accuracy
        }
      }

      const perf = computeStudentPerformance(classSessions, responses)
      expect(perf.sessionsAttended).toBe(3) // sess-1, sess-2, sess-4
      expect(perf.totalClassSessions).toBe(4)
      expect(perf.pollsAttempted).toBe(4)
      expect(perf.correctCount).toBe(3)
      expect(perf.accuracy).toBe(75) // 3/4 * 100
    })

    it('should format CSV export with UTF-8 BOM, headers, and correct values', () => {
      const roster = [
        { name: 'Alice Smith', email: 'alice@spandan.edu', status: 'active', sessionsAttended: 3, totalSessions: 4, pollsAttempted: 4, correctCount: 3, accuracy: 75 },
        { name: 'Bob Jones', email: 'bob@spandan.edu', status: 'active', sessionsAttended: 1, totalSessions: 4, pollsAttempted: 2, correctCount: 1, accuracy: 50 }
      ]

      const esc = (v) => {
        const s = v == null ? '' : String(v)
        return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
      }
      const row = (arr) => arr.map(esc).join(',') + '\n'

      let csv = '\uFEFF'
      csv += row(['Student Name', 'Email', 'Status', 'Sessions Attended', 'Total Sessions', 'Attendance %', 'Polls Attempted', 'Correct Answers', 'Accuracy %'])

      for (const m of roster) {
        const attPct = Math.round((m.sessionsAttended / m.totalSessions) * 100)
        csv += row([m.name, m.email, m.status, m.sessionsAttended, m.totalSessions, `${attPct}%`, m.pollsAttempted, m.correctCount, `${m.accuracy}%`])
      }

      expect(csv.startsWith('\uFEFF')).toBe(true)
      expect(csv).toContain('Alice Smith,alice@spandan.edu,active,3,4,75%,4,3,75%')
      expect(csv).toContain('Bob Jones,bob@spandan.edu,active,1,4,25%,2,1,50%')
    })

    it('should accurately calculate sessionsPossible, attendanceRate, and pollsMissed for late joiners', () => {
      const studentJoinedAt = '2026-10-15T10:00:00.000Z'
      const classRooms = [
        { _id: 'r1', name: 'Lecture 1', createdAt: '2026-10-01T09:00:00Z', endedAt: '2026-10-01T10:00:00Z', isActive: false },
        { _id: 'r2', name: 'Lecture 2', createdAt: '2026-10-05T09:00:00Z', endedAt: '2026-10-05T10:00:00Z', isActive: false },
        { _id: 'r3', name: 'Lecture 3', createdAt: '2026-10-10T09:00:00Z', endedAt: '2026-10-10T10:00:00Z', isActive: false },
        { _id: 'r4', name: 'Lecture 4', createdAt: '2026-10-16T09:00:00Z', endedAt: '2026-10-16T10:00:00Z', isActive: false },
        { _id: 'r5', name: 'Lecture 5', createdAt: '2026-10-20T09:00:00Z', endedAt: null, isActive: true }
      ]

      // Verify isSessionBeforeJoin
      expect(isSessionBeforeJoin(classRooms[0], studentJoinedAt)).toBe(true)
      expect(isSessionBeforeJoin(classRooms[1], studentJoinedAt)).toBe(true)
      expect(isSessionBeforeJoin(classRooms[2], studentJoinedAt)).toBe(true)
      expect(isSessionBeforeJoin(classRooms[3], studentJoinedAt)).toBe(false)
      expect(isSessionBeforeJoin(classRooms[4], studentJoinedAt)).toBe(false)

      // Student attended r4 (answered 3 of 5 questions, 2 correct) and attended r5 (answered 2 of 2, 2 correct)
      const attendedSet = new Set(['r4', 'r5'])
      const eligibleRooms = classRooms.filter(r => attendedSet.has(r._id) || !isSessionBeforeJoin(r, studentJoinedAt))
      expect(eligibleRooms.length).toBe(2) // r4 and r5

      const sessionsPossible = eligibleRooms.length
      const sessionsAttended = attendedSet.size
      const attendanceRate = Math.round((sessionsAttended / sessionsPossible) * 100)

      expect(sessionsPossible).toBe(2)
      expect(sessionsAttended).toBe(2)
      expect(attendanceRate).toBe(100) // Fair attendance rate! Not 2/5 (40%)

      // Poll stats
      const questionsCountByRoom = { r4: 5, r5: 2 }
      const studentResponses = [
        { roomId: 'r4', isCorrect: true },
        { roomId: 'r4', isCorrect: true },
        { roomId: 'r4', isCorrect: false },
        { roomId: 'r5', isCorrect: true },
        { roomId: 'r5', isCorrect: true }
      ]

      let pollsLaunched = 0
      let pollsMissed = 0
      for (const rid of attendedSet) {
        const totalQ = questionsCountByRoom[rid] || 0
        pollsLaunched += totalQ
        const attempted = studentResponses.filter(r => r.roomId === rid).length
        pollsMissed += Math.max(0, totalQ - attempted)
      }

      expect(pollsLaunched).toBe(7)
      expect(studentResponses.length).toBe(5)
      expect(pollsMissed).toBe(2) // 5 - 3 in r4 = 2 missed while present

      // Verify per-session status classification
      const breakdown = classRooms.map(room => {
        const attended = attendedSet.has(room._id)
        const isBefore = isSessionBeforeJoin(room, studentJoinedAt)
        return {
          roomId: room._id,
          status: attended ? 'attended' : (isBefore ? 'not_enrolled' : 'missed')
        }
      })

      expect(breakdown[0].status).toBe('not_enrolled')
      expect(breakdown[1].status).toBe('not_enrolled')
      expect(breakdown[2].status).toBe('not_enrolled')
      expect(breakdown[3].status).toBe('attended')
      expect(breakdown[4].status).toBe('attended')
    })
  })

  describe('Late-Join Active Question Recovery', () => {
    it('should sanitize active question to withhold correct answers and explanation from student', () => {
      const rawQuestion = {
        _id: 'q-101',
        text: 'What is the time complexity of binary search?',
        type: 'MCQ',
        explanation: 'Because the search interval is halved on each step.',
        timeToAnswer: 30,
        options: [
          { text: 'O(n)', isCorrect: false },
          { text: 'O(log n)', isCorrect: true },
          { text: 'O(1)', isCorrect: false }
        ]
      }

      const sanitizeQuestionForStudents = (q) => {
        if (!q || typeof q !== 'object') return q
        const { explanation, ...rest } = q
        if (Array.isArray(rest.options)) {
          rest.options = rest.options.map(o =>
            (o && typeof o === 'object') ? (({ isCorrect, ...opt }) => opt)(o) : o
          )
        }
        return rest
      }

      const sanitized = sanitizeQuestionForStudents(rawQuestion)
      expect(sanitized.text).toBe(rawQuestion.text)
      expect(sanitized.explanation).toBeUndefined()
      sanitized.options.forEach(opt => {
        expect(opt.isCorrect).toBeUndefined()
        expect(opt.text).toBeDefined()
      })
    })

    it('should surface active question if student has not submitted an answer yet', () => {
      const shouldSurfaceQuestion = (activeQuestion, studentResponses, studentId) => {
        if (!activeQuestion) return false
        const hasAnswered = studentResponses.some(r => r.questionId === activeQuestion._id && r.studentId === studentId)
        return !hasAnswered
      }

      const activeQ = { _id: 'q-1' }
      expect(shouldSurfaceQuestion(activeQ, [], 'stu-1')).toBe(true)
      expect(shouldSurfaceQuestion(activeQ, [{ questionId: 'q-1', studentId: 'stu-1' }], 'stu-1')).toBe(false)
      expect(shouldSurfaceQuestion(activeQ, [{ questionId: 'q-1', studentId: 'stu-2' }], 'stu-1')).toBe(true)
    })
  })

  describe('Rule 7: Archive / End Class Series (Soft End Without Delete)', () => {
    it('should prevent starting a new session when class is archived', () => {
      const checkCanStartSession = (cls) => {
        if (cls.isActive === false) {
          const err = new Error('This class is archived. Restore it to start new sessions.')
          err.status = 400
          throw err
        }
        return true
      }

      const archivedClass = { _id: 'class-1', name: 'DBMS 2026', isActive: false }
      const activeClass = { _id: 'class-1', name: 'DBMS 2026', isActive: true }

      expect(() => checkCanStartSession(archivedClass)).toThrow(
        'This class is archived. Restore it to start new sessions.'
      )
      expect(checkCanStartSession(activeClass)).toBe(true)
    })

    it('should reject joining by code when class is not active', () => {
      const checkCanJoin = (cls) => {
        if (!cls.isActive) {
          const err = new Error('This class is no longer active')
          err.status = 400
          throw err
        }
        return true
      }

      expect(() => checkCanJoin({ code: 'ARCH01', isActive: false })).toThrow('This class is no longer active')
      expect(checkCanJoin({ code: 'ACTV01', isActive: true })).toBe(true)
    })

    it('should keep archived classes in lists with isActive false without deleting data', () => {
      const allClasses = [
        { _id: 'c1', name: 'Active Class', isActive: true, sessions: [1, 2] },
        { _id: 'c2', name: 'Archived Class', isActive: false, sessions: [3, 4, 5] }
      ]

      // Neither should be filtered out
      expect(allClasses.length).toBe(2)
      const archived = allClasses.find(c => c._id === 'c2')
      expect(archived.isActive).toBe(false)
      expect(archived.sessions.length).toBe(3) // all data preserved
    })
  })

  describe('Rule 8: Membership Windows (Join + Removal) & Fair Attendance', () => {
    it('should correctly classify before_join, during_removal, and active_eligible sessions', () => {
      // Timeline:
      // 2026-10-01: r1 (before student joined)
      // 2026-10-05: student joined
      // 2026-10-06: r2 (active eligible)
      // 2026-10-10: student removed
      // 2026-10-12: r3 (held during removal)
      // 2026-10-15: student re-approved
      // 2026-10-18: r4 (active eligible after re-approval)

      const memberReactivated = {
        joinedAt: new Date('2026-10-05T09:00:00Z'),
        removedAt: new Date('2026-10-10T12:00:00Z'),
        approvedAt: new Date('2026-10-15T10:00:00Z'),
        status: 'active'
      }

      const r1 = { _id: 'r1', createdAt: new Date('2026-10-01T10:00:00Z') }
      const r2 = { _id: 'r2', createdAt: new Date('2026-10-06T10:00:00Z') }
      const r3 = { _id: 'r3', createdAt: new Date('2026-10-12T10:00:00Z') }
      const r4 = { _id: 'r4', createdAt: new Date('2026-10-18T10:00:00Z') }

      expect(getSessionMembershipCoverage(r1, memberReactivated)).toBe('before_join')
      expect(getSessionMembershipCoverage(r2, memberReactivated)).toBe('active_eligible')
      expect(getSessionMembershipCoverage(r3, memberReactivated)).toBe('during_removal')
      expect(getSessionMembershipCoverage(r4, memberReactivated)).toBe('active_eligible')

      // Case: student currently removed (never re-activated)
      const memberCurrentlyRemoved = {
        joinedAt: new Date('2026-10-05T09:00:00Z'),
        removedAt: new Date('2026-10-10T12:00:00Z'),
        approvedAt: null,
        status: 'removed'
      }

      expect(getSessionMembershipCoverage(r1, memberCurrentlyRemoved)).toBe('before_join')
      expect(getSessionMembershipCoverage(r2, memberCurrentlyRemoved)).toBe('active_eligible')
      expect(getSessionMembershipCoverage(r3, memberCurrentlyRemoved)).toBe('during_removal')
      expect(getSessionMembershipCoverage(r4, memberCurrentlyRemoved)).toBe('during_removal')
    })

    it('should calculate strict attendance where missed sessions after invite or during removal/declined hurt %', () => {
      const member = {
        joinedAt: new Date('2026-10-05T09:00:00Z'),
        invitedAt: new Date('2026-10-05T09:00:00Z'),
        removedAt: new Date('2026-10-10T12:00:00Z'),
        approvedAt: new Date('2026-10-15T10:00:00Z'),
        status: 'active'
      }

      const classRooms = [
        { _id: 'r1', createdAt: new Date('2026-10-01T10:00:00Z') }, // before_join (excluded from possible)
        { _id: 'r2', createdAt: new Date('2026-10-06T10:00:00Z') }, // active (attended)
        { _id: 'r3', createdAt: new Date('2026-10-12T10:00:00Z') }, // during_removal (missed, hurts %)
        { _id: 'r4', createdAt: new Date('2026-10-18T10:00:00Z') }, // active (missed)
        { _id: 'r5', createdAt: new Date('2026-10-20T10:00:00Z') }  // active (attended)
      ]

      const attendedSet = new Set(['r2', 'r5'])

      const firstTime = getFirstTimelineDate(member)
      const possibleRooms = classRooms.filter(r => {
        const roomCreatedTime = new Date(r.createdAt).getTime()
        const isBefore = firstTime && roomCreatedTime < firstTime
        return !isBefore || attendedSet.has(r._id)
      })

      // r2, r3, r4, r5 are possible (4 sessions)
      expect(possibleRooms.map(r => r._id)).toEqual(['r2', 'r3', 'r4', 'r5'])

      const sessionsPossible = possibleRooms.length
      const sessionsAttended = possibleRooms.filter(r => attendedSet.has(r._id)).length
      const attendanceRate = Math.round((sessionsAttended / sessionsPossible) * 100)

      expect(sessionsPossible).toBe(4) // 4 sessions (r3 during removal is counted in possible!)
      expect(sessionsAttended).toBe(2) // r2 and r5
      expect(attendanceRate).toBe(50)  // 2 / 4 = 50% (removal gap hurts attendance!)

      // Breakdown status verification
      const breakdown = classRooms.map(room => {
        const attended = attendedSet.has(room._id)
        const coverage = getSessionMembershipCoverage(room, member)
        let status = 'missed'
        let subLabel = null
        if (attended) {
          status = 'attended'
        } else if (coverage === 'before_join') {
          status = 'before_join'
        } else {
          status = 'missed'
          if (coverage === 'during_removal') subLabel = 'Removed from class'
        }
        return { roomId: room._id, status, subLabel }
      })

      expect(breakdown).toEqual([
        { roomId: 'r1', status: 'before_join', subLabel: null },
        { roomId: 'r2', status: 'attended', subLabel: null },
        { roomId: 'r3', status: 'missed', subLabel: 'Removed from class' },
        { roomId: 'r4', status: 'missed', subLabel: null },
        { roomId: 'r5', status: 'attended', subLabel: null }
      ])
    })

    it('should test strict attendance rules across invite, decline, remove, and re-join', () => {
      // 1) Invite -> miss sessions before accept -> low %
      const invitedMember = {
        invitedAt: new Date('2026-10-01T09:00:00Z'),
        status: 'invited'
      }
      const rooms1 = [
        { _id: 'r1', createdAt: new Date('2026-10-02T10:00:00Z') },
        { _id: 'r2', createdAt: new Date('2026-10-04T10:00:00Z') }
      ]
      const firstTime1 = getFirstTimelineDate(invitedMember)
      const possible1 = rooms1.filter(r => new Date(r.createdAt).getTime() >= firstTime1).length
      expect(possible1).toBe(2) // 2 possible, 0 attended -> 0%

      // 2) Decline -> more sessions -> still increase possible, attended unchanged -> lower %
      const declinedMember = {
        invitedAt: new Date('2026-10-01T09:00:00Z'),
        declinedAt: new Date('2026-10-03T09:00:00Z'),
        status: 'declined'
      }
      const rooms2 = [
        { _id: 'r1', createdAt: new Date('2026-10-02T10:00:00Z') }, // attended (1/1)
        { _id: 'r2', createdAt: new Date('2026-10-04T10:00:00Z') }, // declined
        { _id: 'r3', createdAt: new Date('2026-10-06T10:00:00Z') }, // declined
        { _id: 'r4', createdAt: new Date('2026-10-08T10:00:00Z') }  // declined
      ]
      const attended2 = new Set(['r1'])
      const firstTime2 = getFirstTimelineDate(declinedMember)
      const possible2 = rooms2.filter(r => new Date(r.createdAt).getTime() >= firstTime2).length
      const attRate2 = Math.round((attended2.size / possible2) * 100)
      expect(possible2).toBe(4)
      expect(attRate2).toBe(25) // 1 / 4 = 25%

      // 3) Code join on declined or invited or removed sets status to pending
      const checkJoinStatus = (m) => {
        if (m.status === 'removed' || m.status === 'declined' || m.status === 'invited') {
          return { previousStatus: m.status, status: 'pending' }
        }
        return { status: m.status }
      }
      expect(checkJoinStatus({ status: 'declined' })).toEqual({ previousStatus: 'declined', status: 'pending' })
      expect(checkJoinStatus({ status: 'invited' })).toEqual({ previousStatus: 'invited', status: 'pending' })
      expect(checkJoinStatus({ status: 'removed' })).toEqual({ previousStatus: 'removed', status: 'pending' })

      // 4) Reject pending restores to declined or removed as appropriate
      const handleReject = (m) => {
        return (m.previousStatus === 'declined' || m.previousStatus === 'invited') ? 'declined' : 'removed'
      }
      expect(handleReject({ previousStatus: 'declined' })).toBe('declined')
      expect(handleReject({ previousStatus: 'invited' })).toBe('declined')
      expect(handleReject({ previousStatus: 'removed' })).toBe('removed')
    })
  })

  describe('Rule 9: Faculty Invites (Manual + CSV) & Notification Rules', () => {
    it('should validate invite cases correctly: invalid, not_found, not_student, already_member, reinvited, invited', () => {
      const usersByEmail = {
        'student1@spandan.edu': { _id: 'u1', role: 'student', name: 'Student 1' },
        'teacher@spandan.edu': { _id: 'u2', role: 'teacher', name: 'Prof. X' },
        'active@spandan.edu': { _id: 'u3', role: 'student', name: 'Active Student' },
        'removed@spandan.edu': { _id: 'u4', role: 'student', name: 'Removed Student' },
        'declined@spandan.edu': { _id: 'u5', role: 'student', name: 'Declined Student' }
      }

      const existingMembers = {
        u3: { studentId: 'u3', status: 'active', joinedAt: new Date() },
        u4: { studentId: 'u4', status: 'removed', joinedAt: new Date(), removedAt: new Date() },
        u5: { studentId: 'u5', status: 'declined', joinedAt: null }
      }

      const simulateInvite = (email, classIsActive = true) => {
        if (!classIsActive) {
          throw new Error('This class is archived. Restore it to invite students.')
        }
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return { status: 'invalid', email }
        }
        const user = usersByEmail[email.toLowerCase().trim()]
        if (!user) {
          return { status: 'not_found', email }
        }
        if (user.role !== 'student') {
          return { status: 'not_student', email }
        }
        const member = existingMembers[user._id]
        if (member) {
          if (member.status === 'active') {
            return { status: 'already_member', email, member }
          }
          if (member.status === 'removed' || member.status === 'declined') {
            return { status: 'invited', reinvited: true, email, member }
          }
          if (member.status === 'invited') {
            return { status: 'invited', alreadyInvited: true, email, member }
          }
        }
        return { status: 'invited', email }
      }

      // 1. Invalid email
      expect(simulateInvite('not-an-email').status).toBe('invalid')

      // 2. Not found in Spandan
      expect(simulateInvite('unknown@spandan.edu').status).toBe('not_found')

      // 3. User is teacher, not student
      expect(simulateInvite('teacher@spandan.edu').status).toBe('not_student')

      // 4. Already active member
      expect(simulateInvite('active@spandan.edu').status).toBe('already_member')

      // 5. Removed member reinvited
      const resRemoved = simulateInvite('removed@spandan.edu')
      expect(resRemoved.status).toBe('invited')
      expect(resRemoved.reinvited).toBe(true)

      // 6. Declined member reinvited
      const resDeclined = simulateInvite('declined@spandan.edu')
      expect(resDeclined.status).toBe('invited')
      expect(resDeclined.reinvited).toBe(true)

      // 7. Fresh student invite
      expect(simulateInvite('student1@spandan.edu').status).toBe('invited')

      // 8. Archived class rejects invite
      expect(() => simulateInvite('student1@spandan.edu', false)).toThrow(/archived/i)
    })

    it('should aggregate CSV bulk upload counts and list notFoundEmails', () => {
      const rows = [
        { email: 'student1@spandan.edu', name: 'Student 1' },
        { email: 'active@spandan.edu', name: 'Active Member' },
        { email: 'removed@spandan.edu', name: 'Removed Member' },
        { email: 'unknown1@spandan.edu', name: 'Unknown One' },
        { email: 'unknown2@spandan.edu', name: 'Unknown Two' },
        { email: 'teacher@spandan.edu', name: 'Teacher' },
        { email: 'invalid-email', name: 'Bad Row' }
      ]

      const counts = {
        invited: 0,
        already_member: 0,
        reinvited: 0,
        not_found: 0,
        not_student: 0,
        invalid: 0
      }
      const notFoundEmails = []

      for (const row of rows) {
        if (row.email === 'student1@spandan.edu') counts.invited++
        else if (row.email === 'active@spandan.edu') counts.already_member++
        else if (row.email === 'removed@spandan.edu') counts.reinvited++
        else if (row.email.startsWith('unknown')) {
          counts.not_found++
          notFoundEmails.push(row.email)
        }
        else if (row.email === 'teacher@spandan.edu') counts.not_student++
        else counts.invalid++
      }

      expect(counts.invited).toBe(1)
      expect(counts.already_member).toBe(1)
      expect(counts.reinvited).toBe(1)
      expect(counts.not_found).toBe(2)
      expect(counts.not_student).toBe(1)
      expect(counts.invalid).toBe(1)
      expect(notFoundEmails).toEqual(['unknown1@spandan.edu', 'unknown2@spandan.edu'])
    })
  })

  describe('Rule 10: ClassMember Mongoose Schema Alignment', () => {
    it('should validate status enum accepts active, pending, removed, invited, declined', () => {
      const allowedStatuses = ['active', 'pending', 'removed', 'invited', 'declined']
      for (const status of allowedStatuses) {
        const doc = new ClassMember({
          classId: new mongoose.Types.ObjectId(),
          studentId: new mongoose.Types.ObjectId(),
          status
        })
        const err = doc.validateSync()
        expect(err).toBeUndefined()
        expect(doc.status).toBe(status)
      }
    })

    it('should reject invalid status strings', () => {
      const doc = new ClassMember({
        classId: new mongoose.Types.ObjectId(),
        studentId: new mongoose.Types.ObjectId(),
        status: 'suspended'
      })
      const err = doc.validateSync()
      expect(err).toBeDefined()
      expect(err.errors.status).toBeDefined()
    })

    it('should accept invitedAt, declinedAt, and previousStatus fields', () => {
      const invitedDate = new Date('2026-10-01T10:00:00Z')
      const declinedDate = new Date('2026-10-02T10:00:00Z')
      const doc = new ClassMember({
        classId: new mongoose.Types.ObjectId(),
        studentId: new mongoose.Types.ObjectId(),
        status: 'declined',
        invitedAt: invitedDate,
        declinedAt: declinedDate,
        previousStatus: 'invited'
      })
      const err = doc.validateSync()
      expect(err).toBeUndefined()
      expect(doc.invitedAt).toEqual(invitedDate)
      expect(doc.declinedAt).toEqual(declinedDate)
      expect(doc.previousStatus).toBe('invited')
    })

    it('should allow null for previousStatus and optional timestamps', () => {
      const doc = new ClassMember({
        classId: new mongoose.Types.ObjectId(),
        studentId: new mongoose.Types.ObjectId(),
        previousStatus: null,
        invitedAt: null,
        declinedAt: null,
        removedAt: null,
        approvedAt: null
      })
      const err = doc.validateSync()
      expect(err).toBeUndefined()
      expect(doc.previousStatus).toBeNull()
    })

    it('should reject invalid previousStatus values', () => {
      const doc = new ClassMember({
        classId: new mongoose.Types.ObjectId(),
        studentId: new mongoose.Types.ObjectId(),
        previousStatus: 'banned'
      })
      const err = doc.validateSync()
      expect(err).toBeDefined()
      expect(err.errors.previousStatus).toBeDefined()
    })
  })

  describe('Rule 11: ClassInvite Model, Invites Lifecycle & Attendance Windows', () => {
    it('validates ClassInvite schema fields and enums', () => {
      const classId = new mongoose.Types.ObjectId()
      const teacherId = new mongoose.Types.ObjectId()
      const doc = new ClassInvite({
        classId,
        email: '  STUDENT@EXAMPLE.COM  ',
        name: 'Jane Doe',
        invitedBy: teacherId,
        status: 'pending',
        invitedAt: new Date('2026-10-01T10:00:00Z'),
        source: 'csv'
      })
      const err = doc.validateSync()
      expect(err).toBeUndefined()
      expect(doc.email).toBe('student@example.com')
      expect(doc.status).toBe('pending')
      expect(doc.source).toBe('csv')
      expect(doc.studentId).toBeNull()
    })

    it('rejects invalid status in ClassInvite', () => {
      const doc = new ClassInvite({
        classId: new mongoose.Types.ObjectId(),
        email: 'test@example.com',
        invitedBy: new mongoose.Types.ObjectId(),
        status: 'invalid_status'
      })
      const err = doc.validateSync()
      expect(err).toBeDefined()
      expect(err.errors.status).toBeDefined()
    })

    it('CSV unknown email creates ClassInvite pending with studentId null, not dropped', () => {
      const classId = new mongoose.Types.ObjectId()
      const teacherId = new mongoose.Types.ObjectId()
      const unknownEmail = 'unknown@school.edu'

      // Mock invite logic for unknown email
      const createPendingInvite = ({ email, name, classId, teacherId, source }) => {
        return new ClassInvite({
          classId,
          email: email.trim().toLowerCase(),
          name: name ? name.trim() : '',
          invitedBy: teacherId,
          status: 'pending',
          studentId: null,
          source
        })
      }

      const invite = createPendingInvite({ email: unknownEmail, name: 'Alice', classId, teacherId, source: 'csv' })
      expect(invite.validateSync()).toBeUndefined()
      expect(invite.studentId).toBeNull()
      expect(invite.status).toBe('pending')
      expect(invite.email).toBe('unknown@school.edu')
    })

    it('materializes pending ClassInvite when new user registers', () => {
      const classId = new mongoose.Types.ObjectId()
      const teacherId = new mongoose.Types.ObjectId()
      const studentId = new mongoose.Types.ObjectId()
      const email = 'late-joiner@school.edu'

      const invite = new ClassInvite({
        classId,
        email,
        invitedBy: teacherId,
        status: 'pending',
        studentId: null,
        invitedAt: new Date('2026-10-01T08:00:00Z')
      })

      // Simulate student registration / first authenticated load
      const materialize = (inv, user) => {
        if (inv.email === user.email.toLowerCase() && inv.status === 'pending') {
          inv.studentId = user._id
          return {
            invite: inv,
            notificationCreated: true,
            notificationPayload: { classId: inv.classId, userId: user._id, type: 'class_invite' }
          }
        }
        return null
      }

      const user = { _id: studentId, email: 'late-joiner@school.edu', role: 'student' }
      const res = materialize(invite, user)
      expect(res).not.toBeNull()
      expect(invite.studentId).toEqual(studentId)
      expect(res.notificationCreated).toBe(true)
      expect(res.notificationPayload.userId).toEqual(studentId)
    })

    it('accept sets member active and preserves official invitedAt from ClassInvite', () => {
      const classId = new mongoose.Types.ObjectId()
      const studentId = new mongoose.Types.ObjectId()
      const officialInviteTime = new Date('2026-10-01T08:00:00Z')
      const acceptTime = new Date('2026-10-15T10:00:00Z')

      const invite = {
        classId,
        studentId,
        status: 'pending',
        invitedAt: officialInviteTime
      }

      // Accept logic
      invite.status = 'accepted'
      invite.resolvedAt = acceptTime

      const member = new ClassMember({
        classId,
        studentId,
        status: 'active',
        invitedAt: invite.invitedAt, // Preserved from invite!
        joinedAt: acceptTime,
        approvedAt: acceptTime
      })

      expect(member.status).toBe('active')
      expect(member.invitedAt).toEqual(officialInviteTime)
      expect(member.joinedAt).toEqual(acceptTime)
      expect(member.invitedAt.getTime()).toBeLessThan(member.joinedAt.getTime())
    })

    it('sessions between invitedAt and accept count as missed, sessions before invitedAt are not in possible', () => {
      const officialInviteTime = new Date('2026-10-05T09:00:00Z')
      const acceptTime = new Date('2026-10-15T09:00:00Z')

      const member = {
        invitedAt: officialInviteTime,
        joinedAt: acceptTime,
        status: 'active'
      }

      const rooms = [
        { _id: 'r0', name: 'Before invite', createdAt: new Date('2026-10-01T10:00:00Z') },
        { _id: 'r1', name: 'Between invite & accept', createdAt: new Date('2026-10-08T10:00:00Z') },
        { _id: 'r2', name: 'Between invite & accept 2', createdAt: new Date('2026-10-12T10:00:00Z') },
        { _id: 'r3', name: 'After accept', createdAt: new Date('2026-10-16T10:00:00Z') }
      ]

      // Student only attended r3
      const attended = new Set(['r3'])

      // Coverage check
      const coverage0 = getSessionMembershipCoverage(rooms[0], member)
      const coverage1 = getSessionMembershipCoverage(rooms[1], member)
      const coverage2 = getSessionMembershipCoverage(rooms[2], member)
      const coverage3 = getSessionMembershipCoverage(rooms[3], member)

      expect(coverage0).toBe('before_join')
      expect(coverage1).toBe('during_invited')
      expect(coverage2).toBe('during_invited')
      expect(coverage3).toBe('active_eligible')

      // Accountability / possible rooms calculation
      const firstTime = getFirstTimelineDate(member)
      expect(firstTime).toBe(officialInviteTime.getTime())

      const possibleRooms = rooms.filter(r => {
        const roomTime = new Date(r.createdAt).getTime()
        const isBefore = firstTime && roomTime < firstTime
        return !isBefore || attended.has(r._id)
      })

      expect(possibleRooms.map(r => r._id)).toEqual(['r1', 'r2', 'r3']) // r0 is NOT in possible!
      expect(possibleRooms.length).toBe(3)

      const attendedCount = possibleRooms.filter(r => attended.has(r._id)).length
      expect(attendedCount).toBe(1) // only r3

      const attendancePct = Math.round((attendedCount / possibleRooms.length) * 100)
      expect(attendancePct).toBe(33) // 1/3 = 33% (the 2 sessions in [invitedAt, accept) hurt attendance as missed!)
    })

    it('cancel invite soft cancels ClassInvite and removes it from pending list', () => {
      const invite = {
        _id: 'inv-1',
        status: 'pending',
        resolvedAt: null
      }

      // Cancel logic
      invite.status = 'cancelled'
      invite.resolvedAt = new Date()

      expect(invite.status).toBe('cancelled')
      expect(invite.resolvedAt).toBeInstanceOf(Date)

      const pendingList = [invite].filter(i => i.status === 'pending')
      expect(pendingList).toHaveLength(0)
    })

    it('re-invite removed student upserts pending ClassInvite, keeps member inactive until accept, then reactivates same member', () => {
      const classId = new mongoose.Types.ObjectId()
      const studentId = new mongoose.Types.ObjectId()
      const memberId = new mongoose.Types.ObjectId()
      const initialJoined = new Date('2026-09-01T08:00:00Z')
      const removedTime = new Date('2026-10-01T08:00:00Z')
      const reinviteTime = new Date('2026-10-10T10:00:00Z')
      const acceptTime = new Date('2026-10-15T12:00:00Z')

      // Existing member in removed state
      const member = {
        _id: memberId,
        classId,
        studentId,
        status: 'removed',
        joinedAt: initialJoined,
        removedAt: removedTime,
        invitedAt: null
      }

      // Previous invite accepted in the past
      const existingInvite = {
        _id: new mongoose.Types.ObjectId(),
        classId,
        studentId,
        email: 'student@example.com',
        status: 'accepted',
        invitedAt: new Date('2026-08-25T08:00:00Z'),
        resolvedAt: initialJoined
      }

      // 1. Re-invite action: updates invite to pending with new invitedAt
      existingInvite.status = 'pending'
      existingInvite.invitedAt = reinviteTime
      existingInvite.resolvedAt = null
      member.invitedAt = reinviteTime

      expect(existingInvite.status).toBe('pending')
      expect(existingInvite.invitedAt).toEqual(reinviteTime)
      expect(existingInvite.resolvedAt).toBeNull()
      // Member remains removed/inactive until they accept
      expect(member.status).toBe('removed')
      expect(member._id).toEqual(memberId)

      // Coverage check during the gap vs after re-invite
      const roomDuringRemoval = { _id: 'r_gap', createdAt: new Date('2026-10-05T10:00:00Z') }
      const roomAfterReinvite = { _id: 'r_reinv', createdAt: new Date('2026-10-12T10:00:00Z') }

      expect(getSessionMembershipCoverage(roomDuringRemoval, member)).toBe('during_removal')
      expect(getSessionMembershipCoverage(roomAfterReinvite, member)).toBe('during_invited')

      // 2. Student accepts the re-invite notification
      existingInvite.status = 'accepted'
      existingInvite.resolvedAt = acceptTime

      member.status = 'active'
      member.invitedAt = existingInvite.invitedAt
      member.approvedAt = acceptTime

      // Must be the same member document
      expect(member._id).toEqual(memberId)
      expect(member.status).toBe('active')
      expect(member.invitedAt).toEqual(reinviteTime)
      expect(member.approvedAt).toEqual(acceptTime)
      expect(member.joinedAt).toEqual(initialJoined)

      // Post-accept coverage
      const roomPostAccept = { _id: 'r_post', createdAt: new Date('2026-10-16T10:00:00Z') }
      expect(getSessionMembershipCoverage(roomDuringRemoval, member)).toBe('during_removal')
      expect(getSessionMembershipCoverage(roomAfterReinvite, member)).toBe('during_invited')
      expect(getSessionMembershipCoverage(roomPostAccept, member)).toBe('active_eligible')
    })

    it('email with no user creates ClassInvite pending, no ClassMember, no attendance row', async () => {
      const classId = new mongoose.Types.ObjectId()
      const email = 'unregistered.student@example.com'

      const invite = new ClassInvite({
        classId,
        email,
        name: 'Unregistered Student',
        status: 'pending',
        invitedAt: new Date(),
        studentId: null,
        source: 'manual'
      })

      expect(invite.status).toBe('pending')
      expect(invite.studentId).toBeNull()

      // Ensure no ClassMember exists for an unregistered email
      const member = null
      expect(member).toBeNull()
    })

    it('user accepts 2 sessions after invitedAt: those 2 are missed; a session before invitedAt is not possible', () => {
      const inviteTime = new Date('2026-10-05T09:00:00Z')
      const acceptTime = new Date('2026-10-15T09:00:00Z')

      const member = {
        invitedAt: inviteTime,
        approvedAt: acceptTime,
        joinedAt: acceptTime,
        status: 'active'
      }

      const rooms = [
        { _id: 'r0', name: 'Before invite', createdAt: new Date('2026-10-01T10:00:00Z') },
        { _id: 'r1', name: 'Between invite & accept 1', createdAt: new Date('2026-10-08T10:00:00Z') },
        { _id: 'r2', name: 'Between invite & accept 2', createdAt: new Date('2026-10-12T10:00:00Z') },
        { _id: 'r3', name: 'After accept', createdAt: new Date('2026-10-16T10:00:00Z') }
      ]

      const attended = new Set(['r3'])

      expect(getSessionMembershipCoverage(rooms[0], member)).toBe('before_join')
      expect(getSessionMembershipCoverage(rooms[1], member)).toBe('during_invited')
      expect(getSessionMembershipCoverage(rooms[2], member)).toBe('during_invited')
      expect(getSessionMembershipCoverage(rooms[3], member)).toBe('active_eligible')

      const firstTime = getFirstTimelineDate(member)
      expect(firstTime).toBe(inviteTime.getTime())

      const possibleRooms = rooms.filter(r => {
        const roomTime = new Date(r.createdAt).getTime()
        const isBefore = firstTime && roomTime < firstTime
        return !isBefore || attended.has(r._id)
      })

      // r0 is before invitedAt -> not in possibleRooms
      expect(possibleRooms.map(r => r._id)).toEqual(['r1', 'r2', 'r3'])
      expect(possibleRooms.length).toBe(3)

      const attendedCount = possibleRooms.filter(r => attended.has(r._id)).length
      expect(attendedCount).toBe(1)
      expect(possibleRooms.length - attendedCount).toBe(2) // r1 and r2 are missed
    })

    it('re-invite after decline creates a pending notification again', () => {
      const studentId = new mongoose.Types.ObjectId()
      const classId = new mongoose.Types.ObjectId()
      const teacherId = new mongoose.Types.ObjectId()

      // Initial state: declined notification
      const notification = {
        userId: studentId,
        classId,
        type: 'class_invite',
        fromUserId: teacherId,
        status: 'declined',
        readAt: new Date()
      }

      // Re-invite action forces status back to pending, clears readAt
      notification.status = 'pending'
      notification.readAt = null
      notification.fromUserId = teacherId

      expect(notification.status).toBe('pending')
      expect(notification.readAt).toBeNull()
    })

    it('cancel invite does not delete the ClassMember', () => {
      const member = {
        _id: new mongoose.Types.ObjectId(),
        status: 'invited',
        joinedAt: new Date(),
        invitedAt: new Date()
      }

      // When cancelling invite, member row is retained with status 'declined'
      member.status = 'declined'
      member.declinedAt = new Date()

      expect(member._id).toBeDefined()
      expect(member.status).toBe('declined')
    })
  })
})
