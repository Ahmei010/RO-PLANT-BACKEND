require('dotenv').config()

const assert = require('node:assert/strict')
const { after, before, test } = require('node:test')
const jwt = require('jsonwebtoken')
const mongoose = require('mongoose')
const app = require('../server')
const Bottle = require('../models/Bottle')
const BottleTransaction = require('../models/BottleTransaction')
const CnicDocument = require('../models/CnicDocument')
const Complaint = require('../models/Complaint')
const Customer = require('../models/Customer')
const Expense = require('../models/Expense')
const Notification = require('../models/Notification')
const Order = require('../models/Order')
const Payment = require('../models/Payment')
const Purchase = require('../models/Purchase')
const Schedule = require('../models/Schedule')
const SupplierPayment = require('../models/SupplierPayment')
const User = require('../models/User')
const Vendor = require('../models/Vendor')
const { generateScheduledOrders } = require('../controllers/businessController')
const { connectTestDatabase } = require('./testDatabase')

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const testData = {
  emails: [],
  users: [],
  orders: [],
  bottles: [],
  payments: [],
  vendors: [],
  purchases: [],
  expenses: [],
  complaints: [],
  schedules: [],
  server: null,
  baseUrl: '',
  managerToken: '',
  lowStockWarningWasAbsent: null,
}

