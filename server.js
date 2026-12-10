require('dotenv').config()

const cors = require('cors')
const express = require('express')
const mongoose = require('mongoose')
const connectDB = require('./config/db')
const customerRoutes = require('./routes/customerRoutes')
const authRoutes = require('./routes/authRoutes')
const orderRoutes = require('./routes/orderRoutes')
const bottleRoutes = require('./routes/bottleRoutes')
const paymentRoutes = require('./routes/paymentRoutes')
const businessRoutes = require('./routes/businessRoutes')
const deliveryWorkerRoutes = require('./routes/deliveryWorkerRoutes')
const { generateScheduledOrders } = require('./controllers/businessController')

function getSafeErrorMessage(error) {
  const name = typeof error?.name === 'string' ? error.name : 'UnknownError'
  return name.replace(/[^A-Za-z0-9_-]/g, '') || 'UnknownError'
}

const app = express()
let databaseReady

async function ensureDatabaseConnection() {
  if (mongoose.connection.readyState === 1) return
  if (!databaseReady) {
    databaseReady = connectDB().finally(() => {
      databaseReady = undefined
    })
  }
  await databaseReady
}

const allowedOrigins = (process.env.FRONTEND_URL || 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true)
    return callback(new Error('This frontend origin is not allowed by CORS policy.'))
  },
}))
app.use(express.json())

if (!process.env.JWT_SECRET || Buffer.byteLength(process.env.JWT_SECRET, 'utf8') < 32) {
  throw new Error('JWT_SECRET must be set to at least 32 characters in Backend/.env.')
}

app.get('/api/health', async (req, res) => {
  try {
    await ensureDatabaseConnection()
  } catch {
    return res.status(503).json({
      status: 'unavailable',
      api: 'running',
      database: 'disconnected',
    })
  }

  const databaseConnected = mongoose.connection.readyState === 1
  return res.status(databaseConnected ? 200 : 503).json({
    status: databaseConnected ? 'ok' : 'unavailable',
    api: 'running',
    database: databaseConnected ? 'connected' : 'disconnected',
  })
})

app.get('/api/cron/scheduled-orders', async (req, res, next) => {
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret) {
    return res.status(503).json({ message: 'Scheduled order execution is not configured.' })
  }
  if (req.get('authorization') !== `Bearer ${cronSecret}`) {
    return res.status(401).json({ message: 'Unauthorized.' })
  }
  if (process.env.ENABLE_SCHEDULED_ORDER_GENERATION !== 'true') {
    return res.json({ status: 'disabled', createdOrderCount: 0 })
  }

  try {
    await ensureDatabaseConnection()
    const createdOrderCount = await generateScheduledOrders()
    return res.json({ status: 'ok', createdOrderCount })
  } catch (error) {
    return next(error)
  }
})

app.use('/api', async (req, res, next) => {
  try {
    await ensureDatabaseConnection()
    next()
  } catch (error) {
    next(error)
  }
})

app.use('/api/customers', customerRoutes)
app.use('/api/orders', orderRoutes)
app.use('/api/bottles', bottleRoutes)
app.use('/api/payments', paymentRoutes)
app.use('/api/auth', authRoutes)
app.use('/api/business', businessRoutes)
app.use('/api/users/delivery-workers', deliveryWorkerRoutes)

app.use((req, res) => {
  res.status(404).json({ message: 'The requested API route was not found.' })
})

app.use((error, req, res, next) => {
  if (error.code === 11000) {
    return res.status(409).json({ message: 'A record with the same unique value already exists.' })
  }

  if (error.name === 'ValidationError' || error.name === 'CastError') {
    return res.status(400).json({ message: error.message })
  }

  const statusCode = error.statusCode || error.status || 500
  if (statusCode >= 500) {
    console.error(
      `API request failed: ${error.name || 'UnknownError'}: ${getSafeErrorMessage(error)}`,
    )
    return res.status(500).json({ message: 'An unexpected server error occurred.' })
  }

  return res.status(statusCode).json({ message: error.message })
})

const PORT = process.env.PORT || 5000

async function startServer() {
  await connectDB()
  app.listen(PORT, () => {
    console.log(`API server is running at http://localhost:${PORT}`)
    if (process.env.ENABLE_SCHEDULED_ORDER_GENERATION === 'false') return

    generateScheduledOrders().catch((error) => {
      console.error(`Scheduled order generation failed: ${getSafeErrorMessage(error)}`)
    })
    setInterval(() => {
      generateScheduledOrders().catch((error) => {
        console.error(`Scheduled order generation failed: ${getSafeErrorMessage(error)}`)
      })
    }, 60 * 60 * 1000)
  })
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error(
      `Server startup failed: ${error.name || 'UnknownError'}: ${getSafeErrorMessage(error)}`,
    )
    process.exit(1)
  })
}

module.exports = app
