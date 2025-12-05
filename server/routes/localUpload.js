import express from 'express'
import multer from 'multer'
import path from 'path'
import { ensureDir, storagePaths } from '../services/storage.js'

const router = express.Router()

ensureDir(storagePaths.rapidUploadsDir)

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, storagePaths.rapidUploadsDir)
  },
  filename: (req, file, cb) => {
    const timestamp = Date.now()
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')
    cb(null, `${timestamp}-${safeName}`)
  },
})

const uploader = multer({
  storage,
  limits: {
    fileSize: 20 * 1024 * 1024 * 1024, // 20GB
  },
})

router.post('/', uploader.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'File is required' })
  }

  const absolutePath = req.file.path
  const relativePath = path.relative(process.cwd(), absolutePath)

  return res.json({
    success: true,
    filename: req.file.filename,
    path: absolutePath,
    relativePath,
    size: req.file.size,
  })
})

export default router

