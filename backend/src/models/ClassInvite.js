import mongoose from 'mongoose'

const classInviteSchema = new mongoose.Schema({
  classId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Class',
    required: true,
    index: true
  },
  email: {
    type: String,
    required: true,
    trim: true,
    lowercase: true
  },
  name: {
    type: String,
    trim: true,
    default: ''
  },
  invitedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  status: {
    type: String,
    enum: ['pending', 'accepted', 'declined', 'cancelled'],
    default: 'pending',
    index: true
  },
  invitedAt: {
    type: Date,
    required: true,
    default: Date.now
  },
  resolvedAt: {
    type: Date,
    default: null
  },
  studentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
    index: true
  },
  source: {
    type: String,
    enum: ['csv', 'manual'],
    default: 'manual'
  }
}, {
  timestamps: true
})

// Unique compound index on (classId, email)
classInviteSchema.index({ classId: 1, email: 1 }, { unique: true })

const ClassInvite = mongoose.model('ClassInvite', classInviteSchema)

export default ClassInvite
