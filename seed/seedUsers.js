require('dotenv').config()
const mongoose = require('mongoose')
const connectDB = require('../config/db')
const User = require('../models/User')

const demoUsers = [
  {
    name: process.env.DEMO_MANAGER_NAME || 'Demo Manager',
    email: process.env.DEMO_MANAGER_EMAIL || 'manager@cyclonewater.com',
    password: process.env.DEMO_MANAGER_PASSWORD,
    role: 'manager',
  },
  {
    name: process.env.DEMO_CUSTOMER_NAME || 'Demo Customer',
    email: process.env.DEMO_CUSTOMER_EMAIL || 'customer@cyclonewater.com',
    password: process.env.DEMO_CUSTOMER_PASSWORD,
    role: 'customer',
  },
  {
    name: process.env.DEMO_DELIVERY_NAME || 'Demo Delivery Boy',
    email: process.env.DEMO_DELIVERY_EMAIL || 'delivery@cyclonewater.com',
    password: process.env.DEMO_DELIVERY_PASSWORD,
    role: 'deliveryBoy',
  },
]

if (demoUsers.some((demo) => !demo.password)) {
  throw new Error('Set all DEMO_*_PASSWORD values in Backend/.env before seeding demo users.')
}

async function seedUsers() {
  await connectDB()

  for (const demo of demoUsers) {
    const normalizedEmail = demo.email.trim().toLowerCase()
    const existing = await User.findOne({ email: normalizedEmail })

    if (existing) {
      console.log('Skipped an existing demo account.')
      continue
    }

    await User.create({
      name: demo.name,
      email: normalizedEmail,
      password: demo.password,
      role: demo.role,
      status: 'active',
    })
    console.log('Created a demo account.')
  }
}

seedUsers()
  .then(async () => {
    await mongoose.disconnect()
  })
  .catch(async (error) => {
    console.error(`Demo seeding failed (${error.name || 'UnknownError'}).`)
    await mongoose.disconnect()
    process.exitCode = 1
  })
