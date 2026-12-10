const express = require('express')
const { authenticate, authorize } = require('../middleware/auth')
const {
  createDeliveryWorker,
  getDeliveryWorker,
  getDeliveryWorkers,
  updateDeliveryWorker,
} = require('../controllers/deliveryWorkerController')

const router = express.Router()

router.use(authenticate, authorize('manager'))
router.get('/', getDeliveryWorkers)
router.post('/', createDeliveryWorker)
router.get('/:id', getDeliveryWorker)
router.patch('/:id', updateDeliveryWorker)

module.exports = router
