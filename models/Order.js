const mongoose = require('mongoose')

const orderStatusValues = [
  'pending',
  'awaitingStock',
  'confirmed',
  'assigned',
  'outForDelivery',
  'delivered',
  'failedDelivery',
  'cancelled',
]

const orderSchema = new mongoose.Schema(
  {
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    customerName: { type: String, required: true, trim: true, maxlength: 100 },
    customerPhone: { type: String, trim: true, maxlength: 30, default: '' },
    quantity: { type: Number, required: true, min: 1, max: 100, validate: Number.isInteger },
    deliveryAddress: { type: String, required: true, trim: true, maxlength: 300 },
    deliveryDate: { type: Date, required: true },
    timeSlot: {
      type: String,
      enum: ['morning', 'afternoon', 'evening'],
      required: true,
    },
    instructions: { type: String, trim: true, maxlength: 500, default: '' },
    paymentMethod: {
      type: String,
      enum: ['cashOnDelivery', 'bankTransfer', 'easypaisa', 'jazzcash'],
      required: true,
    },
    totalAmountPaisa: { type: Number, min: 1, default: null },
    paidAmountPaisa: { type: Number, min: 0, default: 0 },
    pendingAmountPaisa: { type: Number, min: 0, default: 0 },
    paymentStatus: {
      type: String,
      enum: ['unpaid', 'partial', 'paid'],
      default: 'unpaid',
    },
    status: {
      type: String,
      enum: orderStatusValues,
      default: 'pending',
      index: true,
    },
    failureReason: { type: String, trim: true, maxlength: 500, default: '' },
    cancellationReason: { type: String, trim: true, maxlength: 500, default: '' },
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    assignmentHistory: [{
      assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
      assignedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
      assignedAt: { type: Date, default: Date.now },
    }],
    assignedSupplier: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    schedule: { type: mongoose.Schema.Types.ObjectId, ref: 'Schedule', default: null, index: true },
    scheduledDate: { type: Date, default: null },
    deliveredBottles: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Bottle' }],
    returnedBottles: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Bottle' }],
    statusHistory: [{
      status: { type: String, enum: orderStatusValues, required: true },
      changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
      note: { type: String, trim: true, maxlength: 300, default: '' },
      changedAt: { type: Date, default: Date.now },
    }],
  },
  { timestamps: true },
)

orderSchema.index({ customer: 1, createdAt: -1 })
orderSchema.index({ assignedSupplier: 1, status: 1 })
orderSchema.index(
  { schedule: 1, scheduledDate: 1 },
  {
    unique: true,
    partialFilterExpression: {
      schedule: { $type: 'objectId' },
      scheduledDate: { $type: 'date' },
    },
  },
)

module.exports = mongoose.model('Order', orderSchema)
