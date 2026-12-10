const mongoose = require('mongoose')
const Bottle = require('../models/Bottle')
const BottleTransaction = require('../models/BottleTransaction')
const Customer = require('../models/Customer')
const Order = require('../models/Order')
const User = require('../models/User')
const Payment = require('../models/Payment')
const sendNotification = require('../utils/notifications')

function createError(message, statusCode = 400) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

function canViewOrder(user, order) {
  if (user.role === 'manager') return true
  if (user.role === 'customer') return order.customer.toString() === user.id
  return order.assignedSupplier?.toString() === user.id
}

async function reserveBottles(bottles, order, changedBy, session, note) {
  const reservation = await Bottle.updateMany(
    {
      _id: { $in: bottles.map((bottle) => bottle._id) },
      status: 'filledAtPlant',
      $or: [{ reservedOrder: null }, { reservedOrder: { $exists: false } }],
    },
    { $set: { reservedOrder: order._id } },
    { session },
  )
  if (reservation.modifiedCount !== bottles.length) {
    throw createError('Stock changed during reservation. Refresh and try again.', 409)
  }
  if (bottles.length) {
    await BottleTransaction.insertMany(bottles.map((bottle) => ({
      bottle: bottle._id,
      bottleCode: bottle.bottleCode,
      customer: order.customer,
      order: order._id,
      type: 'reserved',
      changedBy,
      note,
    })), { session })
  }
}

async function releaseReservedBottles(order, changedBy, session, note) {
  const bottles = await Bottle.find({ reservedOrder: order._id }).session(session)
  if (!bottles.length) return
  await Bottle.updateMany(
    { _id: { $in: bottles.map((bottle) => bottle._id) }, reservedOrder: order._id },
    { $set: { reservedOrder: null } },
    { session },
  )
  await BottleTransaction.insertMany(bottles.map((bottle) => ({
    bottle: bottle._id,
    bottleCode: bottle.bottleCode,
    customer: order.customer,
    order: order._id,
    type: 'reservationReleased',
    changedBy,
    note,
  })), { session })
}

async function getOrders(req, res) {
  const filter = {}

  if (req.user.role === 'customer') {
    filter.customer = req.user.id
  } else if (req.user.role === 'deliveryBoy') {
    filter.assignedSupplier = req.user.id
    filter.status = { $ne: 'cancelled' }
  }

  const orders = await Order.find(filter)
    .populate('assignedSupplier', 'name email')
    .populate('assignmentHistory.assignedTo', 'name')
    .populate('assignmentHistory.assignedBy', 'name')
    .populate('statusHistory.changedBy', 'name role')
    .sort({ createdAt: -1 })
    .lean()
  res.json(orders)
}

async function getOrder(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid order ID.' })
  }

  const order = await Order.findById(req.params.id).lean()
  if (!order) return res.status(404).json({ message: 'Order not found.' })
  if (!canViewOrder(req.user, order)) {
    return res.status(403).json({ message: 'You cannot access this order.' })
  }

  return res.json(order)
}

