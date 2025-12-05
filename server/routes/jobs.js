import express from 'express'
import { v4 as uuidv4 } from 'uuid'
import fs from 'fs'
import path from 'path'
import { jobManager } from '../services/jobStore.js'
import { nodeManager } from '../services/nodeManager.js'
import { partManager } from '../services/partManager.js'
import { storagePaths } from '../services/storage.js'
import { rapidRestoreManager } from '../services/rapidRestoreManager.js'

const router = express.Router()

function extractEmailFields(payload = {}) {
  const emailOptIn = payload.emailOptIn === true || payload.emailOptIn === 'true'
  const emailAddress =
    typeof payload.emailAddress === 'string' ? payload.emailAddress.trim() : ''
  if (emailOptIn && emailAddress) {
    return { emailOptIn: true, emailAddress }
  }
  return { emailOptIn: false, emailAddress: null }
}

// Get all jobs
router.get('/', async (req, res) => {
  try {
    const jobs = await jobManager.getAllJobs()
    res.json(jobs)
  } catch (error) {
    res.status(500).json({ error: error.message })
  }
})

// Get job by ID
router.get('/:id', async (req, res) => {
  try {
    const job = await jobManager.getJob(req.params.id)
    if (!job) {
      return res.status(404).json({ error: 'Job not found' })
    }
    res.json(job)
  } catch (error) {
    res.status(500).json({ error: error.message })
  }
})

// Force-sync a job with its remote worker
router.post('/:id/sync', async (req, res) => {
  try {
    const updatedJob = await jobManager.syncJobFromRemote(req.params.id)
    return res.json(updatedJob)
  } catch (error) {
    if (error.message === 'Job not found') {
      return res.status(404).json({ error: error.message })
    }
    console.error(`[Jobs] sync error for ${req.params.id}:`, error)
    return res.status(400).json({ error: error.message })
  }
})

