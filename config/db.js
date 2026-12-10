const mongoose = require('mongoose')

async function connectDB() {
  const mongoUri = process.env.MONGO_URI

  if (!mongoUri) {
    throw new Error('MONGO_URI is missing from Backend/.env.')
  }

  if (mongoUri.includes('PASTE_NEW_PASSWORD_HERE') || mongoUri.includes('YOUR_ATLAS_PASSWORD')) {
    throw new Error('Replace the password placeholder in Backend/.env before connecting.')
  }

  await mongoose.connect(mongoUri)
  console.log(`Connected to MongoDB database: ${mongoose.connection.name}`)
}

module.exports = connectDB
