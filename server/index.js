import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import { createServer } from 'http'
import { WebSocketServer } from 'ws'
import path from 'path'
import { fileURLToPath } from 'url'
import jobsRouter from './routes/jobs.js'
import nodesRouter from './routes/nodes.js'
import uploadRouter from './routes/upload.js'
import localUploadRouter from './routes/localUpload.js'
import batchCsvRouter from './routes/batchCsv.js'
import { jobEventBus } from './services/jobEventBus.js'
import { storagePaths } from './services/storage.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const isProduction = process.env.NODE_ENV === 'production'

const app = express()
const PORT = process.env.PORT || 3001

const allowedOrigins = [
  'http://localhost:3001',
  'http://192.168.27.13:3001',
  'https://enya-1.vercel.app',
  'https://enya-1-f6dhsjgbn-bharaths-projects-bea3cd14.vercel.app',
].filter(Boolean)

app.use(cors({
  origin: function (origin, callback) {
    if (!origin) return callback(null, true)
    if (
      allowedOrigins.includes(origin) ||
      allowedOrigins.some((allowed) => origin && origin.startsWith(allowed)) ||
      process.env.NODE_ENV === 'development'
    ) {
      return callback(null, true)
    }
    console.warn(`[CORS] Blocked request from origin: ${origin}`)
    return callback(new Error('Not allowed by CORS'))
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}))

app.use(express.json())
app.use('/rapid-files', express.static(storagePaths.rapidWorkspace))

// Request logging middleware
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`)
  next()
})

// API Routes
app.use('/api/jobs', jobsRouter)
app.use('/api/nodes', nodesRouter)
app.use('/api/upload', uploadRouter)
app.use('/api/rapid-upload', localUploadRouter)
app.use('/api/batch-csv', batchCsvRouter)

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() })
})

// Email configuration status
app.get('/api/email/status', async (req, res) => {
  const { getEmailConfigStatus } = await import('./services/emailService.js')
  const status = getEmailConfigStatus()
  res.json(status)
})

// Test email sending
app.post('/api/email/test', async (req, res) => {
  try {
    const { to } = req.body
    if (!to) {
      return res.status(400).json({ error: 'Email address (to) is required' })
    }
    const { sendJobEmail, isEmailEnabled } = await import('./services/emailService.js')
    if (!isEmailEnabled()) {
      return res.status(400).json({ error: 'Email service is not configured' })
    }
    await sendJobEmail({
      to,
      subject: 'Test Email from Video Pipeline',
      text: 'This is a test email to verify your email configuration is working correctly.',
    })
    res.json({ success: true, message: 'Test email sent successfully' })
  } catch (error) {
    res.status(500).json({ error: error.message })
  }
})

// Serve static files from React app in production (must be after API routes)
if (isProduction) {
  const distPath = path.join(__dirname, '..', 'dist')
  app.use(express.static(distPath))
  
  // Handle React routing - return all non-API requests to React app
  app.get('*', (req, res, next) => {
    // Don't serve index.html for API routes or WebSocket
    if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
      return next() // Let error handler deal with 404
    }
    res.sendFile(path.join(distPath, 'index.html'), (err) => {
      if (err) next(err)
    })
  })
}

// Error handling middleware (must be AFTER all routes)
app.use((err, req, res, next) => {
  console.error(`[${new Date().toISOString()}] Error:`, err)
  console.error(`[${new Date().toISOString()}] Error stack:`, err.stack)
  res.status(err.status || 500).json({
    error: err.message || 'Internal server error',
    stack: process.env.NODE_ENV === 'development' ? err.stack : undefined
  })
})

const httpServer = createServer(app)
const wss = new WebSocketServer({ server: httpServer, path: '/ws' })
jobEventBus.attachWebSocketServer(wss)

httpServer.listen(PORT, () => {
  console.log(`[${new Date().toISOString()}] Server running on port ${PORT}`)
})

// Handle unhandled promise rejections
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason)
})

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  console.error('Uncaught Exception:', error)
  process.exit(1)
})

export default app

