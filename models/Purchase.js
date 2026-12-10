const mongoose = require('mongoose')

const purchaseSchema = new mongoose.Schema({
  vendor: { type: mongoose.Schema.Types.ObjectId, ref: 'Vendor', required: true, index: true },
  item: { type: String, required: true, trim: true, maxlength: 150 },
  quantity: { type: Number, required: true, min: 1, validate: Number.isInteger },
  unitCostPaisa: { type: Number, required: true, min: 1, validate: Number.isInteger },
  totalPaisa: { type: Number, required: true, min: 1, validate: Number.isInteger },
  purchaseDate: { type: Date, required: true, default: Date.now },
  invoiceReference: { type: String, trim: true, maxlength: 100, default: '' },
  paidPaisa: { type: Number, min: 0, default: 0, validate: Number.isInteger },
  status: { type: String, enum: ['payable', 'partial', 'paid'], default: 'payable', index: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
}, { timestamps: true })

purchaseSchema.index({ purchaseDate: -1 })
module.exports = mongoose.model('Purchase', purchaseSchema)
