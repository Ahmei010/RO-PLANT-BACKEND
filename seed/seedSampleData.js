require('dotenv').config()
const mongoose = require('mongoose')
const connectDB = require('../config/db')
const Customer = require('../models/Customer')
const User = require('../models/User')

const sampleCustomers = [
  { name: 'Aisha Rahman', email: 'aisha.sample@cyclonewater.com', phone: '555-0101', address: '12 Lake View Road' },
  { name: 'Omar Khan', email: 'omar.sample@cyclonewater.com', phone: '555-0102', address: '44 Garden Street' },
  { name: 'Sara Malik', email: 'sara.sample@cyclonewater.com', phone: '555-0103', address: '18 River Avenue' },
  { name: 'Daniel Lewis', email: 'daniel.sample@cyclonewater.com', phone: '555-0104', address: '7 Park Lane' },
  { name: 'Maya Ahmed', email: 'maya.sample@cyclonewater.com', phone: '555-0105', address: '31 Central Road' },
]

const sampleDeliveryBoys = [
  { name: 'Sample Delivery One', email: 'delivery1.sample@cyclonewater.com', password: 'Delivery1@123', role: 'deliveryBoy', status: 'active' },
  { name: 'Sample Delivery Two', email: 'delivery2.sample@cyclonewater.com', password: 'Delivery2@123', role: 'deliveryBoy', status: 'active' },
]

async function seedSampleData() {
  await connectDB()

  for (const customer of sampleCustomers) {
    const existing = await Customer.findOne({ email: customer.email })
    if (existing) {
      console.log('Skipped an existing sample customer.')
      continue
    }
    await Customer.create(customer)
    console.log('Created a sample customer.')
  }

  for (const deliveryBoy of sampleDeliveryBoys) {
    const existing = await User.findOne({ email: deliveryBoy.email })
    if (existing) {
      console.log('Skipped an existing sample delivery account.')
      continue
    }
    await User.create(deliveryBoy)
    console.log('Created a sample delivery account.')
  }
}

seedSampleData()
  .then(async () => mongoose.disconnect())
  .catch(async (error) => {
    console.error(`Sample seeding failed (${error.name || 'UnknownError'}).`)
    await mongoose.disconnect()
    process.exitCode = 1
  })
