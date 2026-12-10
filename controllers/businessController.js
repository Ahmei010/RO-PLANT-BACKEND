const mongoose = require('mongoose')
const Vendor = require('../models/Vendor')
const Purchase = require('../models/Purchase')
const SupplierPayment = require('../models/SupplierPayment')
const Complaint = require('../models/Complaint')
const Schedule = require('../models/Schedule')
const Notification = require('../models/Notification')
const Expense = require('../models/Expense')
const Order = require('../models/Order')
const Bottle = require('../models/Bottle')
const Payment = require('../models/Payment')
const sendNotification = require('../utils/notifications')

function error(message, statusCode = 400) {
  const result = new Error(message)
  result.statusCode = statusCode
  return result
}

async function createNotification(data) {
  return sendNotification(data)
}

async function getVendors(req, res) {
  const vendors = await Vendor.aggregate([
    { $lookup: { from: Purchase.collection.name, localField: '_id', foreignField: 'vendor', as: 'vendorPurchases' } },
    { $lookup: { from: SupplierPayment.collection.name, localField: '_id', foreignField: 'vendor', as: 'vendorPayments' } },
    {
      $addFields: {
        payablePaisa: {
          $max: [0, {
            $subtract: [
              { $sum: '$vendorPurchases.totalPaisa' },
              { $sum: '$vendorPayments.amountPaisa' },
            ],
          }],
        },
      },
    },
    { $project: { vendorPurchases: 0, vendorPayments: 0 } },
    { $sort: { createdAt: -1 } },
  ])
  res.json(vendors)
}

async function createVendor(req, res) {
  const { name, contactName = '', phone = '', email = '', address = '', supplyItem = '', status = 'active' } = req.body
  if (typeof name !== 'string' || name.trim().length < 2) throw error('Enter a vendor name.')
  if (!['active', 'inactive'].includes(status)) throw error('Choose a valid vendor status.')
  const vendor = await Vendor.create({ name, contactName, phone, email, address, supplyItem, status })
  res.status(201).json(vendor)
}

async function updateVendor(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw error('Invalid vendor ID.')
  const fields = ['name', 'contactName', 'phone', 'email', 'address', 'supplyItem', 'status']
  const updates = Object.fromEntries(fields.filter((field) => Object.hasOwn(req.body, field)).map((field) => [field, req.body[field]]))
  if (Object.keys(updates).length === 0) throw error('No vendor details were provided.')
  if (Object.hasOwn(updates, 'name') && String(updates.name).trim().length < 2) throw error('Enter a valid vendor name.')
  if (Object.hasOwn(updates, 'status') && !['active', 'inactive'].includes(updates.status)) throw error('Choose a valid vendor status.')
  const vendor = await Vendor.findByIdAndUpdate(req.params.id, updates, { returnDocument: 'after', runValidators: true })
  if (!vendor) throw error('Vendor not found.', 404)
  res.json(vendor)
}

async function getPurchases(req, res) {
  const filter = req.query.vendorId && mongoose.isValidObjectId(req.query.vendorId)
    ? { vendor: req.query.vendorId } : {}
  res.json(await Purchase.find(filter).populate('vendor', 'name').sort({ purchaseDate: -1 }).lean())
}

async function createPurchase(req, res) {
  const { vendorId, item, quantity, unitCostPaisa, purchaseDate, invoiceReference = '' } = req.body
  if (!mongoose.isValidObjectId(vendorId)) throw error('A valid vendor is required.')
  if (!item || !Number.isInteger(quantity) || quantity < 1 || !Number.isInteger(unitCostPaisa) || unitCostPaisa < 1) {
    throw error('Enter item, quantity and unit cost correctly.')
  }
  const session = await mongoose.startSession()
  let purchase
  try {
    await session.withTransaction(async () => {
      const vendor = await Vendor.findById(vendorId).session(session)
      if (!vendor) throw error('Vendor not found.', 404)
      const totalPaisa = quantity * unitCostPaisa
      ;[purchase] = await Purchase.create([{ vendor: vendor._id, item, quantity, unitCostPaisa, totalPaisa, purchaseDate: purchaseDate || new Date(), invoiceReference, createdBy: req.user.id }], { session })
      vendor.payablePaisa += totalPaisa
      await vendor.save({ session })
      await createNotification({
        role: 'manager',
        title: 'New purchase recorded',
        message: `${item}: PKR ${(totalPaisa / 100).toFixed(2)} payable to ${vendor.name}.`,
        type: 'purchase',
        link: '/manager/business',
        eventKey: `purchase:${purchase._id}:created`,
        session,
      })
    })
  } finally { await session.endSession() }
  res.status(201).json(purchase)
}