// Create new job
router.post('/', async (req, res) => {
  try {
    const mode = (req.query.mode || req.body.mode || '').toString().toLowerCase()
    const isRapidRestore = mode === 'rapid_restore' || req.body.rapidRestore === true
    const isBatchCsv = mode === 'batch_csv' || req.body.type === 'batch_csv'
    const emailPrefs = extractEmailFields(req.body)

    if (isRapidRestore) {
      const {
        manualPath,
        unetFlag,
        faceRestoreFlag,
        upscaleFlag,
        upscaleValue,
        claheFlag,
        qualityMode,
      } = req.body

      if (!manualPath) {
        return res.status(400).json({ error: 'Manual path is required for Rapid Restore jobs' })
      }

      const absoluteSource = path.isAbsolute(manualPath)
        ? manualPath
        : path.join(process.cwd(), manualPath)

      if (!absoluteSource.startsWith(storagePaths.rapidUploadsDir)) {
        return res.status(400).json({ error: 'Rapid Restore jobs must use files uploaded via the orchestrator' })
      }

      if (!fs.existsSync(absoluteSource)) {
        return res.status(400).json({ error: `Uploaded source file not found at ${absoluteSource}` })
      }

      const job = {
        id: uuidv4(),
        type: 'rapid_restore',
        rapidRestore: true,
        inputMethod: 'rapid_restore',
        manualPath: absoluteSource,
        sourcePath: absoluteSource,
        nodeId: null,
        nodeName: null,
        unetFlag: unetFlag === true || unetFlag === 'true',
        faceRestoreFlag: faceRestoreFlag === true || faceRestoreFlag === 'true',
        upscaleFlag: upscaleFlag === true || upscaleFlag === 'true',
        upscaleValue: parseFloat(upscaleValue) || 2.0,
        claheFlag: claheFlag === true || claheFlag === 'true',
        qualityMode: qualityMode || 'quality',
        status: 'queued',
        progress: 0,
        numParts: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        logs: '',
        remoteJobId: null,
        outputPath: null,
        finalOutputPath: null,
        ...emailPrefs,
      }

      await jobManager.addJob(job)
      try {
        rapidRestoreManager.enqueue(job.id)
      } catch (enqueueError) {
        console.error(`[RapidRestore] Failed to enqueue job ${job.id}:`, enqueueError)
      }

      return res.status(202).json(job)
    }

    if (isBatchCsv) {
      const { nodeId, csvPath } = req.body
      if (!csvPath || !csvPath.toString().trim()) {
        return res.status(400).json({ error: 'CSV path is required for batch jobs' })
      }

      const node = await nodeManager.getNode(nodeId)
      if (!node || node.status !== 'online') {
        return res.status(400).json({ error: 'Node not available' })
      }

      const normalizedCsvPath = csvPath.toString().trim()
      const job = {
        id: uuidv4(),
        type: 'batch_csv',
        rapidRestore: false,
        inputMethod: 'batch_csv',
        nodeId,
        nodeName: node.name,
        batchCsvPath: normalizedCsvPath,
        status: 'pending',
        progress: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        logs: '',
        remoteJobId: null,
        outputPath: null,
        finalOutputPath: null,
        ...emailPrefs,
      }

      await jobManager.addJob(job)
      jobManager.executeJob(job.id).catch((error) => {
        console.error(`Error executing batch job ${job.id}:`, error)
      })

      return res.status(201).json(job)
    }

    const {
      inputMethod,
      youtubeUrl,
      manualPath,
      nodeId,
      unetFlag,
      faceRestoreFlag,
      upscaleFlag,
      upscaleValue,
      claheFlag,
      qualityMode,
    } = req.body

    const node = await nodeManager.getNode(nodeId)
    if (!node || node.status !== 'online') {
      return res.status(400).json({ error: 'Node not available' })
    }

    const job = {
      id: uuidv4(),
      type: 'standard',
      rapidRestore: false,
      inputMethod,
      youtubeUrl: inputMethod === 'youtube' ? youtubeUrl : null,
      manualPath: inputMethod === 'manual' || inputMethod === 'upload' ? manualPath : null,
      nodeId,
      nodeName: node.name,
      unetFlag: unetFlag === true || unetFlag === 'true',
      faceRestoreFlag: faceRestoreFlag === true || faceRestoreFlag === 'true',
      upscaleFlag: upscaleFlag === true || upscaleFlag === 'true',
      upscaleValue: parseFloat(upscaleValue) || 2.0,
      claheFlag: claheFlag === true || claheFlag === 'true',
      qualityMode: qualityMode || 'quality',
      status: 'pending',
      progress: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      logs: '',
      remoteJobId: null,
      outputPath: null,
      finalOutputPath: null,
      ...emailPrefs,
    }

    await jobManager.addJob(job)
    jobManager.executeJob(job.id).catch((error) => {
      console.error(`Error executing job ${job.id}:`, error)
    })

    return res.status(201).json(job)
  } catch (error) {
    console.error('[Jobs] Create error:', error)
    res.status(500).json({ error: error.message })
  }
})

// Cancel job
router.post('/:id/cancel', async (req, res) => {
  try {
    const job = await jobManager.getJob(req.params.id)
    if (!job) {
      return res.status(404).json({ error: 'Job not found' })
    }

    if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      return res.status(400).json({ error: 'Job cannot be cancelled' })
    }

    await jobManager.cancelJob(req.params.id)
    res.json({ message: 'Job cancelled' })
  } catch (error) {
    res.status(500).json({ error: error.message })
  }
})

// Delete job
router.delete('/:id', async (req, res) => {
  try {
    const job = await jobManager.getJob(req.params.id)
    if (!job) {
      return res.status(404).json({ error: 'Job not found' })
    }

    await jobManager.deleteJob(req.params.id)
    res.json({ message: 'Job deleted' })
  } catch (error) {
    res.status(500).json({ error: error.message })
  }
})

// List job parts
router.get('/:id/parts', async (req, res) => {
  try {
    const job = await jobManager.getJob(req.params.id)
    if (!job) {
      return res.status(404).json({ error: 'Job not found' })
    }
    const parts = partManager.getPartsByJob(job.id)
    return res.json(parts)
  } catch (error) {
    console.error('[Jobs] parts error', error)
    return res.status(500).json({ error: error.message })
  }
})