async function createOrder(req, res) {
  const {
    quantity,
    deliveryAddress,
    deliveryDate,
    timeSlot,
    instructions,
    paymentMethod,
  } = req.body

  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
    return res.status(400).json({ message: 'Bottle quantity must be a whole number from 1 to 100.' })
  }

  const parsedDeliveryDate = new Date(deliveryDate)
  if (!deliveryDate || Number.isNaN(parsedDeliveryDate.getTime())) {
    return res.status(400).json({ message: 'Choose a valid delivery date.' })
  }
  if (parsedDeliveryDate < new Date(new Date().setHours(0, 0, 0, 0))) {
    return res.status(400).json({ message: 'Delivery date cannot be in the past.' })
  }

  if (typeof deliveryAddress !== 'string' || !deliveryAddress.trim()) {
    return res.status(400).json({ message: 'Delivery address is required.' })
  }
  if (!['morning', 'afternoon', 'evening'].includes(timeSlot)) {
    return res.status(400).json({ message: 'Choose a valid delivery time slot.' })
  }
  if (!['cashOnDelivery', 'bankTransfer', 'easypaisa', 'jazzcash'].includes(paymentMethod)) {
    return res.status(400).json({ message: 'Choose a valid payment method.' })
  }
  if (instructions !== undefined && (typeof instructions !== 'string' || instructions.length > 500)) {
    return res.status(400).json({ message: 'Instructions must be 500 characters or fewer.' })
  }

  const customerContact = await Customer.findOne({ email: req.user.email }).select('phone').lean()
  const session = await mongoose.startSession()
  let order
  try {
    await session.withTransaction(async () => {
      ;[order] = await Order.create([{
        customer: req.user.id,
        customerName: req.user.name,
        customerPhone: customerContact?.phone || '',
        quantity,
        deliveryAddress: deliveryAddress.trim(),
        deliveryDate: parsedDeliveryDate,
        timeSlot,
        instructions: instructions?.trim() || '',
        paymentMethod,
        statusHistory: [{ status: 'pending', changedBy: req.user.id, note: 'Order placed by customer.' }],
      }], { session })
      await sendNotification({
        role: 'manager',
        title: 'New customer order',
        message: `${order.customerName} placed an order for ${order.quantity} bottle(s).`,
        type: 'order',
        link: '/manager/orders',
        eventKey: `order:${order._id}:created`,
        session,
      })
    })
  } finally {
    await session.endSession()
  }
  return res.status(201).json(order)
}

async function getDeliveryWorkers(req, res) {
  const deliveryWorkers = await User.find({ role: 'deliveryBoy', status: 'active' })
    .select('name email')
    .sort({ name: 1 })
    .lean()
  return res.json(deliveryWorkers)
}

async function assignOrder(req, res) {
  if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.body.supplierId)) {
    return res.status(400).json({ message: 'A valid order ID and delivery worker ID are required.' })
  }

  const session = await mongoose.startSession()
  let order
  let assignedWorker
  let wasReassignment = false
  let unchangedAssignment = false
  try {
    await session.withTransaction(async () => {
      assignedWorker = await User.findOne({
        _id: req.body.supplierId,
        role: 'deliveryBoy',
        status: 'active',
      }).select('_id name').session(session)
      if (!assignedWorker) throw createError('Choose an active delivery worker.', 400)

      order = await Order.findById(req.params.id).session(session)
      if (!order) throw createError('Order not found.', 404)
      if (order.status !== 'confirmed' && order.status !== 'assigned') {
        throw createError('Only confirmed or assigned orders can be assigned.', 409)
      }
      const reservedCount = await Bottle.countDocuments({
        reservedOrder: order._id,
        status: 'filledAtPlant',
      }).session(session)
      if (reservedCount !== order.quantity) {
        throw createError(`Order reservation is incomplete. Reserved: ${reservedCount}; required: ${order.quantity}.`, 409)
      }
      if (order.status === 'assigned' && order.assignedSupplier?.toString() === assignedWorker._id.toString()) {
        unchangedAssignment = true
        return
      }

      const previousWorker = order.assignedSupplier
      wasReassignment = Boolean(previousWorker && previousWorker.toString() !== assignedWorker._id.toString())
      order.assignedSupplier = assignedWorker._id
      order.status = 'assigned'
      order.assignmentHistory.push({
        assignedTo: assignedWorker._id,
        assignedBy: req.user.id,
      })
      order.statusHistory.push({
        status: 'assigned',
        changedBy: req.user.id,
        note: wasReassignment ? 'Order reassigned to a delivery worker.' : 'Order assigned to a delivery worker.',
      })
      await order.save({ session })
      const eventSuffix = `assignment:${order.assignmentHistory.length}`
      await sendNotification({
        recipient: assignedWorker._id,
        title: wasReassignment ? 'Order reassigned to you' : 'New assigned order',
        message: `Order ${order._id.toString().slice(-8).toUpperCase()} is assigned to you.`,
        type: 'assignment',
        link: '/delivery',
        eventKey: `order:${order._id}:${eventSuffix}:worker:${assignedWorker._id}`,
        session,
      })
      await sendNotification({
        recipient: order.customer,
        title: 'Order assigned',
        message: `A delivery worker has been assigned to your order.`,
        type: 'order',
        link: '/customer',
        eventKey: `order:${order._id}:${eventSuffix}:customer`,
        session,
      })
    })
  } finally {
    await session.endSession()
  }
  if (unchangedAssignment) return res.json(order)
  return res.json(order)
}

