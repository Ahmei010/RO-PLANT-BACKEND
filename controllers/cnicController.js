const crypto = require('crypto')
const { Readable } = require('stream')
const mongoose = require('mongoose')
const CnicDocument = require('../models/CnicDocument')
const Customer = require('../models/Customer')

const acceptedTypes = ['image/jpeg', 'image/png', 'image/webp']

function createError(message, statusCode) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

function getBucket() {
  if (!mongoose.connection.db) {
    throw createError('Private document storage is not connected.', 503)
  }
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
    bucketName: 'privateCnicDocuments',
  })
}

function isValidImage(file) {
  if (!file || !acceptedTypes.includes(file.mimetype)) return false
  const bytes = file.buffer
  if (file.mimetype === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  }
  if (file.mimetype === 'image/png') {
    return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  }
  return bytes.length >= 12
    && bytes.toString('ascii', 0, 4) === 'RIFF'
    && bytes.toString('ascii', 8, 12) === 'WEBP'
}

async function uploadPrivateImage(file, customerId, side, uploadedBy) {
  const uploadStream = getBucket().openUploadStream(
    `${side}-${crypto.randomUUID()}`,
    {
      contentType: file.mimetype,
      metadata: { customerId: customerId.toString(), side, uploadedBy: uploadedBy.toString() },
    },
  )

  await new Promise((resolve, reject) => {
    uploadStream.once('error', reject)
    uploadStream.once('finish', resolve)
    Readable.from(file.buffer).pipe(uploadStream)
  })
  return uploadStream.id
}

async function deletePrivateCnicFile(fileId) {
  const bucket = getBucket()
  const files = await bucket.find({ _id: fileId }).hasNext()
  if (files) await bucket.delete(fileId)
}

async function listCnicDocuments(req, res) {
  if (!mongoose.isValidObjectId(req.params.customerId)) {
    return res.status(400).json({ message: 'Invalid customer ID.' })
  }
  const customerExists = await Customer.exists({ _id: req.params.customerId })
  if (!customerExists) return res.status(404).json({ message: 'Customer not found.' })

  const documents = await CnicDocument.find({ customer: req.params.customerId })
    .select('side uploadedAt')
    .lean()
  return res.json({
    front: documents.find((document) => document.side === 'front')?.uploadedAt || null,
    back: documents.find((document) => document.side === 'back')?.uploadedAt || null,
  })
}

async function uploadCnicDocument(req, res) {
  const { customerId, side } = req.params
  if (!mongoose.isValidObjectId(customerId)) {
    return res.status(400).json({ message: 'Invalid customer ID.' })
  }
  if (!['front', 'back'].includes(side)) {
    return res.status(400).json({ message: 'Choose the front or back side of the CNIC.' })
  }
  if (!req.file || !isValidImage(req.file)) {
    return res.status(400).json({ message: 'Upload a valid JPEG, PNG, or WebP image.' })
  }

  const customer = await Customer.findById(customerId).select('_id').lean()
  if (!customer) return res.status(404).json({ message: 'Customer not found.' })

  const previous = await CnicDocument.findOne({ customer: customerId, side })
  const previousFileId = previous?.fileId
  const fileId = await uploadPrivateImage(req.file, customer._id, side, req.user.id)

  let document
  try {
    if (previous) {
      previous.fileId = fileId
      previous.contentType = req.file.mimetype
      previous.uploadedBy = req.user.id
      previous.uploadedAt = new Date()
      document = await previous.save()
    } else {
      [document] = await CnicDocument.create([{
        customer: customer._id,
        side,
        fileId,
        contentType: req.file.mimetype,
        uploadedBy: req.user.id,
      }])
    }
  } catch (error) {
    await deletePrivateCnicFile(fileId)
    throw error
  }

  if (previous) {
    try {
      await deletePrivateCnicFile(previousFileId)
    } catch (error) {
      console.error(`Old private CNIC image cleanup failed (${error.name || 'UnknownError'}).`)
      return res.status(500).json({
        message: 'The new image was saved, but old private-file cleanup failed. Ask an administrator to review storage.',
      })
    }
  }

  return res.status(previous ? 200 : 201).json({
    side: document.side,
    uploadedAt: document.uploadedAt,
  })
}

async function uploadMyCnicDocument(req, res) {
  const customer = await Customer.findOne({ email: req.user.email }).select('_id').lean()
  if (!customer) {
    return res.status(404).json({ message: 'Your customer profile was not found. Contact the Manager.' })
  }
  req.params.customerId = customer._id.toString()
  return uploadCnicDocument(req, res)
}

async function viewCnicDocument(req, res, next) {
  const { customerId, side } = req.params
  if (!mongoose.isValidObjectId(customerId)) {
    return res.status(400).json({ message: 'Invalid customer ID.' })
  }
  if (!['front', 'back'].includes(side)) {
    return res.status(400).json({ message: 'Choose the front or back side of the CNIC.' })
  }

  const document = await CnicDocument.findOne({ customer: customerId, side }).lean()
  if (!document) return res.status(404).json({ message: `CNIC ${side} image not found.` })

  res.set({
    'Cache-Control': 'private, no-store, max-age=0',
    'Content-Disposition': `inline; filename="cnic-${side}"`,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Content-Type': document.contentType,
    'X-Content-Type-Options': 'nosniff',
  })
  const downloadStream = getBucket().openDownloadStream(document.fileId)
  downloadStream.on('error', (error) => {
    if (res.headersSent) return res.destroy(error)
    return next(error)
  })
  downloadStream.pipe(res)
}

async function deleteCustomerCnicFiles(customerId) {
  const documents = await CnicDocument.find({ customer: customerId })
  for (const document of documents) {
    await deletePrivateCnicFile(document.fileId)
    await document.deleteOne()
  }
}

module.exports = {
  deleteCustomerCnicFiles,
  listCnicDocuments,
  uploadMyCnicDocument,
  uploadCnicDocument,
  viewCnicDocument,
}
