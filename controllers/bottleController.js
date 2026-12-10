const mongoose = require('mongoose')
const Bottle = require('../models/Bottle')
const BottleTransaction = require('../models/BottleTransaction')
const InventorySetting = require('../models/InventorySetting')
const Notification = require('../models/Notification')
const User = require('../models/User')
const sendNotification = require('../utils/notifications')

function createError(message, statusCode) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

async function getInventory(req, res) {
  const counts = await Bottle.aggregate([
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ])
  const stock = Object.fromEntries(counts.map(({ _id, count }) => [_id, count]))
  const [availableFilledStock, reservedStock, setting] = await Promise.all([
    Bottle.countDocuments({
      status: 'filledAtPlant',
      $or: [{ reservedOrder: null }, { reservedOrder: { $exists: false } }],
    }),
    Bottle.countDocuments({ status: 'filledAtPlant', reservedOrder: { $ne: null } }),
    InventorySetting.findOne({ key: 'main' }).lean(),
  ])
  const minimumFilledStock = setting?.minimumFilledStock ?? 10
  const lowStock = availableFilledStock < minimumFilledStock
  if (lowStock) {
    const existingWarning = await Notification.findOne({ dedupeKey: 'inventory-low-stock' }).select('resolvedAt').lean()
    await sendNotification({
      role: 'manager',
      title: 'Low filled-bottle stock',
      message: `Available filled stock is ${availableFilledStock}; configured minimum is ${minimumFilledStock}.`,
      type: 'inventory',
      link: '/manager/bottles',
      dedupeKey: 'inventory-low-stock',
      clearResolved: !existingWarning || Boolean(existingWarning.resolvedAt),
      refresh: true,
    })
  } else {
    await Notification.updateOne(
      { dedupeKey: 'inventory-low-stock', resolvedAt: null },
      { $set: { resolvedAt: new Date() } },
    )
  }

  const bottles = await Bottle.find()
    .select('+qrToken')
    .populate('currentCustomer', 'name')
    .populate('lastCustomer', 'name')
    .populate('lastDeliveryBoy', 'name')
    .populate('lastOrder', 'customerName')
    .sort({ createdAt: -1 })
    .limit(500)
    .lean()
  const bottleIds = bottles.map((bottle) => bottle._id)
  const movementRows = bottleIds.length
    ? await BottleTransaction.find({ bottle: { $in: bottleIds } })
      .select('bottle customer supplier createdAt')
      .populate('customer', 'name')
      .populate('supplier', 'name')
      .sort({ createdAt: -1 })
      .lean()
    : []
  const lastMovementByBottle = new Map()
  for (const movement of movementRows) {
    const key = movement.bottle.toString()
    const latest = lastMovementByBottle.get(key) || {}
    if (!latest.customer && movement.customer) latest.customer = movement.customer
    if (!latest.supplier && movement.supplier) latest.supplier = movement.supplier
    lastMovementByBottle.set(key, latest)
  }
  const bottlesWithHistory = bottles.map((bottle) => {
    const movement = lastMovementByBottle.get(bottle._id.toString()) || {}
    return {
      ...bottle,
      lastCustomer: bottle.lastCustomer || movement.customer || null,
      lastDeliveryBoy: bottle.lastDeliveryBoy || movement.supplier || null,
    }
  })

  return res.json({
    stock: {
      filledAtPlant: availableFilledStock,
      reserved: reservedStock,
      emptyAtPlant: stock.emptyAtPlant || 0,
      withCustomer: stock.withCustomer || 0,
      damaged: stock.damaged || 0,
      missing: stock.missing || 0,
    },
    lowStock: {
      minimumFilledStock,
      availableFilledStock,
      warning: lowStock,
    },
    bottles: bottlesWithHistory,
  })
}

async function updateLowStockThreshold(req, res) {
  const minimumFilledStock = req.body.minimumFilledStock
  if (!Number.isSafeInteger(minimumFilledStock) || minimumFilledStock < 0 || minimumFilledStock > 100000) {
    return res.status(400).json({ message: 'Minimum stock must be a whole number from 0 to 100,000.' })
  }
  const setting = await InventorySetting.findOneAndUpdate(
    { key: 'main' },
    { $set: { minimumFilledStock } },
    { returnDocument: 'after', upsert: true, runValidators: true, setDefaultsOnInsert: true },
  )
  return res.json({ minimumFilledStock: setting.minimumFilledStock })
}

async function registerBottles(req, res) {
  const { count } = req.body
  if (!Number.isInteger(count) || count < 1 || count > 200) {
    return res.status(400).json({ message: 'Register between 1 and 200 bottles at a time.' })
  }

  const session = await mongoose.startSession()
  let bottles = []

  try {
    await session.withTransaction(async () => {
      bottles = await Bottle.insertMany(
        Array.from({ length: count }, () => ({ registeredBy: req.user.id })),
        { session },
      )
      await BottleTransaction.insertMany(
        bottles.map((bottle) => ({
          bottle: bottle._id,
          bottleCode: bottle.bottleCode,
          type: 'registered',
          changedBy: req.user.id,
          note: 'Bottle registered to plant inventory.',
        })),
        { session },
      )
    })
  } finally {
    await session.endSession()
  }

  return res.status(201).json({
    bottles: bottles.map((bottle) => ({
      _id: bottle._id,
      bottleCode: bottle.bottleCode,
      qrToken: bottle.qrToken,
      status: bottle.status,
    })),
  })
}

