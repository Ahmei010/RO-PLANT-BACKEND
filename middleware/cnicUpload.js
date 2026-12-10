const multer = require('multer')

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024, files: 1 },
})

function uploadCnicImage(req, res, next) {
  upload.single('document')(req, res, (error) => {
    if (!error) return next()
    if (error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ message: 'CNIC image must be 4 MB or smaller.' })
    }
    return res.status(400).json({ message: 'Unable to read the uploaded CNIC image.' })
  })
}

module.exports = uploadCnicImage
