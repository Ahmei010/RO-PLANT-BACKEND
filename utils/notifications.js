const Notification = require('../models/Notification')

async function sendNotification(data) {
  const notification = {
    recipient: data.recipient || null,
    role: data.role || null,
    title: data.title,
    message: data.message,
    type: data.type || 'info',
    link: data.link || '',
  }
  if (data.eventKey) notification.eventKey = data.eventKey
  if (data.dedupeKey) notification.dedupeKey = data.dedupeKey

  if (!data.eventKey && !data.dedupeKey) {
    if (data.session) {
      const [created] = await Notification.create([notification], { session: data.session })
      return created
    }
    return Notification.create(notification)
  }

  const key = data.eventKey
    ? { eventKey: data.eventKey }
    : { dedupeKey: data.dedupeKey }
  const update = { $setOnInsert: notification }
  if (data.dedupeKey && data.refresh) {
    update.$set = {
      title: notification.title,
      message: notification.message,
      type: notification.type,
      link: notification.link,
      role: notification.role,
    }
    update.$setOnInsert = { dedupeKey: data.dedupeKey }
  }
  if (data.dedupeKey && data.clearResolved) {
    update.$unset = { resolvedAt: 1, readAt: 1 }
    update.$set = { ...(update.$set || {}), readBy: [] }
  }
  try {
    const options = {
      returnDocument: 'after',
      upsert: true,
      setDefaultsOnInsert: true,
    }
    if (data.session) options.session = data.session
    return await Notification.findOneAndUpdate(key, update, options)
  } catch (error) {
    if (error.code !== 11000) throw error
    return Notification.findOne(key).session(data.session || null)
  }
}

module.exports = sendNotification
