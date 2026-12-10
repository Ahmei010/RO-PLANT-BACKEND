const mongoose = require('mongoose')

const vendorSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 150 },
  contactName: { type: String, trim: true, maxlength: 100, default: '' },
  phone: { type: String, trim: true, maxlength: 30, default: '' },
  email: { type: String, trim: true, lowercase: true, maxlength: 150, default: '' },
  address: { type: String, trim: true, maxlength: 300, default: '' },
  supplyItem: { type: String, trim: true, maxlength: 150, default: '' },
  status: { type: String, enum: ['active', 'inactive'], default: 'active', index: true },
  payablePaisa: { type: Number, min: 0, default: 0, validate: Number.isInteger },
}, { timestamps: true })

vendorSchema.index({ name: 1, phone: 1 })
module.exports = mongoose.model('Vendor', vendorSchema)