async function updateOrderStatus(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid order ID.' })
  }

  const { status, note = '', totalAmountPaisa, reason = '' } = req.body
  if (typeof note !== 'string' || note.length > 300) {
    return res.status(400).json({ message: 'Status note must be 300 characters or fewer.' })
  }
  if (typeof reason !== 'string' || reason.length > 500) {
    return res.status(400).json({ message: 'Reason must be 500 characters or fewer.' })
  }

  const managerTransitions = {
    pending: ['confirmed', 'cancelled'],
    awaitingStock: ['confirmed', 'cancelled'],
    confirmed: ['cancelled'],
    assigned: ['cancelled'],
  }
  const deliveryTransitions = {
    assigned: ['outForDelivery'],
    outForDelivery: ['delivered', 'failedDelivery'],
  }
  const customerTransitions = { pending: ['cancelled'] }
  const transitions = req.user.role === 'manager'
    ? managerTransitions
    : req.user.role === 'customer'
      ? customerTransitions
      : deliveryTransitions

  const session = await mongoose.startSession()
  let updatedOrder
  let insufficientStock
  try {
    await session.withTransaction(async () => {
      const order = await Order.findById(req.params.id).session(session)
      if (!order) throw createError('Order not found.', 404)
      if (!canViewOrder(req.user, order)) throw createError('You cannot update this order.', 403)
      if (!transitions[order.status]?.includes(status)) {
        throw createError(`Order cannot move from ${order.status} to ${status}.`, 409)
      }

      if (req.user.role === 'manager' && status === 'confirmed') {
        if (!Number.isSafeInteger(totalAmountPaisa) || totalAmountPaisa <= 0) {
          throw createError('Set the confirmed order total in paisa.')
        }
        const availableBottles = await Bottle.find({
          status: 'filledAtPlant',
          $or: [{ reservedOrder: null }, { reservedOrder: { $exists: false } }],
        }).sort({ createdAt: 1 }).limit(order.quantity).session(session)
        if (availableBottles.length < order.quantity) {
          if (order.status !== 'awaitingStock') {
            order.status = 'awaitingStock'
            order.statusHistory.push({
              status: 'awaitingStock',
              changedBy: req.user.id,
              note: `Insufficient filled-bottle stock. Available: ${availableBottles.length}; required: ${order.quantity}.`,
            })
            await order.save({ session })
          }
          insufficientStock = `Insufficient filled-bottle stock. Available: ${availableBottles.length}; required: ${order.quantity}.`
          updatedOrder = order
          return
        }
        await reserveBottles(availableBottles, order, req.user.id, session, 'Reserved for confirmed customer order.')
        order.totalAmountPaisa = totalAmountPaisa
      }

      if (status === 'delivered') {
        throw createError('Deliver the order using the bottle scan workflow.', 409)
      }
      if (status === 'failedDelivery' && !reason.trim()) {
        throw createError('A reason is required when a delivery fails.')
      }
      if (status === 'cancelled' && !reason.trim()) {
        throw createError('Enter a cancellation reason.')
      }
      if (status === 'cancelled' && (
        (order.paidAmountPaisa || 0) > 0
        || (order.pendingAmountPaisa || 0) > 0
        || await Payment.exists({ order: order._id, status: { $in: ['pending', 'verified', 'collected'] } }).session(session)
      )) {
        throw createError('Resolve or refund recorded payments before cancelling this order.', 409)
      }

      order.status = status
      if (status === 'cancelled') {
        order.cancellationReason = reason.trim()
        order.cancelledAt = new Date()
        order.cancelledBy = req.user.id
        await releaseReservedBottles(order, req.user.id, session, `Released because order was cancelled: ${reason.trim()}`)
      }
      if (status === 'failedDelivery') {
        order.failureReason = reason.trim()
        await releaseReservedBottles(order, req.user.id, session, `Released because delivery failed: ${reason.trim()}`)
      }
      order.statusHistory.push({
        status,
        changedBy: req.user.id,
        note: (status === 'cancelled' || status === 'failedDelivery')
          ? reason.trim()
          : note.trim(),
      })
      await order.save({ session })
      const eventKey = `order:${order._id}:status:${order.statusHistory.length}`
      const customerTitles = {
        confirmed: 'Order confirmed',
        outForDelivery: 'Order out for delivery',
        delivered: 'Order delivered',
        failedDelivery: 'Delivery failed',
        cancelled: 'Order cancelled',
      }
      await sendNotification({
        recipient: order.customer,
        title: customerTitles[status] || 'Order updated',
        message: status === 'failedDelivery'
          ? `Delivery failed: ${reason.trim()}`
          : status === 'cancelled'
            ? `Order cancelled: ${reason.trim()}`
            : `Your order status is now ${status}.`,
        type: 'order',
        link: '/customer',
        eventKey: `${eventKey}:customer`,
        session,
      })
      if (status === 'failedDelivery') {
        await sendNotification({
          role: 'manager',
          title: 'Failed delivery',
          message: `Order ${order._id.toString().slice(-8).toUpperCase()} failed: ${reason.trim()}`,
          type: 'order',
          link: '/manager/orders',
          eventKey: `${eventKey}:manager`,
          session,
        })
      }
      updatedOrder = order
    })
  } finally {
    await session.endSession()
  }

  if (insufficientStock) {
    return res.status(409).json({ message: insufficientStock, order: updatedOrder })
  }
  return res.json(updatedOrder)
}

