const mongoose = require('mongoose')

const paymentSchema = new mongoose.Schema(
  {
    requestId: { type: String, required: true, unique: true, maxlength: 100 },
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    collectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    amountPaisa: { type: Number, required: true, min: 1, validate: Number.isInteger },
    method: {
      type: String,
      enum: ['cash', 'bankTransfer', 'easypaisa', 'jazzcash'],
      required: true,
    },
    reference: { type: String, trim: true, maxlength: 100, default: '' },
    status: {
      type: String,
      enum: ['pending', 'verified', 'rejected', 'collected'],
      default: 'pending',
      index: true,
    },
    reviewNote: { type: String, trim: true, maxlength: 300, default: '' },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
  },
  { timestamps: true },
)

paymentSchema.index({ order: 1, createdAt: -1 })

module.exports = mongoose.model('Payment', paymentSchema)
