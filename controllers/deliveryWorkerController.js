const mongoose = require('mongoose')
const Order = require('../models/Order')
const Payment = require('../models/Payment')
const User = require('../models/User')
const sendNotification = require('../utils/notifications')

const accountStatuses = ['active', 'inactive', 'blocked']

function createError(message, statusCode = 400) {
  const result = new Error(message)
  result.statusCode = statusCode
  return result
}

function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}

async function getDeliveryWorkers(req, res) {
  const filter = { role: 'deliveryBoy' }
  if (accountStatuses.includes(req.query.status)) filter.status = req.query.status
  if (req.query.search) {
    const search = String(req.query.search).trim().slice(0, 100)
    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      filter.$or = [
        { name: { $regex: escaped, $options: 'i' } },
        { email: { $regex: escaped, $options: 'i' } },
        { phone: { $regex: escaped, $options: 'i' } },
      ]
    }
  }

  const workers = await User.find(filter)
    .select('name email phone address status createdAt')
    .sort({ name: 1 })
    .lean()
  const workerIds = workers.map((worker) => worker._id)
  const [orderSummary, cashSummary] = workerIds.length
    ? await Promise.all([
      Order.aggregate([
        { $match: { assignedSupplier: { $in: workerIds } } },
        { $group: {
          _id: '$assignedSupplier',
          assigned: { $sum: 1 },
          completed: { $sum: { $cond: [{ $eq: ['$status', 'delivered'] }, 1, 0] } },
          failed: { $sum: { $cond: [{ $eq: ['$status', 'failedDelivery'] }, 1, 0] } },
          active: { $sum: { $cond: [{ $in: ['$status', ['assigned', 'outForDelivery']] }, 1, 0] } },
        } },
      ]),
      Payment.aggregate([
        { $match: { collectedBy: { $in: workerIds }, status: 'collected', method: 'cash' } },
        { $group: { _id: '$collectedBy', amountPaisa: { $sum: '$amountPaisa' }, count: { $sum: 1 } } },
      ]),
    ])
    : [[], []]

  const ordersByWorker = new Map(orderSummary.map((item) => [item._id.toString(), item]))
  const cashByWorker = new Map(cashSummary.map((item) => [item._id.toString(), item]))
  return res.json(workers.map((worker) => ({
    ...worker,
    performance: {
      ...(ordersByWorker.get(worker._id.toString()) || {
        assigned: 0, completed: 0, failed: 0, active: 0,
      }),
      ...(cashByWorker.get(worker._id.toString()) || { amountPaisa: 0, count: 0 }),
    },
  })))
}

async function createDeliveryWorker(req, res) {
  const name = String(req.body.name || '').trim()
  const email = String(req.body.email || '').trim().toLowerCase()
  const password = String(req.body.password || '')
  const phone = String(req.body.phone || '').trim()
  const address = String(req.body.address || '').trim()
  const status = req.body.status || 'active'

  if (name.length < 2 || name.length > 100) throw createError('Enter a name between 2 and 100 characters.')
  if (!validEmail(email) || email.length > 150) throw createError('Enter a valid email address.')
  if (password.length < 8 || password.length > 128) throw createError('Password must be 8 to 128 characters.')
  if (phone.length > 30 || address.length > 300) throw createError('Phone or address is too long.')
  if (!accountStatuses.includes(status)) throw createError('Choose a valid account status.')

  const existing = await User.exists({ email })
  if (existing) throw createError('A user with this email already exists.', 409)

  const worker = await User.create({
    name,
    email,
    password,
    phone,
    address,
    status,
    role: 'deliveryBoy',
  })
  return res.status(201).json({
    id: worker._id,
    name: worker.name,
    email: worker.email,
    phone: worker.phone,
    address: worker.address,
    status: worker.status,
    role: worker.role,
  })
}

