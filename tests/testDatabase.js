const mongoose = require('mongoose')

function getTestDatabaseName(uri) {
  try {
    const parsed = new URL(uri)
    return decodeURIComponent(parsed.pathname.split('/').filter(Boolean)[0] || '')
  } catch {
    throw new Error('MONGO_TEST_URI must be a valid MongoDB connection URI.')
  }
}

async function connectTestDatabase() {
  const testUri = process.env.MONGO_TEST_URI
  if (!testUri) {
    throw new Error('Set MONGO_TEST_URI to a dedicated test database; integration tests never use MONGO_URI.')
  }

  const testDatabaseName = getTestDatabaseName(testUri)
  if (!/(^|[-_])test($|[-_])/i.test(testDatabaseName)) {
    throw new Error('MONGO_TEST_URI database name must contain a test segment.')
  }

  const applicationUri = process.env.MONGO_URI
  if (applicationUri && getTestDatabaseName(applicationUri) === testDatabaseName) {
    throw new Error('MONGO_TEST_URI must point to a different database from MONGO_URI.')
  }

  return mongoose.connect(testUri)
}

module.exports = { connectTestDatabase }
