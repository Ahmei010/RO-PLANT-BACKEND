require('dotenv').config()
const mongoose = require('mongoose')
const connectDB = require('../config/db')
const User = require('../models/User')

if (process.env.NODE_ENV !== 'development') {
  throw new Error('Demo account password reset requires NODE_ENV=development.')
}

if (process.env.ALLOW_DEMO_PASSWORD_RESET !== 'true') {
  throw new Error(
    'Set ALLOW_DEMO_PASSWORD_RESET=true to explicitly enable this development-only reset.',
  )
}

const demoUsers = [
  {
    name: process.env.DEMO_MANAGER_NAME || 'Demo Manager',
    email: (process.env.DEMO_MANAGER_EMAIL || 'manager@cyclonewater.com').trim().toLowerCase(),
    password: process.env.DEMO_MANAGER_PASSWORD,
    role: 'manager',
  },
  {
    name: process.env.DEMO_CUSTOMER_NAME || 'Demo Customer',
    email: (process.env.DEMO_CUSTOMER_EMAIL || 'customer@cyclonewater.com').trim().toLowerCase(),
    password: process.env.DEMO_CUSTOMER_PASSWORD,
    role: 'customer',
  },
  {
    name: process.env.DEMO_DELIVERY_NAME || 'Demo Delivery Boy',
    email: (process.env.DEMO_DELIVERY_EMAIL || 'delivery@cyclonewater.com').trim().toLowerCase(),
    password: process.env.DEMO_DELIVERY_PASSWORD,
    role: 'deliveryBoy',
  },
]

if (demoUsers.some((demo) => !demo.password)) {
  throw new Error('Set all DEMO_*_PASSWORD values in Backend/.env before resetting demo passwords.')
}

async function resetDemoPasswords() {
  await connectDB()

  for (const demo of demoUsers) {
    const user = await User.findOne({ email: demo.email }).select('+password')
    if (!user) {
      console.log('A demo account is missing; create it with npm run seed:users.')
      continue
    }

    if (user.role !== demo.role) {
      throw new Error(
        `Refusing to reset ${demo.email}: expected role ${demo.role}, found ${user.role}.`,
      )
    }

    user.name = demo.name
    user.password = demo.password
    user.status = 'active'
    await user.save()
    console.log('Updated a development demo password.')
  }
}

resetDemoPasswords()
  .then(async () => mongoose.disconnect())
  .catch(async (error) => {
    console.error(`Demo password reset failed (${error.name || 'UnknownError'}).`)
    await mongoose.disconnect()
    process.exitCode = 1
  })
