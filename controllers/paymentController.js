const mongoose = require('mongoose')
const Order = require('../models/Order')
const Payment = require('../models/Payment')
const sendNotification = require('../utils/notifications')

const transferMethods = ['bankTransfer', 'easypaisa', 'jazzcash']
const paymentStatuses = ['pending', 'verified', 'rejected', 'collected']

function createError(message, statusCode) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

function canViewOrder(user, order) {
  if (user.role === 'manager') return true
  if (user.role === 'customer') return order.customer.toString() === user.id
  return order.assignedSupplier?.toString() === user.id
}

function updatePaymentStatus(order) {
  if (order.paidAmountPaisa >= order.totalAmountPaisa) {
    order.paymentStatus = 'paid'
  } else if (order.paidAmountPaisa > 0) {
    order.paymentStatus = 'partial'
  } else {
    order.paymentStatus = 'unpaid'
  }
}

async function getPayments(req, res) {
  const filter = {}
  if (req.user.role === 'customer') filter.customer = req.user.id
  if (req.user.role === 'deliveryBoy') filter.collectedBy = req.user.id
  if (req.query.status) {
    if (req.user.role !== 'manager' || !paymentStatuses.includes(req.query.status)) {
      return res.status(400).json({ message: 'Invalid payment status filter.' })
    }
    filter.status = req.query.status
  }

  const payments = await Payment.find(filter)
    .populate('order', 'customerName deliveryDate status')
    .populate('customer', 'name')
    .populate('collectedBy', 'name')
    .sort({ createdAt: -1 })
    .limit(500)
    .lean()

  return res.json(payments)
}

async function getOrderPayments(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid order ID.' })
  }

  const order = await Order.findById(req.params.id).select('customer assignedSupplier').lean()
  if (!order) return res.status(404).json({ message: 'Order not found.' })
  if (!canViewOrder(req.user, order)) {
    return res.status(403).json({ message: 'You cannot view payments for this order.' })
  }

  const payments = await Payment.find({ order: order._id })
    .populate('reviewedBy', 'name')
    .sort({ createdAt: -1 })
    .lean()
  return res.json(payments)
}

async function recordCashPayment(req, res) {
  const { amountPaisa, requestId } = req.body
  if (!Number.isSafeInteger(amountPaisa) || amountPaisa <= 0) {
    return res.status(400).json({ message: 'Enter a positive payment amount in paisa.' })
  }
  if (typeof requestId !== 'string' || requestId.length < 8 || requestId.length > 100) {
    return res.status(400).json({ message: 'A valid payment request ID is required.' })
  }

  const session = await mongoose.startSession()
  let payment
  let isReplay = false

  try {
    await session.withTransaction(async () => {
      const order = await Order.findById(req.params.id).session(session)
      if (!order) throw createError('Order not found.', 404)
      if (order.assignedSupplier?.toString() !== req.user.id) {
        throw createError('Only the delivery worker assigned to this order can collect its payment.', 403)
      }
      if (order.status !== 'delivered') {
        throw createError('Record cash after the order is delivered.', 409)
      }
      if (order.paymentMethod !== 'cashOnDelivery') {
        throw createError('This order is not configured for cash on delivery.', 409)
      }
      if (!Number.isSafeInteger(order.totalAmountPaisa) || order.totalAmountPaisa <= 0) {
        throw createError('The manager must set the order total before payment can be collected.', 409)
      }

      const existing = await Payment.findOne({ requestId }).session(session)
      if (existing) {
        if (existing.order.toString() !== order._id.toString()
          || existing.collectedBy?.toString() !== req.user.id
          || existing.amountPaisa !== amountPaisa
          || existing.method !== 'cash') {
          throw createError('This payment request ID has already been used for another payment.', 409)
        }
        payment = existing
        isReplay = true
        return
      }

      const outstanding = order.totalAmountPaisa
        - order.paidAmountPaisa
        - (order.pendingAmountPaisa || 0)
      if (outstanding <= 0) throw createError('This order has no outstanding balance.', 409)
      if (amountPaisa > outstanding) {
        throw createError('Payment cannot exceed the remaining order balance.', 400)
      }

      const [createdPayment] = await Payment.create([{
        requestId,
        order: order._id,
        customer: order.customer,
        collectedBy: req.user.id,
        amountPaisa,
        method: 'cash',
        status: 'collected',
      }], { session })

      order.paidAmountPaisa += amountPaisa
      updatePaymentStatus(order)
      await order.save({ session })
      payment = createdPayment
      await sendNotification({
        recipient: order.customer,
        title: 'Cash payment recorded',
        message: `A cash payment of PKR ${(amountPaisa / 100).toFixed(2)} was recorded for your order.`,
        type: 'payment',
        link: '/customer',
        eventKey: `payment:${createdPayment._id}:collected:customer`,
        session,
      })
      await sendNotification({
        role: 'manager',
        title: 'Cash payment collected',
        message: `PKR ${(amountPaisa / 100).toFixed(2)} collected for order ${order._id.toString().slice(-8).toUpperCase()}.`,
        type: 'payment',
        link: '/manager/orders',
        eventKey: `payment:${createdPayment._id}:collected:manager`,
        session,
      })
    })
  } finally {
    await session.endSession()
  }

  return res.status(isReplay ? 200 : 201).json(payment)
}

