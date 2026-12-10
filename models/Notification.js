const mongoose = require('mongoose')

const notificationSchema = new mongoose.Schema({
  recipient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
  role: { type: String, enum: ['manager', 'customer', 'deliveryBoy'], default: null, index: true },
  title: { type: String, required: true, trim: true, maxlength: 150 },
  message: { type: String, required: true, trim: true, maxlength: 500 },
  type: { type: String, default: 'info', maxlength: 30 },
  link: { type: String, trim: true, maxlength: 200, default: '' },
  readAt: { type: Date, default: null, index: true },
  readBy: [{ user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, readAt: { type: Date, default: Date.now } }],
  resolvedAt: { type: Date, default: null, index: true },
  eventKey: { type: String, unique: true, sparse: true, maxlength: 200 },
  dedupeKey: { type: String, unique: true, sparse: true, maxlength: 100 },
}, { timestamps: true })

notificationSchema.index({ recipient: 1, createdAt: -1 })
notificationSchema.index({ role: 1, createdAt: -1 })
module.exports = mongoose.model('Notification', notificationSchema)