async function reopenOrder(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid order ID.' })
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : ''
  if (!reason || reason.length > 500) return res.status(400).json({ message: 'Enter a reopen reason of up to 500 characters.' })

  const session = await mongoose.startSession()
  let reopenedOrder
  try {
    await session.withTransaction(async () => {
      const order = await Order.findById(req.params.id).session(session)
      if (!order) throw createError('Order not found.', 404)
      if (order.status !== 'cancelled') throw createError('Only a cancelled order can be reopened.', 409)
      if (!Number.isSafeInteger(order.totalAmountPaisa) || order.totalAmountPaisa <= 0) {
        throw createError('This order has no confirmed total and cannot be reopened.')
      }
      if ((order.paidAmountPaisa || 0) > 0
        || (order.pendingAmountPaisa || 0) > 0
        || await Payment.exists({
        order: order._id,
        status: { $in: ['pending', 'verified', 'collected'] },
      }).session(session)) {
        throw createError('This order has recorded payments. Resolve the payment/refund before reopening.', 409)
      }

      const bottles = await Bottle.find({
        status: 'filledAtPlant',
        $or: [{ reservedOrder: null }, { reservedOrder: { $exists: false } }],
      }).sort({ createdAt: 1 }).limit(order.quantity).session(session)
      if (bottles.length < order.quantity) throw createError(`Insufficient stock to reopen. Available: ${bottles.length}; required: ${order.quantity}.`, 409)
      await reserveBottles(bottles, order, req.user.id, session, `Reserved after Manager reopened the order: ${reason}`)

      order.status = 'confirmed'
      order.assignedSupplier = null
      order.statusHistory.push({ status: 'confirmed', changedBy: req.user.id, note: `Reopened by Manager: ${reason}` })
      await order.save({ session })
      reopenedOrder = order
    })
  } finally {
    await session.endSession()
  }
  return res.json(reopenedOrder)
}