async function recordSupplierPayment(req, res) {
  const { vendorId, purchaseId = null, amountPaisa, reference = '', note = '', method = 'cash', paidAt = new Date() } = req.body
  if (!mongoose.isValidObjectId(vendorId) || !Number.isInteger(amountPaisa) || amountPaisa < 1) throw error('Valid vendor and amount are required.')
  if (purchaseId && !mongoose.isValidObjectId(purchaseId)) throw error('Invalid purchase ID.')
  if (!['cash', 'bankTransfer', 'easypaisa', 'jazzcash'].includes(method)) throw error('Choose a valid vendor payment method.')
  const paymentDate = new Date(paidAt)
  if (Number.isNaN(paymentDate.getTime())) throw error('Choose a valid payment date.')
  const session = await mongoose.startSession()
  let payment
  try {
    await session.withTransaction(async () => {
      const vendor = await Vendor.findById(vendorId).session(session)
      if (!vendor) throw error('Vendor not found.', 404)
      const [purchaseTotal] = await Purchase.aggregate([
        { $match: { vendor: vendor._id } },
        { $group: { _id: null, totalPaisa: { $sum: '$totalPaisa' } } },
      ]).session(session)
      const [paymentTotal] = await SupplierPayment.aggregate([
        { $match: { vendor: vendor._id } },
        { $group: { _id: null, totalPaisa: { $sum: '$amountPaisa' } } },
      ]).session(session)
      const payablePaisa = Math.max(0, (purchaseTotal?.totalPaisa || 0) - (paymentTotal?.totalPaisa || 0))
      if (amountPaisa > payablePaisa) throw error('Payment cannot exceed vendor payable balance.')
      if (purchaseId) {
        const purchase = await Purchase.findOne({ _id: purchaseId, vendor: vendorId }).session(session)
        if (!purchase) throw error('Purchase not found.', 404)
        const remaining = purchase.totalPaisa - purchase.paidPaisa
        if (amountPaisa > remaining) throw error('Payment cannot exceed this purchase balance.')
        purchase.paidPaisa += amountPaisa
        purchase.status = purchase.paidPaisa >= purchase.totalPaisa ? 'paid' : 'partial'
        await purchase.save({ session })
      }
      vendor.payablePaisa = payablePaisa - amountPaisa
      await vendor.save({ session })
      ;[payment] = await SupplierPayment.create([{
        vendor: vendorId,
        purchase: purchaseId,
        amountPaisa,
        method,
        reference,
        note,
        paidAt: paymentDate,
        recordedBy: req.user.id,
      }], { session })
    })
  } finally { await session.endSession() }
  res.status(201).json(payment)
}

async function getSupplierPayments(req, res) {
  const filter = req.query.vendorId && mongoose.isValidObjectId(req.query.vendorId) ? { vendor: req.query.vendorId } : {}
  res.json(await SupplierPayment.find(filter)
    .populate('vendor', 'name')
    .populate('purchase', 'item invoiceReference')
    .sort({ paidAt: -1 })
    .lean())
}

async function getComplaints(req, res) {
  const filter = req.user.role === 'customer' ? { customer: req.user.id } : {}
  res.json(await Complaint.find(filter).populate('customer', 'name email').sort({ createdAt: -1 }).lean())
}

async function createComplaint(req, res) {
  const { category, description } = req.body
  if (!['Bottle', 'Delivery', 'Payment', 'Quality', 'Other'].includes(category)
    || typeof description !== 'string'
    || !description.trim()
    || description.length > 2000) {
    throw error('Choose a category and enter a description of up to 2,000 characters.')
  }
  const complaint = await Complaint.create({ customer: req.user.id, category, description: description.trim(), history: [{ status: 'Pending', changedBy: req.user.id, note: 'Complaint submitted.' }] })
  await createNotification({
    role: 'manager',
    title: 'New complaint',
    message: `${category} complaint submitted.`,
    type: 'complaint',
    link: '/manager/business',
    eventKey: `complaint:${complaint._id}:created`,
  })
  res.status(201).json(complaint)
}

