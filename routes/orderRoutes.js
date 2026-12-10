const express = require('express')
const { authenticate, authorize } = require('../middleware/auth')
const {
  assignOrder,
  completeDelivery,
  createOrder,
  getDeliveryWorkers,
  getOrder,
  getOrders,
  reopenOrder,
  updateOrderStatus,
} = require('../controllers/orderController')
const { getOrderPayments, recordOrderPayment } = require('../controllers/paymentController')

const router = express.Router()

router.use(authenticate)
router.get('/delivery-workers', authorize('manager'), getDeliveryWorkers)
router.get('/', authorize('manager', 'customer', 'deliveryBoy'), getOrders)
router.post('/', authorize('customer'), createOrder)
router.get('/:id', authorize('manager', 'customer', 'deliveryBoy'), getOrder)
router.get('/:id/payments', authorize('manager', 'customer', 'deliveryBoy'), getOrderPayments)
router.patch('/:id/assign', authorize('manager'), assignOrder)
router.post('/:id/reopen', authorize('manager'), reopenOrder)
router.post('/:id/delivery', authorize('deliveryBoy'), completeDelivery)
router.post('/:id/payments', authorize('deliveryBoy', 'customer'), recordOrderPayment)
router.patch('/:id/status', authorize('manager', 'customer', 'deliveryBoy'), updateOrderStatus)

module.exports = router
