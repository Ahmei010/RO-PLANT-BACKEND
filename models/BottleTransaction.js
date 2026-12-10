const mongoose = require('mongoose')

const bottleTransactionSchema = new mongoose.Schema(
  {
    bottle: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Bottle',
      required: true,
      index: true,
    },
    bottleCode: { type: String, required: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
    type: {
      type: String,
      enum: ['registered', 'reserved', 'reservationReleased', 'delivered', 'returned', 'inspected', 'refilled', 'damaged', 'missing'],
      required: true,
      index: true,
    },
    changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    note: { type: String, trim: true, maxlength: 300, default: '' },
  },
  { timestamps: true },
)

bottleTransactionSchema.index({ customer: 1, createdAt: -1 })

module.exports = mongoose.model('BottleTransaction', bottleTransactionSchema)