async function updateComplaint(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw error('Invalid complaint ID.')
  const complaint = await Complaint.findById(req.params.id)
  if (!complaint) throw error('Complaint not found.', 404)
  const { status, response = '' } = req.body
  if (!['Pending', 'In Progress', 'Resolved'].includes(status)) throw error('Invalid complaint status.')
  const allowedNext = {
    Pending: ['In Progress', 'Resolved'],
    'In Progress': ['Resolved'],
    Resolved: [],
  }
  if (!allowedNext[complaint.status]?.includes(status)) throw error(`Complaint cannot move from ${complaint.status} to ${status}.`, 409)
  if (typeof response !== 'string' || response.length > 2000) throw error('Response is too long.')
  complaint.status = status
  complaint.managerResponse = response.trim()
  complaint.assignedTo = req.user.id
  if (status === 'Resolved') complaint.resolvedAt = new Date()
  complaint.history.push({ status, changedBy: req.user.id, note: response.trim() || `Status changed to ${status}.` })
  await complaint.save()
  await createNotification({
    recipient: complaint.customer,
    title: 'Complaint updated',
    message: `Your complaint is ${status.toLowerCase()}${response.trim() ? ': ' + response.trim() : '.'}`,
    type: 'complaint',
    link: '/customer',
    eventKey: `complaint:${complaint._id}:history:${complaint.history.length}`,
  })
  res.json(complaint)
}

async function getSchedules(req, res) {
  const filter = req.user.role === 'customer' ? { customer: req.user.id } : {}
  res.json(await Schedule.find(filter).sort({ nextRunDate: 1 }).lean())
}

async function createSchedule(req, res) {
  const { quantity, deliveryAddress, timeSlot, weekdays, nextRunDate, paymentMethod, instructions = '' } = req.body
  const parsedNextRunDate = typeof nextRunDate === 'string' ? new Date(nextRunDate) : null
  if (!Number.isSafeInteger(quantity)
    || quantity < 1
    || quantity > 100
    || typeof deliveryAddress !== 'string'
    || !deliveryAddress.trim()
    || deliveryAddress.length > 300
    || !parsedNextRunDate
    || Number.isNaN(parsedNextRunDate.getTime())) {
    throw error('Enter a quantity from 1 to 100, a delivery address, and a valid next run date.')
  }
  if (!['morning', 'afternoon', 'evening'].includes(timeSlot)
    || !['cashOnDelivery', 'bankTransfer', 'easypaisa', 'jazzcash'].includes(paymentMethod)) {
    throw error('Choose a valid time slot and payment method.')
  }
  if (typeof instructions !== 'string' || instructions.length > 500) {
    throw error('Instructions must be 500 characters or fewer.')
  }
  if (!Array.isArray(weekdays) || weekdays.length === 0 || weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)) throw error('Choose valid weekdays.')
  const schedule = await Schedule.create({ customer: req.user.id, quantity, deliveryAddress: deliveryAddress.trim(), timeSlot, weekdays: [...new Set(weekdays)], nextRunDate: parsedNextRunDate, paymentMethod, instructions: instructions.trim() })
  await createNotification({
    recipient: req.user.id,
    title: 'Recurring delivery schedule created',
    message: `Your recurring schedule for ${schedule.quantity} bottle(s) is active.`,
    type: 'schedule',
    link: '/customer',
    eventKey: `schedule:${schedule._id}:created`,
  })
  res.status(201).json(schedule)
}

async function updateSchedule(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw error('Invalid schedule ID.')
  const schedule = await Schedule.findOne({ _id: req.params.id, customer: req.user.id })
  if (!schedule) throw error('Schedule not found.', 404)
  if (!['active', 'paused', 'cancelled'].includes(req.body.status)) throw error('Invalid schedule status.')
  schedule.status = req.body.status
  await schedule.save()
  res.json(schedule)
}

async function getNotifications(req, res) {
  const audienceFilter = req.user.role === 'manager'
    ? { $or: [{ role: 'manager', recipient: null }, { recipient: req.user.id }] }
    : { recipient: req.user.id }
  const notifications = await Notification.find({
    $and: [audienceFilter, { resolvedAt: null }],
  }).sort({ createdAt: -1 }).limit(100).lean()
  const result = notifications.map((item) => {
    const readByCurrentUser = item.readBy?.some((entry) => entry.user?.toString() === req.user.id) || false
    const sharedAnnouncement = item.recipient == null && item.role === 'manager'
    return { ...item, isRead: sharedAnnouncement ? Boolean(item.readAt || readByCurrentUser) : Boolean(item.readAt) }
  })
  return res.json({ notifications: result, unreadCount: result.filter((item) => !item.isRead).length })
}

