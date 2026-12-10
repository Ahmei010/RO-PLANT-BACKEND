const mongoose = require('mongoose')

const complaintSchema = new mongoose.Schema({
  customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  category: { type: String, enum: ['Bottle', 'Delivery', 'Payment', 'Quality', 'Other'], required: true },
  description: { type: String, required: true, trim: true, maxlength: 2000 },
  status: { type: String, enum: ['Pending', 'In Progress', 'Resolved'], default: 'Pending', index: true },
  managerResponse: { type: String, trim: true, maxlength: 2000, default: '' },
  assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  resolvedAt: { type: Date, default: null },
  history: [{
    status: { type: String, enum: ['Pending', 'In Progress', 'Resolved'], required: true },
    changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    note: { type: String, trim: true, maxlength: 2000, default: '' },
    changedAt: { type: Date, default: Date.now },
  }],
}, { timestamps: true })

module.exports = mongoose.model('Complaint', complaintSchema)
