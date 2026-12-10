const express = require('express')
const { authenticate, authorize } = require('../middleware/auth')
const { getPayments, reviewPayment } = require('../controllers/paymentController')

const router = express.Router()

router.use(authenticate, authorize('manager', 'customer', 'deliveryBoy'))
router.get('/', getPayments)
router.patch('/:id/review', authorize('manager'), reviewPayment)

module.exports = router