async function markNotificationsRead(req, res) {
  const now = new Date()
  await Notification.updateMany(
    { recipient: req.user.id, readAt: null },
    { $set: { readAt: now } },
  )
  if (req.user.role === 'manager') {
    await Notification.updateMany(
      { recipient: null, role: 'manager', resolvedAt: null, 'readBy.user': { $ne: req.user.id } },
      { $push: { readBy: { user: req.user.id, readAt: now } } },
    )
  }
  return res.json({ message: 'Notifications marked as read.' })
}

async function markNotificationRead(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw error('Invalid notification ID.')
  const notification = await Notification.findOne({
    _id: req.params.id,
    $or: [
      { recipient: req.user.id },
      ...(req.user.role === 'manager' ? [{ recipient: null, role: 'manager' }] : []),
    ],
  })
  if (!notification) throw error('Notification not found.', 404)

  if (notification.recipient?.toString() === req.user.id) {
    notification.readAt = notification.readAt || new Date()
  } else if (!notification.readBy.some((entry) => entry.user.toString() === req.user.id)) {
    notification.readBy.push({ user: req.user.id, readAt: new Date() })
  }
  await notification.save()
  return res.json({ message: 'Notification marked as read.' })
}

async function getExpenses(req, res) {
  const filter = {}
  if (req.query.status === 'active') filter.status = { $ne: 'reversed' }
  else if (req.query.status === 'reversed') filter.status = 'reversed'
  if (req.query.from) {
    const from = new Date(req.query.from)
    if (Number.isNaN(from.getTime())) throw error('Invalid starting expense date.')
    filter.expenseDate = { ...filter.expenseDate, $gte: from }
  }
  if (req.query.to) {
    const to = new Date(req.query.to)
    if (Number.isNaN(to.getTime())) throw error('Invalid ending expense date.')
    to.setHours(23, 59, 59, 999)
    filter.expenseDate = { ...filter.expenseDate, $lte: to }
  }
  res.json(await Expense.find(filter).sort({ expenseDate: -1 }).lean())
}

async function createExpense(req, res) {
  const { category, amountPaisa, expenseDate, description = '' } = req.body
  if (typeof category !== 'string' || !category.trim() || category.length > 100
    || !Number.isSafeInteger(amountPaisa) || amountPaisa < 1) {
    throw error('Enter a category of up to 100 characters and a positive whole-paisa amount.')
  }
  if (typeof description !== 'string' || description.length > 500) {
    throw error('Description must be 500 characters or fewer.')
  }
  const expense = await Expense.create({ category: category.trim(), amountPaisa, expenseDate: expenseDate || new Date(), description, recordedBy: req.user.id })
  res.status(201).json(expense)
}

async function updateExpense(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw error('Invalid expense ID.')
  const { category, amountPaisa, expenseDate, description = '', reason = '' } = req.body
  if (typeof category !== 'string' || !category.trim() || !Number.isSafeInteger(amountPaisa) || amountPaisa < 1) {
    throw error('Enter a category and positive amount in paisa.')
  }
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 300) throw error('An audit reason of up to 300 characters is required.')
  const parsedDate = new Date(expenseDate)
  if (Number.isNaN(parsedDate.getTime())) throw error('Choose a valid expense date.')

  const expense = await Expense.findById(req.params.id)
  if (!expense) throw error('Expense not found.', 404)
  if (expense.status === 'reversed') throw error('A reversed expense cannot be edited.', 409)
  expense.history.push({
    action: 'edited',
    changedBy: req.user.id,
    note: reason.trim(),
    category: expense.category,
    amountPaisa: expense.amountPaisa,
    expenseDate: expense.expenseDate,
    description: expense.description,
  })
  expense.category = category.trim()
  expense.amountPaisa = amountPaisa
  expense.expenseDate = parsedDate
  expense.description = String(description).trim()
  await expense.save()
  return res.json(expense)
}

