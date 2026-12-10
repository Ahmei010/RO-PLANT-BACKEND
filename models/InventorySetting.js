const mongoose = require('mongoose')

const inventorySettingSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true, default: 'main' },
  minimumFilledStock: { type: Number, required: true, min: 0, default: 10, validate: Number.isInteger },
}, { timestamps: true })

module.exports = mongoose.model('InventorySetting', inventorySettingSchema)