async function request(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${testData.baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  return { status: response.status, body: await response.json().catch(() => null) }
}

async function registerCustomer(suffix, role = 'customer') {
  const email = `cw-module-test-${stamp}-${suffix}@example.invalid`
  const phone = `+1${`${stamp.replace(/\D/g, '')}${suffix.charCodeAt(0)}`.slice(-10)}`
  const result = await request('/auth/register', {
    method: 'POST',
    body: {
      name: 'Isolated Cyclone test customer',
      email,
      password: `Temp-${stamp}-Aa9!`,
      phone,
      address: 'Isolated automated test address',
      role,
    },
  })
  assert.equal(result.status, 201, result.body?.message)
  testData.emails.push(email)
  testData.users.push(result.body.user.id.toString())
  return { id: result.body.user.id.toString(), token: result.body.token, user: result.body.user, email }
}

async function registerOldestTestBottle() {
  const result = await request('/bottles', {
    method: 'POST',
    token: testData.managerToken,
    body: { count: 1 },
  })
  assert.equal(result.status, 201, result.body?.message)
  const bottle = result.body.bottles[0]
  testData.bottles.push(bottle._id)
  await Bottle.collection.updateOne(
    { _id: new mongoose.Types.ObjectId(bottle._id) },
    { $set: { createdAt: new Date('1970-01-01T00:00:00.000Z') } },
  )
  return bottle
}

async function createOrder(customerToken, overrides = {}) {
  const deliveryDate = new Date(Date.now() + 86400000).toISOString().slice(0, 10)
  const result = await request('/orders', {
    method: 'POST',
    token: customerToken,
    body: {
      quantity: 1,
      deliveryAddress: 'Isolated automated test address',
      deliveryDate,
      timeSlot: 'morning',
      paymentMethod: 'cashOnDelivery',
      ...overrides,
    },
  })
  assert.equal(result.status, 201, result.body?.message)
  testData.orders.push(result.body._id)
  return result.body
}

before(async () => {
  await connectTestDatabase()
  testData.lowStockWarningWasAbsent = !(await Notification.exists({ dedupeKey: 'inventory-low-stock' }))
  assert.ok(testData.lowStockWarningWasAbsent, 'The isolated test database must not contain pre-existing low-stock warning state.')
  const manager = await User.findOne({ role: 'manager', status: 'active' }).select('_id')
  assert.ok(manager, 'An active Manager account is required for integration tests.')
  testData.managerToken = jwt.sign(
    { role: 'manager' },
    process.env.JWT_SECRET,
    { subject: manager._id.toString(), expiresIn: '20m' },
  )
  testData.server = app.listen(0)
  await new Promise((resolve) => testData.server.once('listening', resolve))
  testData.baseUrl = `http://127.0.0.1:${testData.server.address().port}/api`
})

after(async () => {
  const scheduledOrders = testData.schedules.length
    ? await Order.find({ schedule: { $in: testData.schedules } }).select('_id').lean()
    : []
  const orderIds = [...new Set([
    ...testData.orders,
    ...scheduledOrders.map((order) => order._id.toString()),
  ])]
  const eventStarts = [
    ...testData.users.map((id) => `customer:${id}:registered`),
    ...testData.users.map((id) => `delivery-worker:${id}:status:`),
    ...orderIds.map((id) => `order:${id}:`),
    ...testData.payments.map((id) => `payment:${id}:`),
    ...testData.purchases.map((id) => `purchase:${id}:`),
    ...testData.expenses.map((id) => `expense:${id}:`),
    ...testData.complaints.map((id) => `complaint:${id}:`),
  ]
  const eventFilters = eventStarts.map((start) => ({
    eventKey: { $regex: `^${start.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}` },
  }))
  if (testData.users.length || eventFilters.length) {
    await Notification.deleteMany({
      $or: [
        ...(testData.users.length ? [{ recipient: { $in: testData.users } }] : []),
        ...eventFilters,
      ],
    })
  }
  const testCustomers = testData.emails.length
    ? await Customer.find({ email: { $in: testData.emails } }).select('_id').lean()
    : []
  if (testCustomers.length) {
    const customerIds = testCustomers.map((customer) => customer._id)
    const documents = await CnicDocument.find({ customer: { $in: customerIds } }).select('fileId').lean()
    const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'privateCnicDocuments' })
    for (const document of documents) await bucket.delete(document.fileId)
    await CnicDocument.deleteMany({ customer: { $in: customerIds } })
  }
  if (orderIds.length) {
    const orders = orderIds.map((id) => new mongoose.Types.ObjectId(id))
    await Bottle.updateMany({ reservedOrder: { $in: orders } }, { $set: { reservedOrder: null } })
    await Payment.deleteMany({ order: { $in: orders } })
    await BottleTransaction.deleteMany({ order: { $in: orders } })
    await Order.deleteMany({ _id: { $in: orders } })
  }
  if (testData.bottles.length) {
    const bottles = testData.bottles.map((id) => new mongoose.Types.ObjectId(id))
    await BottleTransaction.deleteMany({ bottle: { $in: bottles } })
    await Bottle.deleteMany({ _id: { $in: bottles } })
  }
  if (testData.vendors.length) {
    const vendors = testData.vendors.map((id) => new mongoose.Types.ObjectId(id))
    await SupplierPayment.deleteMany({ vendor: { $in: vendors } })
    await Purchase.deleteMany({ vendor: { $in: vendors } })
    await Vendor.deleteMany({ _id: { $in: vendors } })
  }
  if (testData.expenses.length) await Expense.deleteMany({ _id: { $in: testData.expenses } })
  if (testData.complaints.length) await Complaint.deleteMany({ _id: { $in: testData.complaints } })
  if (testData.schedules.length) await Schedule.deleteMany({ _id: { $in: testData.schedules } })
  if (testData.lowStockWarningWasAbsent) {
    await Notification.deleteMany({ dedupeKey: 'inventory-low-stock' })
  }
  if (testData.users.length) {
    await Customer.deleteMany({ email: { $in: testData.emails } })
    await User.deleteMany({ _id: { $in: testData.users } })
  }
  if (testData.server) await new Promise((resolve) => testData.server.close(resolve))
  await mongoose.disconnect()
})