async function reverseExpense(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw error('Invalid expense ID.')
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : ''
  if (!reason || reason.length > 300) throw error('An audit reason of up to 300 characters is required.')
  const expense = await Expense.findById(req.params.id)
  if (!expense) throw error('Expense not found.', 404)
  if (expense.status === 'reversed') throw error('This expense is already reversed.', 409)
  expense.history.push({
    action: 'reversed',
    changedBy: req.user.id,
    note: reason,
    category: expense.category,
    amountPaisa: expense.amountPaisa,
    expenseDate: expense.expenseDate,
    description: expense.description,
  })
  expense.status = 'reversed'
  await expense.save()
  return res.json(expense)
}

async function getPaymentGatewayStatus(req, res) {
  const configured = Boolean(
    process.env.PAYMENT_GATEWAY_PROVIDER
    && process.env.PAYMENT_GATEWAY_SANDBOX_KEY
    && process.env.PAYMENT_GATEWAY_SANDBOX_SECRET
  )
  res.json({
    provider: process.env.PAYMENT_GATEWAY_PROVIDER || null,
    mode: 'sandbox',
    configured,
    settlementEnabled: false,
    manualReferenceVerification: true,
  })
}

async function generateScheduledOrders(scheduleId = null) {
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const scheduleFilter = {
    status: 'active',
    nextRunDate: { $lte: today },
  }
  if (scheduleId) scheduleFilter._id = scheduleId
  const schedules = await Schedule.find(scheduleFilter).lean()

  let createdCount = 0
  for (const schedule of schedules) {
    const occurrence = new Date(schedule.nextRunDate)
    const dateKey = occurrence.toISOString().slice(0, 10)
    const alreadyGenerated = schedule.generatedDates?.some((date) =>
      new Date(date).toISOString().slice(0, 10) === dateKey,
    )
    if (!alreadyGenerated) {
      const customer = await require('../models/User').findById(schedule.customer).select('name phone').lean()
      if (customer) {
        const existing = await Order.findOne({
          schedule: schedule._id,
          scheduledDate: { $gte: occurrence, $lt: new Date(occurrence.getTime() + 86400000) },
        }).select('_id').lean()
        if (!existing) {
          try {
            const [generatedOrder] = await Order.create([{
              customer: schedule.customer,
              customerName: customer.name,
              customerPhone: customer.phone || '',
              quantity: schedule.quantity,
              deliveryAddress: schedule.deliveryAddress,
              deliveryDate: occurrence,
              timeSlot: schedule.timeSlot,
              instructions: schedule.instructions,
              paymentMethod: schedule.paymentMethod,
              schedule: schedule._id,
              scheduledDate: occurrence,
              status: 'pending',
              statusHistory: [{ status: 'pending', changedBy: schedule.customer, note: 'Created from recurring delivery schedule.' }],
            }])
            createdCount++
            await createNotification({
              recipient: schedule.customer,
              title: 'Scheduled order created',
              message: `A scheduled delivery for ${generatedOrder.quantity} bottle(s) has been created.`,
              type: 'order',
              link: '/customer',
              eventKey: `order:${generatedOrder._id}:created`,
            })
          } catch (error) {
            if (error.code !== 11000) throw error
            const generatedOrder = await Order.exists({
              schedule: schedule._id,
              scheduledDate: { $gte: occurrence, $lt: new Date(occurrence.getTime() + 86400000) },
            })
            if (!generatedOrder) throw error
          }
        }
      }
      await Schedule.updateOne(
        { _id: schedule._id, generatedDates: { $nin: [occurrence] } },
        { $addToSet: { generatedDates: occurrence }, $set: { lastGeneratedDate: occurrence } },
      )
    }

    let next = new Date(occurrence)
    do {
      next = new Date(next.getTime() + 86400000)
    } while (!schedule.weekdays.includes(next.getDay()) || next <= today)
    await Schedule.updateOne({ _id: schedule._id }, { $set: { nextRunDate: next } })
  }
  return createdCount
}

