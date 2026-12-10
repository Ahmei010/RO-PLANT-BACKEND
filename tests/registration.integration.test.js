require('dotenv').config()

const assert = require('node:assert/strict')
const test = require('node:test')
const jwt = require('jsonwebtoken')
const mongoose = require('mongoose')
const app = require('../server')
const User = require('../models/User')
const Customer = require('../models/Customer')
const Notification = require('../models/Notification')
const { connectTestDatabase } = require('./testDatabase')

let apiBase

async function apiRequest(path, options = {}) {
  const response = await fetch(`${apiBase}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  })
  const payload = await response.json().catch(() => null)
  return { response, payload }
}

test('customer registration creates a linked profile visible to Manager', { timeout: 30000 }, async () => {
  await connectTestDatabase()
  const stamp = Date.now()
  const email = `cw-test-registration-${stamp}@test.invalid`
  const password = `Test-${stamp}-!Aa9`
  let userId = null
  let profileId = null
  let server

  try {
    server = app.listen(0)
    await new Promise((resolve, reject) => {
      server.once('listening', resolve)
      server.once('error', reject)
    })
    apiBase = `http://127.0.0.1:${server.address().port}/api`

    const manager = await User.findOne({ role: 'manager', status: 'active' })
    assert.ok(manager, 'An active Manager account is required')
    const managerToken = jwt.sign(
      { role: 'manager' },
      process.env.JWT_SECRET,
      { subject: manager._id.toString(), expiresIn: '15m' },
    )

    const registration = await apiRequest('/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: 'CW Registration Test',
        email,
        password,
        phone: `+92 300 ${String(stamp).slice(-7)}`,
        address: 'Temporary test address',
      }),
    })

    assert.equal(registration.response.status, 201, registration.payload?.message)
    assert.equal(registration.payload.user.role, 'customer')
    assert.equal('password' in registration.payload.user, false)

    const [user, profile] = await Promise.all([
      User.findOne({ email }).select('+password'),
      Customer.findOne({ email }),
    ])
    assert.ok(user)
    assert.ok(profile)
    userId = user._id
    profileId = profile._id
    assert.equal(profile.userId.toString(), user._id.toString())
    assert.equal(await user.comparePassword(password), true)
    assert.equal(await User.countDocuments({ email }), 1)
    assert.equal(await Customer.countDocuments({ email }), 1)

    const login = await apiRequest('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    })
    assert.equal(login.response.status, 200)

    const retry = await apiRequest('/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: 'CW Registration Retry',
        email,
        password,
        phone: `+92 300 ${String(stamp).slice(-7)}`,
        address: 'Retry address',
      }),
    })
    assert.equal(retry.response.status, 409)

    const directory = await apiRequest('/customers', {
      headers: { Authorization: `Bearer ${managerToken}` },
    })
    assert.equal(directory.response.status, 200)
    const listed = directory.payload.find((customer) => customer.email === email)
    assert.ok(listed)
    assert.equal(listed.accountStatus, 'active')
    assert.equal(listed.hasLoginAccount, true)
    assert.equal(JSON.stringify(listed).includes('password'), false)

    const denied = await apiRequest('/customers', {
      headers: { Authorization: `Bearer ${registration.payload.token}` },
    })
    assert.equal(denied.response.status, 403)
  } finally {
    const [testUser, testProfile] = await Promise.all([
      User.findOne({ email }).select('_id').lean(),
      Customer.findOne({ email }).select('_id').lean(),
    ])
    const cleanupUserId = userId || testUser?._id
    if (cleanupUserId) {
      await Notification.deleteMany({ eventKey: `customer:${cleanupUserId}:registered` })
    }
    if (profileId || testProfile?._id) {
      await Customer.deleteOne({ _id: profileId || testProfile._id, email })
    }
    if (userId || testUser?._id) {
      await User.deleteOne({ _id: userId || testUser._id, email, role: 'customer' })
    }
    if (server?.listening) {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }
    await mongoose.disconnect()
  }
})