test('Manager, order, inventory, business, and notification workflows use isolated Atlas records', { timeout: 120000 }, async () => {
  const managerWorkers = await request('/users/delivery-workers', { token: testData.managerToken })
  assert.equal(managerWorkers.status, 200)
  assert.ok(Array.isArray(managerWorkers.body))
  assert.equal((await request('/users/delivery-workers')).status, 401)

  const password = `Temp-${stamp}-Aa9!`
  const driverResponse = await request('/users/delivery-workers', {
    method: 'POST',
    token: testData.managerToken,
    body: {
      name: 'Isolated test Delivery Boy',
      email: `cw-module-driver-${stamp}@example.invalid`,
      phone: '+19995550123',
      address: 'Isolated test address',
      password,
      status: 'active',
      role: 'manager',
    },
  })
  assert.equal(driverResponse.status, 201, driverResponse.body?.message)
  const driver = driverResponse.body
  testData.users.push(driver.id.toString())
  assert.equal(driver.role, 'deliveryBoy')
  assert.equal(Object.hasOwn(driver, 'password'), false)

  const customer = await registerCustomer('one', 'deliveryBoy')
  const otherCustomer = await registerCustomer('two')
  assert.equal(customer.user.role, 'customer')
  const customerDirectory = await request('/customers', { token: testData.managerToken })
  assert.equal(customerDirectory.status, 200)
  const linkedProfile = customerDirectory.body.find((profile) => profile.email === customer.email)
  assert.equal(linkedProfile.userId, customer.id)
  assert.equal(linkedProfile.hasLoginAccount, true)
  assert.equal((await request('/customers')).status, 401)

  const customerProfile = await Customer.findOne({ email: customer.email }).select('_id').lean()
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=', 'base64')
  const cnicForm = new FormData()
  cnicForm.append('document', new Blob([pngBytes], { type: 'image/png' }), 'isolated-test.png')
  const uploadResponse = await fetch(`${testData.baseUrl}/customers/me/cnic/front`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${customer.token}` },
    body: cnicForm,
  })
  assert.equal(uploadResponse.status, 201)
  const uploadedDocument = await CnicDocument.findOne({ customer: customerProfile._id, side: 'front' }).lean()
  assert.ok(uploadedDocument)
  const customerCnicAttempt = await request(`/customers/${customerProfile._id}/cnic/front`, { token: customer.token })
  assert.equal(customerCnicAttempt.status, 403)
  const managerCnicList = await request(`/customers/${customerProfile._id}/cnic`, { token: testData.managerToken })
  assert.equal(managerCnicList.status, 200)
  assert.ok(managerCnicList.body.front)
  assert.equal(managerCnicList.body.back, null)
  assert.equal(Object.hasOwn(managerCnicList.body, 'fileId'), false)
  const privateImageResponse = await fetch(`${testData.baseUrl}/customers/${customerProfile._id}/cnic/front`, {
    headers: { Authorization: `Bearer ${testData.managerToken}` },
  })
  assert.equal(privateImageResponse.status, 200)
  assert.equal(privateImageResponse.headers.get('content-type'), 'image/png')
  assert.match(privateImageResponse.headers.get('cache-control') || '', /no-store/)
  assert.ok((await privateImageResponse.arrayBuffer()).byteLength > 8)

  const driverLogin = await request('/auth/login', { method: 'POST', body: { email: driver.email, password } })
  assert.equal(driverLogin.status, 200)

  const deliveryBottle = await registerOldestTestBottle()
  const deliveryOrder = await createOrder(customer.token)
  const confirmed = await request(`/orders/${deliveryOrder._id}/status`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { status: 'confirmed', totalAmountPaisa: 50000 },
  })
  assert.equal(confirmed.status, 200, confirmed.body?.message)
  assert.equal((await Bottle.findById(deliveryBottle._id)).reservedOrder.toString(), deliveryOrder._id)

  const assigned = await request(`/orders/${deliveryOrder._id}/assign`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { supplierId: driver.id },
  })
  assert.equal(assigned.status, 200, assigned.body?.message)
  const repeatedAssignment = await request(`/orders/${deliveryOrder._id}/assign`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { supplierId: driver.id },
  })
  assert.equal(repeatedAssignment.status, 200)
  assert.equal((await Order.findById(deliveryOrder._id)).assignmentHistory.length, 1)

  const blocked = await request(`/users/delivery-workers/${driver.id}`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { status: 'blocked' },
  })
  assert.equal(blocked.status, 200)
  assert.equal((await request('/orders', { token: driverLogin.body.token })).status, 401)
  const rejectedAssignment = await request(`/orders/${deliveryOrder._id}/assign`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { supplierId: driver.id },
  })
  assert.equal(rejectedAssignment.status, 400)
  const unblocked = await request(`/users/delivery-workers/${driver.id}`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { status: 'active' },
  })
  assert.equal(unblocked.status, 200)

  const started = await request(`/orders/${deliveryOrder._id}/status`, {
    method: 'PATCH',
    token: driverLogin.body.token,
    body: { status: 'outForDelivery' },
  })
  assert.equal(started.status, 200)
  const noFailureReason = await request(`/orders/${deliveryOrder._id}/status`, {
    method: 'PATCH',
    token: driverLogin.body.token,
    body: { status: 'failedDelivery' },
  })
  assert.equal(noFailureReason.status, 400)
  const delivered = await request(`/orders/${deliveryOrder._id}/delivery`, {
    method: 'POST',
    token: driverLogin.body.token,
    body: { filledQrTokens: [deliveryBottle.qrToken], emptyQrTokens: [] },
  })
  assert.equal(delivered.status, 200, delivered.body?.message)
  assert.equal(delivered.body.status, 'delivered')
  assert.equal((await request(`/orders/${deliveryOrder._id}/status`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { status: 'cancelled', reason: 'Must not cancel completed test order' },
  })).status, 409)

  const cash = await request(`/orders/${deliveryOrder._id}/payments`, {
    method: 'POST',
    token: driverLogin.body.token,
    body: { amountPaisa: 50000, requestId: `cash-${stamp}` },
  })
  assert.equal(cash.status, 201, cash.body?.message)
  testData.payments.push(cash.body._id)
  const driverDetails = await request(`/users/delivery-workers/${driver.id}`, { token: testData.managerToken })
  assert.equal(driverDetails.status, 200)
  assert.equal(driverDetails.body.performance.completed, 1)
  assert.equal(driverDetails.body.performance.monthlyCashPaisa, 50000)
  assert.equal(driverDetails.body.performance.active, 0)
  assert.equal(driverDetails.body.performance.amountPaisa, 50000)
  assert.equal(driverDetails.body.payments.length, 1)

  const returnBottle = await registerOldestTestBottle()
  const returnOrder = await createOrder(customer.token)
  const returnConfirmed = await request(`/orders/${returnOrder._id}/status`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { status: 'confirmed', totalAmountPaisa: 25000 },
  })
  assert.equal(returnConfirmed.status, 200)
  assert.equal((await request(`/orders/${returnOrder._id}/assign`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { supplierId: driver.id },
  })).status, 200)
  assert.equal((await request(`/orders/${returnOrder._id}/status`, {
    method: 'PATCH',
    token: driverLogin.body.token,
    body: { status: 'outForDelivery' },
  })).status, 200)
  const returnDelivered = await request(`/orders/${returnOrder._id}/delivery`, {
    method: 'POST',
    token: driverLogin.body.token,
    body: {
      filledQrTokens: [returnBottle.qrToken],
      emptyQrTokens: [deliveryBottle.qrToken],
    },
  })
  assert.equal(returnDelivered.status, 200)
  assert.equal((await Bottle.findById(deliveryBottle._id)).status, 'emptyAtPlant')
  assert.equal((await Bottle.findById(deliveryBottle._id)).inspectionStatus, 'pending')
  assert.equal((await Bottle.findById(returnBottle._id)).currentCustomer.toString(), customer.id)
  const inspectedBottle = await request(`/bottles/${deliveryBottle._id}/inspection`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { outcome: 'approved', note: 'Isolated audit inspection' },
  })
  assert.equal(inspectedBottle.status, 200)
  const refilledBottle = await request(`/bottles/${deliveryBottle._id}/refill`, {
    method: 'POST',
    token: testData.managerToken,
    body: {},
  })
  assert.equal(refilledBottle.status, 200)
  assert.equal((await Bottle.findById(deliveryBottle._id)).status, 'filledAtPlant')
  const bottleHistory = await request(`/bottles/${deliveryBottle._id}/history`, { token: testData.managerToken })
  assert.equal(bottleHistory.status, 200)
  assert.ok(bottleHistory.body.history.some((entry) => entry.type === 'returned'))
  assert.ok(bottleHistory.body.history.some((entry) => entry.type === 'inspected'))
  assert.ok(bottleHistory.body.history.some((entry) => entry.type === 'refilled'))

  const pendingOrder = await createOrder(customer.token)
  const reservedBeforeCancel = await Bottle.countDocuments({ status: 'filledAtPlant', reservedOrder: { $ne: null } })
  const cancelled = await request(`/orders/${pendingOrder._id}/status`, {
    method: 'PATCH',
    token: customer.token,
    body: { status: 'cancelled', reason: 'Customer cancelled before confirmation' },
  })
  const duplicateCancel = await request(`/orders/${pendingOrder._id}/status`, {
    method: 'PATCH',
    token: customer.token,
    body: { status: 'cancelled', reason: 'Repeat cancellation attempt' },
  })
  const reservedAfterCancel = await Bottle.countDocuments({ status: 'filledAtPlant', reservedOrder: { $ne: null } })
  assert.equal(cancelled.status, 200)
  assert.equal(duplicateCancel.status, 409)
  assert.equal(reservedAfterCancel, reservedBeforeCancel)

  const inventory = await request('/bottles', { token: testData.managerToken })
  assert.equal(inventory.status, 200)
  assert.ok(Number.isInteger(inventory.body.stock.filledAtPlant))
  assert.ok(Number.isInteger(inventory.body.stock.reserved))
  assert.ok(Number.isInteger(inventory.body.lowStock.minimumFilledStock))
  assert.equal(inventory.body.lowStock.warning, inventory.body.stock.filledAtPlant < inventory.body.lowStock.minimumFilledStock)

  const digitalOrder = await createOrder(customer.token, { paymentMethod: 'bankTransfer' })
  const digitalConfirm = await request(`/orders/${digitalOrder._id}/status`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { status: 'confirmed', totalAmountPaisa: 30000 },
  })
  assert.equal(digitalConfirm.status, 200)
  const submitted = await request(`/orders/${digitalOrder._id}/payments`, {
    method: 'POST',
    token: customer.token,
    body: { amountPaisa: 30000, method: 'bankTransfer', reference: `audit-${stamp}`, requestId: `digital-${stamp}` },
  })
  assert.equal(submitted.status, 201)
  testData.payments.push(submitted.body._id)
  assert.equal(submitted.body.status, 'pending')
  const verified = await request(`/payments/${submitted.body._id}/review`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { decision: 'verified' },
  })
  assert.equal(verified.status, 200)
  assert.equal(verified.body.status, 'verified')
  const cancelPaid = await request(`/orders/${digitalOrder._id}/status`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { status: 'cancelled', reason: 'Must not lose verified payment' },
  })
  assert.equal(cancelPaid.status, 409)
  assert.equal(await Bottle.countDocuments({
    reservedOrder: digitalOrder._id,
    status: 'filledAtPlant',
  }), 1)

  for (const method of ['easypaisa', 'jazzcash']) {
    await registerOldestTestBottle()
    const walletOrder = await createOrder(customer.token, { paymentMethod: method })
    const walletConfirm = await request(`/orders/${walletOrder._id}/status`, {
      method: 'PATCH',
      token: testData.managerToken,
      body: { status: 'confirmed', totalAmountPaisa: 10000 },
    })
    assert.equal(walletConfirm.status, 200)
    const walletPayment = await request(`/orders/${walletOrder._id}/payments`, {
      method: 'POST',
      token: customer.token,
      body: {
        amountPaisa: 10000,
        method,
        reference: `audit-${method}-${stamp}`,
        requestId: `${method}-${stamp}`,
      },
    })
    assert.equal(walletPayment.status, 201, walletPayment.body?.message)
    testData.payments.push(walletPayment.body._id)
    const walletVerification = await request(`/payments/${walletPayment.body._id}/review`, {
      method: 'PATCH',
      token: testData.managerToken,
      body: { decision: 'verified' },
    })
    assert.equal(walletVerification.status, 200)
    assert.equal(walletVerification.body.status, 'verified')
  }

  const customerNotices = await request('/business/notifications', { token: customer.token })
  assert.equal(customerNotices.status, 200)
  const orderNotice = customerNotices.body.notifications.find((item) => item.title === 'Order confirmed')
  assert.ok(orderNotice)
  const otherNotices = await request('/business/notifications', { token: otherCustomer.token })
  assert.equal(otherNotices.status, 200)
  assert.equal(otherNotices.body.notifications.some((item) => item._id === orderNotice._id), false)
  assert.equal((await request(`/business/notifications/${orderNotice._id}/read`, {
    method: 'PATCH',
    token: otherCustomer.token,
    body: {},
  })).status, 404)
  assert.equal((await request(`/business/notifications/${orderNotice._id}/read`, {
    method: 'PATCH',
    token: customer.token,
    body: {},
  })).status, 200)
  const refreshedNotices = await request('/business/notifications', { token: customer.token })
  assert.equal(refreshedNotices.body.notifications.find((item) => item._id === orderNotice._id).isRead, true)
  const driverNotices = await request('/business/notifications', { token: driverLogin.body.token })
  assert.ok(driverNotices.body.notifications.some((item) => item.title === 'New assigned order'))
  const managerNotices = await request('/business/notifications', { token: testData.managerToken })
  assert.ok(managerNotices.body.notifications.some((item) => item.title === 'New customer order'))
  assert.equal((await request('/business/vendors', { token: customer.token })).status, 403)

  const complaint = await request('/business/complaints', {
    method: 'POST',
    token: customer.token,
    body: { category: 'Delivery', description: `Isolated complaint ${stamp}` },
  })
  assert.equal(complaint.status, 201)
  testData.complaints.push(complaint.body._id)
  assert.equal((await request(`/business/complaints/${complaint.body._id}`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { status: 'Resolved', response: 'Test resolution' },
  })).status, 200)
  assert.equal((await request(`/business/complaints/${complaint.body._id}`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { status: 'Resolved', response: 'Repeated resolution' },
  })).status, 409)

  const vendor = await request('/business/vendors', {
    method: 'POST',
    token: testData.managerToken,
    body: { name: `Isolated audit vendor ${stamp}`, supplyItem: 'Test supplies' },
  })
  assert.equal(vendor.status, 201)
  testData.vendors.push(vendor.body._id)
  const purchase = await request('/business/purchases', {
    method: 'POST',
    token: testData.managerToken,
    body: {
      vendorId: vendor.body._id,
      item: 'Isolated test supplies',
      quantity: 2,
      unitCostPaisa: 1200,
      purchaseDate: new Date().toISOString(),
      invoiceReference: `AUDIT-${stamp}`,
    },
  })
  assert.equal(purchase.status, 201)
  testData.purchases.push(purchase.body._id)
  const vendorPayment = await request('/business/supplier-payments', {
    method: 'POST',
    token: testData.managerToken,
    body: {
      vendorId: vendor.body._id,
      purchaseId: purchase.body._id,
      amountPaisa: 600,
      method: 'bankTransfer',
      reference: `RECEIPT-${stamp}`,
      paidAt: new Date().toISOString(),
    },
  })
  assert.equal(vendorPayment.status, 201)
  const supplierPaymentHistory = await request(`/business/supplier-payments?vendorId=${vendor.body._id}`, {
    token: testData.managerToken,
  })
  assert.equal(supplierPaymentHistory.status, 200)
  assert.ok(supplierPaymentHistory.body.some((item) => item._id === vendorPayment.body._id))
  const vendorList = await request('/business/vendors', { token: testData.managerToken })
  assert.equal(vendorList.body.find((item) => item._id === vendor.body._id).payablePaisa, 1800)

  const expense = await request('/business/expenses', {
    method: 'POST',
    token: testData.managerToken,
    body: { category: 'Audit temporary', amountPaisa: 700, expenseDate: new Date().toISOString(), description: stamp },
  })
  assert.equal(expense.status, 201)
  testData.expenses.push(expense.body._id)
  const edited = await request(`/business/expenses/${expense.body._id}`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { category: 'Audit temporary edited', amountPaisa: 900, expenseDate: new Date().toISOString(), description: stamp, reason: 'Audited test edit' },
  })
  assert.equal(edited.status, 200)
  const reversed = await request(`/business/expenses/${expense.body._id}/reverse`, {
    method: 'POST',
    token: testData.managerToken,
    body: { reason: 'Audited test reversal' },
  })
  assert.equal(reversed.status, 200)
  assert.equal(reversed.body.history.length, 2)

  const report = await request('/business/reports?period=month', { token: testData.managerToken })
  assert.equal(report.status, 200)
  for (const field of ['deliveredSalesPaisa', 'cashCollectedPaisa', 'verifiedDigitalPaisa', 'supplierPaymentsPaisa', 'vendorPayablePaisa', 'expensePaisa']) {
    assert.ok(Number.isSafeInteger(report.body[field]), `report field ${field} must be a whole paisa amount`)
  }
  assert.ok(report.body.cashCollectedPaisa >= 50000)
  assert.ok(report.body.verifiedDigitalPaisa >= 30000)

  const reportPeriods = ['day', 'week', 'month']
  const reportBaselines = new Map()
  for (const period of reportPeriods) {
    const result = await request(`/business/reports?period=${period}`, { token: testData.managerToken })
    assert.equal(result.status, 200)
    reportBaselines.set(period, result.body)
  }

  await registerOldestTestBottle()
  const paymentReportOrder = await createOrder(customer.token, { paymentMethod: 'bankTransfer' })
  const paymentReportConfirm = await request(`/orders/${paymentReportOrder._id}/status`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { status: 'confirmed', totalAmountPaisa: 5000 },
  })
  assert.equal(paymentReportConfirm.status, 200)
  const paymentReportSubmission = await request(`/orders/${paymentReportOrder._id}/payments`, {
    method: 'POST',
    token: customer.token,
    body: {
      amountPaisa: 5000,
      method: 'bankTransfer',
      reference: `audit-report-${stamp}`,
      requestId: `report-payment-${stamp}`,
    },
  })
  assert.equal(paymentReportSubmission.status, 201)
  testData.payments.push(paymentReportSubmission.body._id)
  const paymentReportVerification = await request(`/payments/${paymentReportSubmission.body._id}/review`, {
    method: 'PATCH',
    token: testData.managerToken,
    body: { decision: 'verified' },
  })
  assert.equal(paymentReportVerification.status, 200)
  await Payment.collection.updateOne(
    { _id: new mongoose.Types.ObjectId(paymentReportSubmission.body._id) },
    { $set: { createdAt: new Date('2000-01-01T00:00:00.000Z') } },
  )

  const deliveryDate = new Date()
  const oldOrder = await Order.create({
    customer: otherCustomer.id,
    customerName: otherCustomer.user.name,
    quantity: 1,
    deliveryAddress: 'Isolated report test address',
    deliveryDate,
    timeSlot: 'morning',
    paymentMethod: 'cashOnDelivery',
    totalAmountPaisa: 12347,
    status: 'delivered',
    statusHistory: [
      { status: 'pending', changedBy: otherCustomer.id, changedAt: new Date('2000-01-01T00:00:00.000Z') },
      { status: 'delivered', changedBy: driver.id, changedAt: deliveryDate },
    ],
  })
  testData.orders.push(oldOrder._id.toString())
  await Order.collection.updateOne(
    { _id: oldOrder._id },
    { $set: { createdAt: new Date('2000-01-01T00:00:00.000Z') } },
  )

  for (const period of reportPeriods) {
    const result = await request(`/business/reports?period=${period}`, { token: testData.managerToken })
    assert.equal(result.status, 200)
    assert.equal(
      result.body.deliveredSalesPaisa,
      reportBaselines.get(period).deliveredSalesPaisa + 12347,
      `${period} sales should be counted when delivery occurs within the period`,
    )
    assert.equal(
      result.body.deliveredOrders,
      reportBaselines.get(period).deliveredOrders + 1,
      `${period} delivery count should use the delivery timestamp`,
    )
    assert.equal(
      result.body.verifiedDigitalPaisa,
      reportBaselines.get(period).verifiedDigitalPaisa + 5000,
      `${period} digital receipts should use the Manager verification timestamp`,
    )
  }

  assert.equal((await request('/business/schedules', { token: testData.managerToken })).status, 403)
  const scheduleResponse = await request('/business/schedules', {
    method: 'POST',
    token: otherCustomer.token,
    body: {
      quantity: 1,
      deliveryAddress: 'Isolated schedule test address',
      timeSlot: 'morning',
      weekdays: [new Date().getDay()],
      nextRunDate: new Date(new Date().setHours(0, 0, 0, 0)).toISOString(),
      paymentMethod: 'cashOnDelivery',
    },
  })
  assert.equal(scheduleResponse.status, 201, scheduleResponse.body?.message)
  const schedule = scheduleResponse.body
  testData.schedules.push(schedule._id)
  const otherCustomerSchedule = await request('/business/schedules', { token: customer.token })
  assert.equal(otherCustomerSchedule.status, 200)
  assert.equal(otherCustomerSchedule.body.some((item) => item._id === schedule._id), false)
  assert.equal((await request(`/business/schedules/${schedule._id}`, {
    method: 'PATCH',
    token: customer.token,
    body: { status: 'paused' },
  })).status, 404)
  const pausedSchedule = await request(`/business/schedules/${schedule._id}`, {
    method: 'PATCH',
    token: otherCustomer.token,
    body: { status: 'paused' },
  })
  assert.equal(pausedSchedule.status, 200)
  assert.equal(pausedSchedule.body.status, 'paused')
  const resumedSchedule = await request(`/business/schedules/${schedule._id}`, {
    method: 'PATCH',
    token: otherCustomer.token,
    body: { status: 'active' },
  })
  assert.equal(resumedSchedule.status, 200)
  assert.equal(resumedSchedule.body.status, 'active')
  const generationResults = await Promise.all([
    generateScheduledOrders(schedule._id),
    generateScheduledOrders(schedule._id),
  ])
  const generatedOrders = await Order.find({ schedule: schedule._id }).select('_id').lean()
  assert.equal(generatedOrders.length, 1)
  assert.equal(generationResults.reduce((total, count) => total + count, 0), 1)
  testData.orders.push(generatedOrders[0]._id.toString())
})