async function getReports(req, res) {
  const period = req.query.period === 'month' ? 'month' : req.query.period === 'week' ? 'week' : 'day'
  const now = new Date()
  const start = period === 'day'
    ? new Date(now.getFullYear(), now.getMonth(), now.getDate())
    : period === 'week'
      ? new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
      : new Date(now.getFullYear(), now.getMonth(), 1)
  const [orders, deliveredOrders, cashPayments, verifiedDigitalPayments, expenses, purchases, supplierPayments, bottles, pendingOrders, awaitingStockOrders, customerOutstandingOrders, vendors] = await Promise.all([
    Order.find({ createdAt: { $gte: start, $lte: now } }).lean(),
    Order.find({
      status: 'delivered',
      statusHistory: { $elemMatch: { status: 'delivered', changedAt: { $gte: start, $lte: now } } },
    }).select('totalAmountPaisa').lean(),
    Payment.find({ status: 'collected', method: 'cash', createdAt: { $gte: start, $lte: now } }).lean(),
    Payment.find({
      status: 'verified',
      method: { $in: ['bankTransfer', 'easypaisa', 'jazzcash'] },
      $or: [
        { reviewedAt: { $gte: start, $lte: now } },
        { reviewedAt: null, createdAt: { $gte: start, $lte: now } },
      ],
    }).lean(),
    Expense.find({ expenseDate: { $gte: start, $lte: now }, status: { $ne: 'reversed' } }).lean(),
    Purchase.find({ purchaseDate: { $gte: start, $lte: now } }).lean(),
    SupplierPayment.find({ paidAt: { $gte: start, $lte: now } }).lean(),
    Bottle.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Order.countDocuments({ status: 'pending' }),
    Order.countDocuments({ status: 'awaitingStock' }),
    Order.find({ status: 'delivered', paymentStatus: { $ne: 'paid' } }).select('totalAmountPaisa paidAmountPaisa').lean(),
    Vendor.aggregate([
      { $lookup: { from: Purchase.collection.name, localField: '_id', foreignField: 'vendor', as: 'vendorPurchases' } },
      { $lookup: { from: SupplierPayment.collection.name, localField: '_id', foreignField: 'vendor', as: 'vendorPayments' } },
      { $project: { balance: { $max: [0, { $subtract: [{ $sum: '$vendorPurchases.totalPaisa' }, { $sum: '$vendorPayments.amountPaisa' }] }] } } },
      { $group: { _id: null, payablePaisa: { $sum: '$balance' } } },
    ]),
  ])
  const cashCollectedPaisa = cashPayments
    .reduce((sum, item) => sum + item.amountPaisa, 0)
  const verifiedDigitalPaisa = verifiedDigitalPayments
    .reduce((sum, item) => sum + item.amountPaisa, 0)
  const deliveredSalesPaisa = deliveredOrders
    .reduce((sum, item) => sum + (item.totalAmountPaisa || 0), 0)
  const expensePaisa = expenses.reduce((sum, item) => sum + item.amountPaisa, 0)
  const purchasePaisa = purchases.reduce((sum, item) => sum + item.totalPaisa, 0)
  const supplierPaymentsPaisa = supplierPayments.reduce((sum, item) => sum + item.amountPaisa, 0)
  const outstandingPaisa = customerOutstandingOrders
    .reduce((sum, item) => sum + Math.max(0, (item.totalAmountPaisa || 0) - (item.paidAmountPaisa || 0)), 0)
  const filledAvailable = await Bottle.countDocuments({
    status: 'filledAtPlant',
    $or: [{ reservedOrder: null }, { reservedOrder: { $exists: false } }],
  })
  const reservedStock = await Bottle.countDocuments({ status: 'filledAtPlant', reservedOrder: { $ne: null } })
  res.json({
    period,
    start,
    ordersCreated: orders.length,
    deliveredOrders: deliveredOrders.length,
    pendingOrders,
    awaitingStockOrders,
    deliveredSalesPaisa,
    cashCollectedPaisa,
    verifiedDigitalPaisa,
    collectedPaisa: cashCollectedPaisa + verifiedDigitalPaisa,
    expensePaisa,
    purchasePaisa,
    supplierPaymentsPaisa,
    vendorPayablePaisa: vendors[0]?.payablePaisa || 0,
    outstandingPaisa,
    bottleStock: {
      ...Object.fromEntries(bottles.map(item => [item._id, item.count])),
      filledAtPlant: filledAvailable,
      reserved: reservedStock,
    },
  })
}

module.exports = {
  createComplaint, createExpense, createPurchase, createSchedule, createVendor,
  generateScheduledOrders,
  getComplaints, getExpenses, getNotifications, getPaymentGatewayStatus, getPurchases, getReports,
  getSchedules, getSupplierPayments, getVendors, markNotificationsRead,
  markNotificationRead,
  recordSupplierPayment, reverseExpense, updateComplaint, updateExpense, updateSchedule, updateVendor,
}
