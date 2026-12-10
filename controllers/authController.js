const jwt = require('jsonwebtoken')
const User = require('../models/User')
const Customer = require('../models/Customer')
const mongoose = require('mongoose')
const sendNotification = require('../utils/notifications')

function createToken(user) {
  return jwt.sign(
    { role: user.role },
    process.env.JWT_SECRET,
    { subject: user._id.toString(), expiresIn: process.env.JWT_EXPIRES_IN || '8h' },
  )
}

function publicUser(user) {
  return {
    id: user._id,
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
  }
}

function createRegistrationError(message, statusCode) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

async function register(req, res) {
  const name = String(req.body.name || '').trim()
  const normalizedEmail = String(req.body.email || '').trim().toLowerCase()
  const password = String(req.body.password || '')
  const phone = String(req.body.phone || '').trim()
  const address = String(req.body.address || '').trim()

  if (name.length < 2 || name.length > 100) {
    return res.status(400).json({ message: 'Enter a valid name between 2 and 100 characters.' })
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || normalizedEmail.length > 150) {
    return res.status(400).json({ message: 'Enter a valid email address.' })
  }
  if (password.length < 8 || password.length > 128) {
    return res.status(400).json({ message: 'Password must be at least 8 characters.' })
  }
  if (phone.length > 30) {
    return res.status(400).json({ message: 'Phone number cannot exceed 30 characters.' })
  }
  if (address.length > 250) {
    return res.status(400).json({ message: 'Address cannot exceed 250 characters.' })
  }

  const existingUser = await User.findOne({ email: normalizedEmail }).select('_id').lean()
  if (existingUser) {
    return res.status(409).json({ message: 'A user with this email already exists.' })
  }

  if (phone) {
    const phoneDigits = phone.replace(/\D/g, '')
    if (phoneDigits.length >= 7) {
      const customersWithPhone = await Customer.find({ phone: { $exists: true, $ne: '' } })
        .select('phone')
        .lean()
      const duplicatePhone = customersWithPhone.some((customer) =>
        customer.phone.replace(/\D/g, '') === phoneDigits,
      )
      if (duplicatePhone) {
        return res.status(409).json({ message: 'A customer with this phone number already exists.' })
      }
    }
  }

  const session = await mongoose.startSession()
  let user
  try {
    await session.withTransaction(async () => {
      const profile = await Customer.findOne({ email: normalizedEmail }).session(session)
      if (profile?.userId) {
        throw createRegistrationError('A customer profile is already linked to another account.', 409)
      }

      const [createdUser] = await User.create([{
        name,
        email: normalizedEmail,
        password,
        role: 'customer',
        status: 'active',
      }], { session })

      const profileDetails = {
        name,
        email: normalizedEmail,
        phone,
        address,
        userId: createdUser._id,
      }

      let customerProfile
      if (profile) {
        customerProfile = await Customer.findOneAndUpdate(
          { _id: profile._id },
          profileDetails,
          { returnDocument: 'after', runValidators: true, session },
        )
      } else {
        [customerProfile] = await Customer.create([profileDetails], { session })
      }

      if (!customerProfile) {
        throw createRegistrationError('The customer profile could not be created.', 500)
      }
      await sendNotification({
        role: 'manager',
        title: 'New customer registration',
        message: `${createdUser.name} created a customer account.`,
        type: 'account',
        link: '/manager/customers',
        eventKey: `customer:${createdUser._id}:registered`,
        session,
      })
      user = createdUser
    })
  } catch (error) {
    if (error.code === 11000) {
      const field = error.keyPattern?.email ? 'email' : 'phone'
      return res.status(409).json({
        message: field === 'email'
          ? 'A user or customer with this email already exists.'
          : 'A customer with this phone number already exists.',
      })
    }
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message })
    }
    throw error
  } finally {
    await session.endSession()
  }

  const token = createToken(user)
  return res.status(201).json({ token, user: publicUser(user) })
}

async function login(req, res) {
  const normalizedEmail = String(req.body.email || '').trim().toLowerCase()
  const user = await User.findOne({ email: normalizedEmail }).select('+password')

  if (!user || !(await user.comparePassword(req.body.password || ''))) {
    return res.status(401).json({ message: 'Invalid email or password.' })
  }
  if (user.status !== 'active') {
    return res.status(403).json({ message: 'This account is inactive.' })
  }

  const token = createToken(user)
  return res.json({ token, user: publicUser(user) })
}

async function me(req, res) {
  return res.json({ user: publicUser(req.user) })
}

module.exports = { register, login, me }
