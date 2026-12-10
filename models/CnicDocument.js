const mongoose = require('mongoose')

const cnicDocumentSchema = new mongoose.Schema(
  {
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Customer',
      required: true,
      index: true,
    },
    side: { type: String, enum: ['front', 'back'], required: true },
    fileId: { type: mongoose.Schema.Types.ObjectId, required: true },
    contentType: {
      type: String,
      enum: ['image/jpeg', 'image/png', 'image/webp'],
      required: true,
    },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    uploadedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
)

cnicDocumentSchema.index({ customer: 1, side: 1 }, { unique: true })

module.exports = mongoose.model('CnicDocument', cnicDocumentSchema)
