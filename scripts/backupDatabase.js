require('dotenv').config()
const fs = require('node:fs')
const path = require('node:path')
const mongoose = require('mongoose')

async function backupDatabase() {
  await mongoose.connect(process.env.MONGO_URI)
  const backupDirectory = path.join(__dirname, '..', 'backups')
  fs.mkdirSync(backupDirectory, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const collections = await mongoose.connection.db.listCollections({}, { nameOnly: true }).toArray()
  const manifest = {
    createdAt: new Date().toISOString(),
    database: mongoose.connection.name,
    collections: [],
  }

  for (const collection of collections) {
    const name = collection.name
    const rows = await mongoose.connection.db.collection(name).find({}).toArray()
    const filename = path.join(backupDirectory, `${stamp}-${name}.json`)
    fs.writeFileSync(filename, JSON.stringify(rows, null, 2))
    manifest.collections.push({ name, count: rows.length, file: path.basename(filename) })
  }

  fs.writeFileSync(path.join(backupDirectory, `${stamp}-manifest.json`), JSON.stringify(manifest, null, 2))
  console.log(`Database backup created in Backend/backups: ${manifest.collections.length} collections`)
  await mongoose.disconnect()
}

backupDatabase().catch(async (error) => {
  console.error(`Database backup failed (${error.name || 'UnknownError'}).`)
  await mongoose.disconnect()
  process.exitCode = 1
})