async function getDeliveryWorker(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw createError('Invalid Delivery Boy ID.')
  const worker = await User.findOne({ _id: req.params.id, role: 'deliveryBoy' })
    .select('name email phone address status createdAt')
    .lean()
  if (!worker) throw createError('Delivery Boy not found.', 404)

  const periodStart = new Date()
  periodStart.setDate(1)
  periodStart.setHours(0, 0, 0, 0)
  const dayStart = new Date()
  dayStart.setHours(0, 0, 0, 0)
  const [orders, payments, dailyCash, monthlyCash] = await Promise.all([
    Order.find({ assignedSupplier: worker._id })
      .select('customerName customerPhone quantity status deliveryDate createdAt totalAmountPaisa paidAmountPaisa statusHistory')
      .sort({ createdAt: -1 })
      .lean(),
    Payment.find({ collectedBy: worker._id, status: 'collected', method: 'cash' })
      .select('order amountPaisa method createdAt')
      .populate('order', 'customerName')
      .sort({ createdAt: -1 })
      .lean(),
    Payment.aggregate([
      { $match: { collectedBy: worker._id, status: 'collected', method: 'cash', createdAt: { $gte: new Date(new Date().setHours(0, 0, 0, 0)) } } },
      { $group: { _id: null, amountPaisa: { $sum: '$amountPaisa' } } },
    ]),
    Payment.aggregate([
      { $match: { collectedBy: worker._id, status: 'collected', method: 'cash', createdAt: { $gte: periodStart } } },
      { $group: { _id: null, amountPaisa: { $sum: '$amountPaisa' } } },
    ]),
  ])
  const changedOnOrAfter = (order, status, date) => order.statusHistory?.some((entry) => (
    entry.status === status && new Date(entry.changedAt) >= date
  )) || false
  return res.json({
    worker,
    orders,
    payments,
    performance: {
      dailyCashPaisa: dailyCash[0]?.amountPaisa || 0,
      monthlyCashPaisa: monthlyCash[0]?.amountPaisa || 0,
      completed: orders.filter((order) => order.status === 'delivered').length,
      failed: orders.filter((order) => order.status === 'failedDelivery').length,
      assigned: orders.length,
      active: orders.filter((order) => ['assigned', 'outForDelivery'].includes(order.status)).length,
      amountPaisa: payments.reduce((total, payment) => total + payment.amountPaisa, 0),
      dailyDelivered: orders.filter((order) => changedOnOrAfter(order, 'delivered', dayStart)).length,
      dailyFailed: orders.filter((order) => changedOnOrAfter(order, 'failedDelivery', dayStart)).length,
      monthlyDelivered: orders.filter((order) => changedOnOrAfter(order, 'delivered', periodStart)).length,
      monthlyFailed: orders.filter((order) => changedOnOrAfter(order, 'failedDelivery', periodStart)).length,
    },
  })
}

async function updateDeliveryWorker(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw createError('Invalid Delivery Boy ID.')
  const updates = {}
  for (const field of ['name', 'email', 'phone', 'address', 'status']) {
    if (Object.hasOwn(req.body, field)) updates[field] = req.body[field]
  }
  if (Object.hasOwn(updates, 'name')) {
    updates.name = String(updates.name).trim()
    if (updates.name.length < 2 || updates.name.length > 100) throw createError('Enter a valid name.')
  }
  if (Object.hasOwn(updates, 'email')) {
    updates.email = String(updates.email).trim().toLowerCase()
    if (!validEmail(updates.email) || updates.email.length > 150) throw createError('Enter a valid email address.')
    const duplicate = await User.exists({ email: updates.email, _id: { $ne: req.params.id } })
    if (duplicate) throw createError('A user with this email already exists.', 409)
  }
  if (Object.hasOwn(updates, 'phone')) {
    updates.phone = String(updates.phone).trim()
    if (updates.phone.length > 30) throw createError('Phone number cannot exceed 30 characters.')
  }
  if (Object.hasOwn(updates, 'address')) {
    updates.address = String(updates.address).trim()
    if (updates.address.length > 300) throw createError('Address cannot exceed 300 characters.')
  }
  if (Object.hasOwn(updates, 'status') && !accountStatuses.includes(updates.status)) {
    throw createError('Choose active, inactive, or blocked status.')
  }
  if (Object.keys(updates).length === 0) throw createError('No valid Delivery Boy details were provided.')

  const existingWorker = await User.findOne({ _id: req.params.id, role: 'deliveryBoy' }).select('status')
  if (!existingWorker) throw createError('Delivery Boy not found.', 404)
  const statusChanged = Object.hasOwn(updates, 'status') && existingWorker.status !== updates.status
  const worker = await User.findOneAndUpdate(
    { _id: req.params.id, role: 'deliveryBoy' },
    { $set: updates },
    { returnDocument: 'after', runValidators: true },
  ).select('name email phone address status role updatedAt')
  if (!worker) throw createError('Delivery Boy not found.', 404)
  if (statusChanged) {
    await sendNotification({
      recipient: worker._id,
      title: 'Account status updated',
      message: `Your Delivery Boy account is now ${worker.status}.`,
      type: 'account',
      link: '/delivery',
      eventKey: `delivery-worker:${worker._id}:status:${worker.status}:${worker.updatedAt.toISOString()}`,
    })
    await sendNotification({
      role: 'manager',
      title: 'Delivery Boy account status changed',
      message: `${worker.name}'s account status is now ${worker.status}.`,
      type: 'account',
      link: '/manager/delivery-boys',
      eventKey: `delivery-worker:${worker._id}:status:${worker.status}:${worker.updatedAt.toISOString()}:manager`,
    })
  }
  return res.json(worker)
}

module.exports = {
  createDeliveryWorker,
  getDeliveryWorker,
  getDeliveryWorkers,
  updateDeliveryWorker,
}