// Download completed job output
router.get('/:id/download', async (req, res) => {
  try {
    const job = await jobManager.getJob(req.params.id)
    if (!job) {
      return res.status(404).json({ error: 'Job not found' })
    }

    const isBatchJob = job.type === 'batch_csv'
    const format = (req.query.format || '').toString()
    const videoPathParam = req.query.videoPath ? decodeURIComponent(req.query.videoPath) : null

    if (!isBatchJob && job.status !== 'completed') {
      return res.status(400).json({ error: 'Job is not completed yet' })
    }

    if (!isBatchJob && !job.outputPath) {
      return res.status(404).json({ error: 'No output file available for this job' })
    }

    const potentialPaths = []
    if (!isBatchJob && job.outputPath) {
      potentialPaths.push(job.outputPath)
      potentialPaths.push(path.isAbsolute(job.outputPath) ? job.outputPath : path.join(process.cwd(), job.outputPath))
      potentialPaths.push(path.join(storagePaths.rapidWorkspace, path.basename(job.outputPath)))
    }

    const localPath = potentialPaths.find((candidate) => candidate && fs.existsSync(candidate))
    if (localPath) {
      const filename = path.basename(localPath)
      res.setHeader('Content-Type', 'application/octet-stream')
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
      const stream = fs.createReadStream(localPath)
      stream.pipe(res)
      stream.on('error', (err) => {
        console.error('[Jobs] download stream error', err)
        if (!res.headersSent) {
          res.status(500).json({ error: 'Failed to read output file' })
        } else {
          res.destroy(err)
        }
      })
      return
    }

    if (!isBatchJob && !job.nodeId) {
      return res.status(404).json({ error: 'No remote output found for this job' })
    }

    if (isBatchJob) {
      if (!job.nodeId || !job.remoteJobId) {
        return res.status(404).json({ error: 'Remote batch job not available for download' })
      }
    }

    const node = job.nodeId ? nodeManager.getNodeWithPassword(job.nodeId) : null
    if (job.nodeId && !node) {
      return res.status(404).json({ error: 'Node not found' })
    }

    if (node && node.connectionType && node.connectionType !== 'http') {
      return res.status(400).json({ error: 'Download is only supported for HTTP nodes' })
    }

    const { RemoteAPIClient } = await import('../services/remoteAPIClient.js')
    const apiClient = node ? new RemoteAPIClient(node) : null

    if (isBatchJob) {
      if (!apiClient) {
        return res.status(500).json({ error: 'Remote client unavailable for batch download' })
      }

      if (!videoPathParam) {
        const downloadResponse = await apiClient.downloadBatchZip(job.remoteJobId)
        const filename = `${job.id}_batch_outputs.zip`
        res.setHeader('Content-Type', 'application/zip')
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
        downloadResponse.data.pipe(res)
        downloadResponse.data.on('error', (error) => {
          console.error(`[API] Error streaming batch zip for job ${job.id}:`, error)
          if (!res.headersSent) {
            res.status(500).json({ error: 'Failed to stream batch zip' })
          } else {
            res.destroy(error)
          }
        })
        return
      }

      const validResult = (job.batchResults || []).find((result) => {
        const finalOutput = result?.finalOutput || result?.final_output
        return finalOutput === videoPathParam
      })
      if (!validResult) {
        return res.status(404).json({ error: 'Requested video is not part of this batch job' })
      }

      const downloadResponse = await apiClient.downloadFile(videoPathParam)
      const filename = path.basename(videoPathParam) || `${job.id}.mp4`
      const contentType = downloadResponse.headers['content-type'] || 'application/octet-stream'
      res.setHeader('Content-Type', contentType)
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
      downloadResponse.data.pipe(res)
      downloadResponse.data.on('error', (error) => {
        console.error(`[API] Error streaming batch video for job ${job.id}:`, error)
        if (!res.headersSent) {
          res.status(500).json({ error: 'Failed to stream video' })
        } else {
          res.destroy(error)
        }
      })
      return
    }

    const downloadResponse = await apiClient.downloadFile(job.outputPath)
    const filename = job.outputPath.split('/').pop() || `${job.id}.mp4`
    const contentType =
      downloadResponse.headers['content-type'] || 'application/octet-stream'
    res.setHeader('Content-Type', contentType)
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)

    downloadResponse.data.pipe(res)
    downloadResponse.data.on('error', (error) => {
      console.error(`[API] Error streaming download for job ${job.id}:`, error)
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to stream file' })
      } else {
        res.destroy(error)
      }
    })
  } catch (error) {
    console.error(`[API] Error downloading job ${req.params.id}:`, error)
    if (!res.headersSent) {
      res.status(500).json({ error: error.message })
    }
  }
})

export default router

