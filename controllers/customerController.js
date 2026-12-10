const Customer = require('../models/Customer')
const User = require('../models/User')
const mongoose = require('mongoose')
const { deleteCustomerCnicFiles } = require('./cnicController')

async function getCustomers(req, res) {
  const customers = await Customer.find().sort({ createdAt: -1 }).lean()
  const userIds = customers
    .map((customer) => customer.userId)
    .filter((userId) => mongoose.isValidObjectId(userId))
  const users = await User.find({ _id: { $in: userIds } })
    .select('_id name email status role')
    .lean()
  const userById = new Map(users.map((user) => [user._id.toString(), user]))

  res.json(customers.map((customer) => {
    const linkedUser = customer.userId ? userById.get(customer.userId.toString()) : null
    return {
      _id: customer._id,
      name: customer.name,
      email: customer.email,
      phone: customer.phone,
      address: customer.address,
      userId: linkedUser?._id.toString() || null,
      createdAt: customer.createdAt,
      updatedAt: customer.updatedAt,
      accountStatus: linkedUser?.status || customer.status,
      hasLoginAccount: Boolean(linkedUser),
    }
  }))
}

async function getCustomerById(req, res) {
  const customer = await Customer.findById(req.params.id)

  if (!customer) {
    return res.status(404).json({ message: 'Customer not found.' })
  }

  return res.json(customer)
}

async function createCustomer(req, res) {
  const { name, email, phone, address } = req.body
  const customer = await Customer.create({ name, email, phone, address })
  res.status(201).json(customer)
}

async function updateCustomer(req, res) {
  const { name, email, phone, address, status } = req.body
  const normalizedEmail = String(email || '').trim().toLowerCase()
  const allowedStatus = status === 'inactive' ? 'inactive' : 'active'
  const customer = await Customer.findByIdAndUpdate(
    req.params.id,
    { name, email: normalizedEmail, phone, address, status: allowedStatus },
    { returnDocument: 'after', runValidators: true },
  )

  if (!customer) {
    return res.status(404).json({ message: 'Customer not found.' })
  }

  if (customer.userId) {
    await User.findByIdAndUpdate(
      customer.userId,
      { name, email: normalizedEmail, status: allowedStatus },
      { runValidators: true },
    )
  }

  return res.json({
    _id: customer._id,
    name: customer.name,
    email: customer.email,
    phone: customer.phone,
    address: customer.address,
  })
}

async function deleteCustomer(req, res) {
  const customer = await Customer.findById(req.params.id)

  if (!customer) {
    return res.status(404).json({ message: 'Customer not found.' })
  }

  if (!customer.userId) {
    await customer.updateOne({ status: 'inactive' })
    return res.status(204).send()
  }

  await User.findByIdAndUpdate(customer.userId, {
    status: 'inactive',
  })
  return res.status(204).send()
}

module.exports = {
  getCustomers,
  getCustomerById,
  createCustomer,
  updateCustomer,
  deleteCustomer,
}
