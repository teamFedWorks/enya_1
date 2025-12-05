import express from 'express'
import multer from 'multer'
import path from 'path'
import fs from 'fs'
import XLSX from 'xlsx'
import { nodeManager } from '../services/nodeManager.js'

const router = express.Router()
const upload = multer({ storage: multer.memoryStorage() })

const SAMPLE_DEFAULTS = [
  {
    'YouTube URL': 'https://www.youtube.com/watch?v=kvO_nHnvPtQ',
    face_upscale: 'false',
    background_upscale: 'false',
    background_upscale_value: '2',
    unet: 'true',
    clahe: 'false',
    crop_video: 'false',
    'start_time (00:00:00)': '',
    'end_time (01:22:33)': '',
  },
]

const SAMPLE_HEADERS = [
  'YouTube URL',
  'face_upscale',
  'background_upscale',
  'background_upscale_value',
  'unet',
  'clahe',
  'crop_video',
  'start_time (00:00:00)',
  'end_time (01:22:33)',
]

const TEMPLATE_FILENAME = 'Template For Batch RUN YT.xlsx'
const TEMPLATE_PATH = path.join(process.cwd(), TEMPLATE_FILENAME)

router.get('/sample', async (req, res) => {
  try {
    if (!fs.existsSync(TEMPLATE_PATH)) {
      console.warn(`[BatchCSV] Template file not found at ${TEMPLATE_PATH}, falling back to generated template`)
      const workbook = XLSX.utils.book_new()
      const worksheet = XLSX.utils.json_to_sheet(SAMPLE_DEFAULTS, {
        header: SAMPLE_HEADERS,
      })
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Batch Template')
      const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })

      res.setHeader(
        'Content-Disposition',
        'attachment; filename="batch_template.xlsx"'
      )
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      )
      return res.send(buffer)
    }

    return res.download(TEMPLATE_PATH, 'batch_template.xlsx')
  } catch (error) {
    console.error('[BatchCSV] Failed to serve sample file:', error)
    return res.status(500).json({ error: 'Failed to provide sample file' })
  }
})

router.post('/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' })
    }
    const { nodeId, targetPath } = req.body
    if (!nodeId) {
      return res.status(400).json({ error: 'Node ID is required' })
    }

    const node = nodeManager.getNodeWithPassword(nodeId)
    if (!node) {
      return res.status(404).json({ error: 'Node not found' })
    }
    if (node.connectionType && node.connectionType !== 'http') {
      return res
        .status(400)
        .json({ error: 'Batch upload is only supported for HTTP nodes' })
    }

    const originalName = req.file.originalname || 'batch.csv'
    const extension = path.extname(originalName).toLowerCase()
    const baseName = path.basename(originalName, extension)
    let csvBuffer = req.file.buffer
    let csvContent = ''

    // Handle Excel files (.xlsx, .xls) - convert to CSV
    if (extension === '.xlsx' || extension === '.xls') {
      try {
        const workbook = XLSX.read(req.file.buffer, { type: 'buffer' })
        if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
          return res.status(400).json({ error: 'Excel file has no sheets' })
        }
        const firstSheet = workbook.SheetNames[0]
        const worksheet = workbook.Sheets[firstSheet]
        if (!worksheet) {
          return res.status(400).json({ error: `Sheet "${firstSheet}" is empty or invalid` })
        }
        csvContent = XLSX.utils.sheet_to_csv(worksheet)
        csvBuffer = Buffer.from(csvContent, 'utf-8')
        console.log(`[BatchCSV] Converted Excel file (${originalName}) to CSV, sheet: ${firstSheet}`)
      } catch (error) {
        console.error('[BatchCSV] Error reading Excel file:', error)
        return res.status(400).json({ 
          error: 'Failed to read Excel file',
          details: error.message 
        })
      }
    } else if (extension === '.csv') {
      csvContent = req.file.buffer.toString('utf-8')
    } else {
      return res.status(400).json({ 
        error: 'Unsupported file type',
        details: `Supported formats: .csv, .xlsx, .xls. Received: ${extension}`
      })
    }

    // Validate CSV structure - check for required columns
    try {
      const lines = csvContent.split('\n').filter(line => line.trim())
      if (lines.length === 0) {
        return res.status(400).json({ error: 'CSV file is empty' })
      }

      // Parse header row
      const headerLine = lines[0]
      const headers = headerLine.split(',').map(h => h.trim().replace(/^"|"$/g, ''))
      
      // Check for required column: "YouTube URL"
      const hasYouTubeUrl = headers.some(h => 
        h.toLowerCase() === 'youtube url' || 
        h.toLowerCase() === 'youtube_url' ||
        h.toLowerCase() === 'youtubeurl'
      )

      if (!hasYouTubeUrl) {
        return res.status(400).json({ 
          error: 'CSV file missing required column: "YouTube URL"',
          details: `Found columns: ${headers.join(', ')}. The CSV must contain a "YouTube URL" column.`
        })
      }

      // Check if there are any data rows (besides header)
      if (lines.length < 2) {
        return res.status(400).json({ 
          error: 'CSV file has no data rows',
          details: 'The CSV file must contain at least one row with a YouTube URL.'
        })
      }

      console.log(`[BatchCSV] CSV validation passed. Headers: ${headers.join(', ')}, Rows: ${lines.length - 1}`)
    } catch (error) {
      console.error('[BatchCSV] CSV validation error:', error)
      return res.status(400).json({ 
        error: 'Failed to validate CSV structure',
        details: error.message 
      })
    }

    const remoteFilename = `${baseName}.csv`
    const remotePath =
      targetPath?.trim() ||
      `batch_uploads/${Date.now()}_${remoteFilename}`

    // Test connection first
    const { RemoteAPIClient } = await import('../services/remoteAPIClient.js')
    const apiClient = new RemoteAPIClient(node)
    
    const isConnected = await apiClient.testConnection()
    if (!isConnected) {
      return res.status(400).json({ 
        error: `Cannot connect to node ${node.name} (${node.host}:${node.apiPort || 9090})`,
        details: 'Please ensure the node is online and accessible'
      })
    }

    const uploadResult = await apiClient.uploadBatchCsv(
      csvBuffer,
      remoteFilename,
      remotePath
    )

    if (!uploadResult || !uploadResult.path) {
      return res.status(500).json({ 
        error: 'Upload succeeded but no path returned',
        details: uploadResult
      })
    }

    return res.json({
      success: true,
      path: uploadResult.path || remotePath,
      fullPath: uploadResult.full_path || uploadResult.fullPath,
    })
  } catch (error) {
    console.error('[BatchCSV] Upload failed:', error)
    const errorMessage = error.response?.data?.error || error.message || 'Unknown error'
    const errorDetails = error.response?.data?.message || error.response?.data?.details || ''
    return res.status(error.response?.status || 500).json({ 
      error: errorMessage,
      details: errorDetails || error.stack
    })
  }
})

export default router

