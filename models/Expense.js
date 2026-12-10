const mongoose = require('mongoose')

const expenseSchema = new mongoose.Schema({
  category: { type: String, required: true, trim: true, maxlength: 100 },
  amountPaisa: { type: Number, required: true, min: 1, validate: Number.isInteger },
  expenseDate: { type: Date, required: true, default: Date.now },
  description: { type: String, trim: true, maxlength: 500, default: '' },
  recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  status: { type: String, enum: ['active', 'reversed'], default: 'active', index: true },
  history: [{
    action: { type: String, enum: ['edited', 'reversed'], required: true },
    changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    changedAt: { type: Date, default: Date.now },
    note: { type: String, trim: true, maxlength: 300, default: '' },
    amountPaisa: { type: Number, required: true },
    category: { type: String, required: true },
    expenseDate: { type: Date, required: true },
    description: { type: String, default: '' },
  }],
}, { timestamps: true })

expenseSchema.index({ expenseDate: -1 })
module.exports = mongoose.model('Expense', expenseSchema)