async function updateBottleStatus(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid bottle ID.' })
  }

  const { status, note } = req.body
  if (!['damaged', 'missing'].includes(status)) {
    return res.status(400).json({ message: 'Bottle status can only be changed to damaged or missing here.' })
  }
  if (typeof note !== 'string' || !note.trim() || note.length > 300) {
    return res.status(400).json({ message: 'Provide a reason of 1 to 300 characters.' })
  }

  const session = await mongoose.startSession()
  let updatedBottle

  try {
    await session.withTransaction(async () => {
      const bottle = await Bottle.findById(req.params.id).session(session)
      if (!bottle) throw createError('Bottle not found.', 404)
      if (['damaged', 'missing'].includes(bottle.status)) {
        throw createError('Bottle is already marked damaged or missing.', 409)
      }
      if (bottle.reservedOrder) {
        throw createError('Cancel or reassign the reserved order before changing this bottle status.', 409)
      }

      bottle.status = status
      await bottle.save({ session })
      await BottleTransaction.create([{
        bottle: bottle._id,
        bottleCode: bottle.bottleCode,
        customer: bottle.currentCustomer,
        type: status,
        changedBy: req.user.id,
        note: note.trim(),
      }], { session })
      updatedBottle = { bottleCode: bottle.bottleCode, status: bottle.status }
    })
  } finally {
    await session.endSession()
  }

  return res.json(updatedBottle)
}

async function inspectBottle(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid bottle ID.' })
  const { outcome, note = '' } = req.body
  if (!['approved', 'rejected'].includes(outcome)) return res.status(400).json({ message: 'Choose approved or rejected.' })
  if (typeof note !== 'string' || note.trim().length > 300) return res.status(400).json({ message: 'Inspection note cannot exceed 300 characters.' })

  const session = await mongoose.startSession()
  let updatedBottle
  try {
    await session.withTransaction(async () => {
      const bottle = await Bottle.findById(req.params.id).session(session)
      if (!bottle) throw createError('Bottle not found.', 404)
      if (bottle.status !== 'emptyAtPlant' || ![undefined, 'notRequired', 'pending', 'rejected'].includes(bottle.inspectionStatus)) {
        throw createError('Only a returned empty bottle awaiting inspection can be inspected.', 409)
      }
      bottle.inspectionStatus = outcome
      await bottle.save({ session })
      await BottleTransaction.create([{
        bottle: bottle._id,
        bottleCode: bottle.bottleCode,
        customer: bottle.lastCustomer || bottle.currentCustomer,
        supplier: bottle.lastDeliveryBoy,
        type: 'inspected',
        changedBy: req.user.id,
        note: `${outcome === 'approved' ? 'Inspection approved' : 'Inspection rejected'}${note.trim() ? `: ${note.trim()}` : '.'}`,
      }], { session })
      updatedBottle = { bottleCode: bottle.bottleCode, status: bottle.status, inspectionStatus: bottle.inspectionStatus }
    })
  } finally {
    await session.endSession()
  }
  return res.json(updatedBottle)
}

async function refillBottle(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid bottle ID.' })
  }

  const session = await mongoose.startSession()
  let updatedBottle

  try {
    await session.withTransaction(async () => {
      const bottle = await Bottle.findById(req.params.id).session(session)
      if (!bottle) throw createError('Bottle not found.', 404)
      if (bottle.status !== 'emptyAtPlant' || bottle.inspectionStatus !== 'approved') {
        throw createError('Only inspected and approved empty bottles can be refilled.', 409)
      }

      bottle.status = 'filledAtPlant'
      bottle.inspectionStatus = 'notRequired'
      await bottle.save({ session })
      await BottleTransaction.create([{
        bottle: bottle._id,
        bottleCode: bottle.bottleCode,
        type: 'refilled',
        changedBy: req.user.id,
        note: 'Returned bottle refilled at plant.',
      }], { session })
      updatedBottle = { bottleCode: bottle.bottleCode, status: bottle.status }
    })
  } finally {
    await session.endSession()
  }

  return res.json(updatedBottle)
}

async function getBottleHistory(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid bottle ID.' })
  const bottle = await Bottle.findById(req.params.id).select('bottleCode').lean()
  if (!bottle) return res.status(404).json({ message: 'Bottle not found.' })
  const history = await BottleTransaction.find({ bottle: bottle._id })
    .populate('customer', 'name')
    .populate('supplier', 'name')
    .populate('changedBy', 'name role')
    .populate('order', 'customerName status')
    .sort({ createdAt: -1 })
    .lean()
  return res.json({ bottleCode: bottle.bottleCode, history })
}

async function getBottleBalance(req, res) {
  let customerId = req.user.id

  if (req.user.role === 'manager' && req.query.customerId) {
    if (!mongoose.isValidObjectId(req.query.customerId)) {
      return res.status(400).json({ message: 'Invalid customer ID.' })
    }
    customerId = req.query.customerId
    const customer = await User.findOne({ _id: customerId, role: 'customer' }).select('_id').lean()
    if (!customer) return res.status(404).json({ message: 'Customer not found.' })
  }

  const [issued, returned, currentBalance, history] = await Promise.all([
    BottleTransaction.countDocuments({ customer: customerId, type: 'delivered' }),
    BottleTransaction.countDocuments({ customer: customerId, type: 'returned' }),
    Bottle.countDocuments({
      currentCustomer: customerId,
      status: { $in: ['withCustomer', 'damaged', 'missing'] },
    }),
    BottleTransaction.find({ customer: customerId })
      .select('bottleCode order type note createdAt')
      .sort({ createdAt: -1 })
      .limit(100)
      .lean(),
  ])

  return res.json({ totalIssued: issued, totalReturned: returned, currentBalance, history })
}

module.exports = {
  getBottleBalance,
  getBottleHistory,
  getInventory,
  inspectBottle,
  refillBottle,
  registerBottles,
  updateLowStockThreshold,
  updateBottleStatus,
}
