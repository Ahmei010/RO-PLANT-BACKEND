const express = require('express')
const { authenticate, authorize } = require('../middleware/auth')
const {
  createCustomer,
  deleteCustomer,
  getCustomerById,
  getCustomers,
  updateCustomer,
} = require('../controllers/customerController')
const {
  listCnicDocuments,
  uploadMyCnicDocument,
  uploadCnicDocument,
  viewCnicDocument,
} = require('../controllers/cnicController')
const uploadCnicImage = require('../middleware/cnicUpload')

const router = express.Router()

router.use(authenticate)
router.post('/me/cnic/:side', authorize('customer'), uploadCnicImage, uploadMyCnicDocument)
router.post('/:customerId/cnic/:side', authorize('manager'), uploadCnicImage, uploadCnicDocument)
router.get('/:customerId/cnic', authorize('manager'), listCnicDocuments)
router.get('/:customerId/cnic/:side', authorize('manager'), viewCnicDocument)
router.use(authorize('manager'))
router.get('/', getCustomers)
router.post('/', createCustomer)
router.get('/:id', getCustomerById)
router.put('/:id', updateCustomer)
router.delete('/:id', deleteCustomer)

module.exports = router
