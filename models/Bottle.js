const crypto = require('crypto')
const mongoose = require('mongoose')

const bottleStatuses = ['filledAtPlant', 'emptyAtPlant', 'withCustomer', 'damaged', 'missing']

const bottleSchema = new mongoose.Schema(
  {
    bottleCode: {
      type: String,
      required: true,
      unique: true,
      default: () => `BT-${crypto.randomBytes(6).toString('hex').toUpperCase()}`,
    },
    qrToken: {
      type: String,
      required: true,
      unique: true,
      select: false,
      default: () => crypto.randomBytes(24).toString('base64url'),
    },
    status: {
      type: String,
      enum: bottleStatuses,
      default: 'filledAtPlant',
      index: true,
    },
    currentCustomer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    lastCustomer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    lastDeliveryBoy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    inspectionStatus: {
      type: String,
      enum: ['notRequired', 'pending', 'approved', 'rejected'],
      default: 'notRequired',
    },
    lastOrder: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
    reservedOrder: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null, index: true },
    registeredBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  { timestamps: true },
)

module.exports = mongoose.model('Bottle', bottleSchema)