async function completeDelivery(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid order ID.' })
  }

  const { filledQrTokens, emptyQrTokens = [] } = req.body
  if (!Array.isArray(filledQrTokens) || !Array.isArray(emptyQrTokens)) {
    return res.status(400).json({ message: 'Provide arrays of scanned filled and returned bottle QR tokens.' })
  }
  if (filledQrTokens.some((token) => typeof token !== 'string' || token.length > 100)
    || emptyQrTokens.some((token) => typeof token !== 'string' || token.length > 100)) {
    return res.status(400).json({ message: 'A scanned bottle QR token is invalid.' })
  }
  if (new Set(filledQrTokens).size !== filledQrTokens.length
    || new Set(emptyQrTokens).size !== emptyQrTokens.length
    || filledQrTokens.some((token) => emptyQrTokens.includes(token))) {
    return res.status(400).json({ message: 'A bottle cannot be scanned more than once in this delivery.' })
  }

  const session = await mongoose.startSession()
  let result

  try {
    await session.withTransaction(async () => {
      const order = await Order.findById(req.params.id).session(session)
      if (!order) throw createError('Order not found.', 404)
      if (order.assignedSupplier?.toString() !== req.user.id) {
        throw createError('Only the delivery worker assigned to this order can complete it.', 403)
      }
      if (order.status !== 'outForDelivery') {
        throw createError('Start this delivery before recording bottles.', 409)
      }
      if (filledQrTokens.length !== order.quantity) {
        throw createError(`Scan exactly ${order.quantity} filled bottles for this order.`, 400)
      }

      const filledBottles = await Bottle.find({ qrToken: { $in: filledQrTokens } }).session(session)
      const emptyBottles = emptyQrTokens.length
        ? await Bottle.find({ qrToken: { $in: emptyQrTokens } }).session(session)
        : []

      if (filledBottles.length !== filledQrTokens.length
        || filledBottles.some((bottle) => (
          bottle.status !== 'filledAtPlant'
          || bottle.reservedOrder?.toString() !== order._id.toString()
        ))) {
        throw createError('One or more filled bottle QR codes are invalid or not available in plant stock.', 409)
      }
      if (emptyBottles.length !== emptyQrTokens.length
        || emptyBottles.some((bottle) => (
          bottle.status !== 'withCustomer'
          || bottle.currentCustomer?.toString() !== order.customer.toString()
        ))) {
        throw createError('Returned bottles must belong to this customer and be marked as issued.', 409)
      }

      for (const bottle of filledBottles) {
        bottle.status = 'withCustomer'
        bottle.currentCustomer = order.customer
        bottle.lastCustomer = order.customer
        bottle.lastDeliveryBoy = req.user.id
        bottle.lastOrder = order._id
        bottle.reservedOrder = null
      }
      for (const bottle of emptyBottles) {
        bottle.status = 'emptyAtPlant'
        bottle.inspectionStatus = 'pending'
        bottle.currentCustomer = null
        bottle.lastCustomer = order.customer
        bottle.lastDeliveryBoy = req.user.id
        bottle.lastOrder = order._id
      }

      await Bottle.bulkSave([...filledBottles, ...emptyBottles], { session })
      await BottleTransaction.insertMany([
        ...filledBottles.map((bottle) => ({
          bottle: bottle._id,
          bottleCode: bottle.bottleCode,
          customer: order.customer,
          supplier: req.user.id,
          order: order._id,
          type: 'delivered',
          changedBy: req.user.id,
        })),
        ...emptyBottles.map((bottle) => ({
          bottle: bottle._id,
          bottleCode: bottle.bottleCode,
          customer: order.customer,
          supplier: req.user.id,
          order: order._id,
          type: 'returned',
          changedBy: req.user.id,
        })),
      ], { session })

      order.deliveredBottles = filledBottles.map((bottle) => bottle._id)
      order.returnedBottles = emptyBottles.map((bottle) => bottle._id)
      order.status = 'delivered'
      order.statusHistory.push({
        status: 'delivered',
        changedBy: req.user.id,
        note: `Recorded ${filledBottles.length} delivered and ${emptyBottles.length} returned bottles.`,
      })
      await order.save({ session })
      await sendNotification({
        recipient: order.customer,
        title: 'Order delivered',
        message: `Your delivery was completed. ${filledBottles.length} filled bottle(s) issued and ${emptyBottles.length} empty bottle(s) returned.`,
        type: 'order',
        link: '/customer',
        eventKey: `order:${order._id}:status:${order.statusHistory.length}:customer`,
        session,
      })
      await sendNotification({
        role: 'manager',
        title: 'Delivery completed',
        message: `Order ${order._id.toString().slice(-8).toUpperCase()} was delivered.`,
        type: 'order',
        link: '/manager/orders',
        eventKey: `order:${order._id}:status:${order.statusHistory.length}:manager`,
        session,
      })
      result = order
    })
  } finally {
    await session.endSession()
  }

  return res.json(result)
}

module.exports = {
  assignOrder,
  completeDelivery,
  createOrder,
  getDeliveryWorkers,
  getOrder,
  getOrders,
  reopenOrder,
  updateOrderStatus,
}
