const assert = require('node:assert/strict')
const { test } = require('node:test')
const {
  createComplaint,
  createExpense,
  createSchedule,
} = require('../controllers/businessController')
const { connectTestDatabase } = require('./testDatabase')

function assertBadRequest(promise) {
  return assert.rejects(promise, (error) => error.statusCode === 400)
}

test('complaint input rejects non-string descriptions as a client validation error', async () => {
  await assertBadRequest(createComplaint({
    body: { category: 'Delivery', description: { $ne: '' } },
  }, {}))
})

test('schedule input rejects non-string addresses before database access', async () => {
  await assertBadRequest(createSchedule({
    user: { id: 'unused' },
    body: {
      quantity: 1,
      deliveryAddress: { $ne: '' },
      timeSlot: 'morning',
      weekdays: [1],
      nextRunDate: '2030-01-01',
      paymentMethod: 'cashOnDelivery',
    },
  }, {}))
})

test('expense input rejects non-string categories and unsafe paisa amounts', async () => {
  await assertBadRequest(createExpense({
    user: { id: 'unused' },
    body: { category: { $ne: '' }, amountPaisa: 100, expenseDate: '2030-01-01' },
  }, {}))
  await assertBadRequest(createExpense({
    user: { id: 'unused' },
    body: { category: 'Supplies', amountPaisa: Number.MAX_SAFE_INTEGER + 1, expenseDate: '2030-01-01' },
  }, {}))
})

test('integration database guard refuses to fall back to the application database', async () => {
  const previousTestUri = process.env.MONGO_TEST_URI
  const previousApplicationUri = process.env.MONGO_URI
  process.env.MONGO_URI = 'mongodb://example.invalid/cyclone_audit_test'
  process.env.MONGO_TEST_URI = 'mongodb://example.invalid/cyclone_audit_test'
  try {
    await assert.rejects(connectTestDatabase(), /different database from MONGO_URI/)
  } finally {
    if (previousTestUri === undefined) delete process.env.MONGO_TEST_URI
    else process.env.MONGO_TEST_URI = previousTestUri
    if (previousApplicationUri === undefined) delete process.env.MONGO_URI
    else process.env.MONGO_URI = previousApplicationUri
  }
})

test('integration database guard requires an explicit test URI', async () => {
  const previousTestUri = process.env.MONGO_TEST_URI
  delete process.env.MONGO_TEST_URI
  try {
    await assert.rejects(connectTestDatabase(), /dedicated test database/)
  } finally {
    if (previousTestUri !== undefined) process.env.MONGO_TEST_URI = previousTestUri
  }
})
