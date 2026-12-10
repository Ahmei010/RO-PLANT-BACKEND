const mongoose = require('mongoose')

const scheduleSchema = new mongoose.Schema({
  customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  quantity: { type: Number, required: true, min: 1, max: 100, validate: Number.isInteger },
  deliveryAddress: { type: String, required: true, trim: true, maxlength: 300 },
  timeSlot: { type: String, enum: ['morning', 'afternoon', 'evening'], required: true },
  weekdays: [{ type: Number, min: 0, max: 6, required: true }],
  status: { type: String, enum: ['active', 'paused', 'cancelled'], default: 'active', index: true },
  nextRunDate: { type: Date, required: true, index: true },
  paymentMethod: { type: String, enum: ['cashOnDelivery', 'bankTransfer', 'easypaisa', 'jazzcash'], required: true },
  instructions: { type: String, trim: true, maxlength: 500, default: '' },
  lastGeneratedDate: { type: Date, default: null },
  generatedDates: [{ type: Date, default: [] }],
}, { timestamps: true })

scheduleSchema.index({ customer: 1, status: 1, nextRunDate: 1 })
module.exports = mongoose.model('Schedule', scheduleSchema)