async function recordTransferPayment(req, res) {
  const { amountPaisa, method, reference, requestId } = req.body
  if (!Number.isSafeInteger(amountPaisa) || amountPaisa <= 0) {
    return res.status(400).json({ message: 'Enter a positive payment amount in paisa.' })
  }
  if (!transferMethods.includes(method)) {
    return res.status(400).json({ message: 'Choose bank transfer, Easypaisa, or JazzCash.' })
  }
  if (typeof reference !== 'string' || reference.trim().length < 3 || reference.trim().length > 100) {
    return res.status(400).json({ message: 'Enter a payment reference between 3 and 100 characters.' })
  }
  if (typeof requestId !== 'string' || requestId.length < 8 || requestId.length > 100) {
    return res.status(400).json({ message: 'A valid payment request ID is required.' })
  }

  const session = await mongoose.startSession()
  let payment
  let isReplay = false

  try {
    await session.withTransaction(async () => {
      const order = await Order.findById(req.params.id).session(session)
      if (!order) throw createError('Order not found.', 404)
      if (order.customer.toString() !== req.user.id) {
        throw createError('You can only submit payment for your own order.', 403)
      }
      if (order.paymentMethod !== method) {
        throw createError('Payment method must match the method selected for this order.', 409)
      }
      if (!['confirmed', 'assigned', 'outForDelivery', 'delivered'].includes(order.status)) {
        throw createError('Payment can be submitted after the manager confirms the order.', 409)
      }
      if (!Number.isSafeInteger(order.totalAmountPaisa) || order.totalAmountPaisa <= 0) {
        throw createError('The manager must set the order total before payment can be submitted.', 409)
      }

      const cleanReference = reference.trim()
      const existing = await Payment.findOne({ requestId }).session(session)
      if (existing) {
        if (existing.order.toString() !== order._id.toString()
          || existing.customer.toString() !== req.user.id
          || existing.amountPaisa !== amountPaisa
          || existing.method !== method
          || existing.reference !== cleanReference) {
          throw createError('This payment request ID has already been used for another payment.', 409)
        }
        payment = existing
        isReplay = true
        return
      }

      const pendingAmountPaisa = order.pendingAmountPaisa || 0
      const outstanding = order.totalAmountPaisa - order.paidAmountPaisa - pendingAmountPaisa
      if (outstanding <= 0) throw createError('This order has no outstanding balance to submit.', 409)
      if (amountPaisa > outstanding) {
        throw createError('Payment cannot exceed the remaining order balance.', 400)
      }

      const [createdPayment] = await Payment.create([{
        requestId,
        order: order._id,
        customer: order.customer,
        amountPaisa,
        method,
        reference: cleanReference,
        status: 'pending',
      }], { session })

      order.pendingAmountPaisa = pendingAmountPaisa + amountPaisa
      await order.save({ session })
      payment = createdPayment
      await sendNotification({
        role: 'manager',
        title: 'Payment awaiting verification',
        message: `A ${method} payment reference was submitted for order ${order._id.toString().slice(-8).toUpperCase()}.`,
        type: 'payment',
        link: '/manager/orders',
        eventKey: `payment:${createdPayment._id}:pending`,
        session,
      })
    })
  } finally {
    await session.endSession()
  }

  return res.status(isReplay ? 200 : 201).json(payment)
}

async function recordOrderPayment(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid order ID.' })
  }
  if (req.user.role === 'customer') return recordTransferPayment(req, res)
  return recordCashPayment(req, res)
}

async function reviewPayment(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid payment ID.' })
  }
  const { decision, note = '' } = req.body
  if (!['verified', 'rejected'].includes(decision)) {
    return res.status(400).json({ message: 'Choose verified or rejected for the payment decision.' })
  }
  if (typeof note !== 'string' || note.length > 300) {
    return res.status(400).json({ message: 'Review note must be 300 characters or fewer.' })
  }

  const session = await mongoose.startSession()
  let reviewedPayment
  try {
    await session.withTransaction(async () => {
      const payment = await Payment.findById(req.params.id).session(session)
      if (!payment) throw createError('Payment record not found.', 404)
      if (payment.status !== 'pending' || !transferMethods.includes(payment.method)) {
        throw createError('Only pending bank or wallet payments can be reviewed.', 409)
      }

      const order = await Order.findById(payment.order).session(session)
      if (!order) throw createError('Payment order not found.', 404)
      if ((order.pendingAmountPaisa || 0) < payment.amountPaisa) {
        throw createError('Order pending-payment total is inconsistent; review was not applied.', 409)
      }

      order.pendingAmountPaisa -= payment.amountPaisa
      if (decision === 'verified') {
        const outstanding = order.totalAmountPaisa - order.paidAmountPaisa
        if (payment.amountPaisa > outstanding) {
          throw createError('The verified amount would exceed the remaining order balance.', 409)
        }
        order.paidAmountPaisa += payment.amountPaisa
        updatePaymentStatus(order)
      }
      await order.save({ session })

      payment.status = decision
      payment.reviewNote = note.trim()
      payment.reviewedBy = req.user.id
      payment.reviewedAt = new Date()
      reviewedPayment = await payment.save({ session })
      await sendNotification({
        recipient: payment.customer,
        title: decision === 'verified' ? 'Payment verified' : 'Payment rejected',
        message: decision === 'verified'
          ? `Your ${payment.method} payment of PKR ${(payment.amountPaisa / 100).toFixed(2)} was verified.`
          : `Your ${payment.method} payment was rejected${note.trim() ? `: ${note.trim()}` : '.'}`,
        type: 'payment',
        link: '/customer',
        eventKey: `payment:${payment._id}:${decision}`,
        session,
      })
    })
  } finally {
    await session.endSession()
  }

  return res.json(reviewedPayment)
}

module.exports = {
  getOrderPayments,
  getPayments,
  recordOrderPayment,
  reviewPayment,
}
