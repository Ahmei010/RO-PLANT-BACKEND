const express = require('express')
const { authenticate, authorize } = require('../middleware/auth')
const c = require('../controllers/businessController')

const router = express.Router()
router.use(authenticate)

router.get('/vendors', authorize('manager'), c.getVendors)
router.post('/vendors', authorize('manager'), c.createVendor)
router.put('/vendors/:id', authorize('manager'), c.updateVendor)
router.get('/purchases', authorize('manager'), c.getPurchases)
router.post('/purchases', authorize('manager'), c.createPurchase)
router.get('/supplier-payments', authorize('manager'), c.getSupplierPayments)
router.post('/supplier-payments', authorize('manager'), c.recordSupplierPayment)

router.get('/complaints', authorize('manager', 'customer'), c.getComplaints)
router.post('/complaints', authorize('customer'), c.createComplaint)
router.patch('/complaints/:id', authorize('manager'), c.updateComplaint)

router.get('/schedules', authorize('customer'), c.getSchedules)
router.post('/schedules', authorize('customer'), c.createSchedule)
router.patch('/schedules/:id', authorize('customer'), c.updateSchedule)

router.get('/notifications', authorize('manager', 'customer', 'deliveryBoy'), c.getNotifications)
router.patch('/notifications/:id/read', authorize('manager', 'customer', 'deliveryBoy'), c.markNotificationRead)
router.patch('/notifications/read', authorize('manager', 'customer', 'deliveryBoy'), c.markNotificationsRead)

router.get('/expenses', authorize('manager'), c.getExpenses)
router.post('/expenses', authorize('manager'), c.createExpense)
router.patch('/expenses/:id', authorize('manager'), c.updateExpense)
router.post('/expenses/:id/reverse', authorize('manager'), c.reverseExpense)
router.get('/reports', authorize('manager'), c.getReports)
router.get('/payment-gateway-status', authorize('manager'), c.getPaymentGatewayStatus)

module.exports = router
