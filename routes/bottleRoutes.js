const express = require('express')
const { authenticate, authorize } = require('../middleware/auth')
const {
  getBottleBalance,
  getBottleHistory,
  getInventory,
  inspectBottle,
  refillBottle,
  registerBottles,
  updateLowStockThreshold,
  updateBottleStatus,
} = require('../controllers/bottleController')

const router = express.Router()

router.use(authenticate)
router.get('/balance', authorize('manager', 'customer'), getBottleBalance)
router.get('/', authorize('manager'), getInventory)
router.put('/low-stock-threshold', authorize('manager'), updateLowStockThreshold)
router.post('/', authorize('manager'), registerBottles)
router.get('/:id/history', authorize('manager'), getBottleHistory)
router.patch('/:id/inspection', authorize('manager'), inspectBottle)
router.post('/:id/refill', authorize('manager'), refillBottle)
router.patch('/:id/status', authorize('manager'), updateBottleStatus)

module.exports = router
