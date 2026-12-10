const mongoose = require('mongoose')

const supplierPaymentSchema = new mongoose.Schema({
  vendor: { type: mongoose.Schema.Types.ObjectId, ref: 'Vendor', required: true, index: true },
  purchase: { type: mongoose.Schema.Types.ObjectId, ref: 'Purchase', default: null, index: true },
  amountPaisa: { type: Number, required: true, min: 1, validate: Number.isInteger },
  method: { type: String, enum: ['cash', 'bankTransfer', 'easypaisa', 'jazzcash'], default: 'cash' },
  reference: { type: String, trim: true, maxlength: 100, default: '' },
  note: { type: String, trim: true, maxlength: 300, default: '' },
  paidAt: { type: Date, default: Date.now },
  recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
}, { timestamps: true })

module.exports = mongoose.model('SupplierPayment', supplierPaymentSchema)
