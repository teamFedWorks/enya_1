import { nodeManager } from './nodeManager.js'
import { SSHExecutor } from './sshExecutor.js'
import { ensureDataDir, readJsonFile, writeJsonFile, storagePaths } from './storage.js'
import { jobEventBus } from './jobEventBus.js'
import { partManager } from './partManager.js'
import { isEmailEnabled, sendJobEmail, logEmail } from './emailService.js'

export class JobManager {
  constructor() {
    this.jobs = new Map()
    this.nodeManager = nodeManager
    this.sshExecutor = new SSHExecutor()
    this.remoteSyncInterval = null
    ensureDataDir()
    this.loadJobsFromDisk()
    this.resumeInFlightJobs()
    this.startRemoteSyncLoop()
  }

  async getAllJobs() {
    return Array.from(this.jobs.values()).map((job) => this.withDerivedFields(job))
  }

  async getJob(id) {
    const job = this.jobs.get(id) || null
    return this.withDerivedFields(job)
  }

  async addJob(job) {
    const initializedJob = {
      ...job,
      logs: job.logs || '',
      outputPath: job.outputPath || null,
      finalOutputPath: job.finalOutputPath || null,
      type: job.type || (job.rapidRestore ? 'rapid_restore' : 'standard'),
      rapidRestore: job.rapidRestore ?? job.type === 'rapid_restore',
      status: job.status || 'pending',
      numParts: job.numParts || 0,
      sourcePath: job.sourcePath || job.manualPath || job.batchCsvPath || null,
      batchCsvPath: job.batchCsvPath || null,
      batchResults: job.batchResults || [],
      emailOptIn: Boolean(job.emailOptIn && job.emailAddress),
      emailAddress: job.emailOptIn && job.emailAddress ? job.emailAddress : null,
      progress: job.progress ?? 0,
      error: job.error || null,
      createdAt: job.createdAt || new Date().toISOString(),
      updatedAt: job.updatedAt || new Date().toISOString(),
    }
    this.jobs.set(initializedJob.id, initializedJob)
    this.persistJobs()
    jobEventBus.emitJobCreated(initializedJob)
    return this.withDerivedFields(initializedJob)
  }

  async updateJob(id, updates) {
    const job = this.jobs.get(id)
    if (!job) {
      throw new Error('Job not found')
    }
    const updated = {
      ...job,
      ...updates,
      updatedAt: new Date().toISOString(),
    }
    this.jobs.set(id, updated)
    this.persistJobs()
    jobEventBus.emitJobUpdated(updated)
    this.maybeSendStatusEmail(job, updated).catch((error) => {
      console.error(`[JobManager] Email notification failed for job ${id}:`, error.message)
    })
    return this.withDerivedFields(updated)
  }

  async cancelJob(id) {
    const job = this.jobs.get(id)
    if (!job) {
      throw new Error('Job not found')
    }

    if (job.type === 'rapid_restore' || job.rapidRestore) {
      const { rapidRestoreManager } = await import('./rapidRestoreManager.js')
      await rapidRestoreManager.cancel(job.id)
      return
    }

    await this.cancelRemoteIfNeeded(job)

    await this.updateJob(id, {
      status: 'cancelled',
      progress: 0,
    })
  }

  async cancelRemoteIfNeeded(job) {
    if (!job.nodeId || !job.remoteJobId) {
      return
    }

    try {
      const node = this.nodeManager.getNodeWithPassword(job.nodeId)
      if (!node) {
        console.warn(`[JobManager] cancelRemoteIfNeeded: node ${job.nodeId} not found`)
        return
      }

      if (node.connectionType && node.connectionType !== 'http') {
        console.warn(`[JobManager] cancelRemoteIfNeeded: unsupported connection type ${node.connectionType} for job ${job.id}`)
        return
      }

      const { RemoteAPIClient } = await import('./remoteAPIClient.js')
      const apiClient = new RemoteAPIClient(node)
      await apiClient.cancelJob(job.remoteJobId)
    } catch (error) {
      console.error(`[JobManager] Failed to cancel remote job ${job.remoteJobId}:`, error.message)
    }
  }

  async deleteJob(id) {
    const job = this.jobs.get(id)
    if (!job) {
      throw new Error('Job not found')
    }
    this.jobs.delete(id)
    partManager.deletePartsForJob(id)
    this.persistJobs()
    jobEventBus.emitJobDeleted(job)
  }

  withDerivedFields(job) {
    if (!job) return null
    if (!job.outputPath && job.logs) {
      const outputPath = this.extractFinalOutputPath(job.logs)
      if (outputPath) {
        const updated = { ...job, outputPath }
        this.jobs.set(job.id, updated)
        this.persistJobs()
        jobEventBus.emitJobUpdated(updated)
        return updated
      }
    }
    return job
  }

  async executeJob(jobId) {
    const job = await this.getJob(jobId)
    if (!job) {
      throw new Error('Job not found')
    }
    if (job.type === 'rapid_restore' || job.rapidRestore) {
      console.warn(`[JobManager] executeJob called for Rapid Restore job ${jobId}, skipping`)
      return
    }
    try {
      if (job.type === 'batch_csv') {
        await this.executeBatchJob(jobId)
        return
      }
      // Update job status to running
      await this.updateJob(jobId, { status: 'running', progress: 0 })

      // Get node for execution
      const node = this.nodeManager.getNodeWithPassword(job.nodeId)
      if (!node) {
        throw new Error('Node not found')
      }

      // Use HTTP API if connection type is HTTP, otherwise use SSH
      if (node.connectionType === 'http' || !node.connectionType) {
        // Use HTTP API client
        const { RemoteAPIClient } = await import('./remoteAPIClient.js')
        const apiClient = new RemoteAPIClient(node)
        
        // Create job on remote node
        const remoteJob = await apiClient.createJob({
          inputMethod: job.inputMethod,
          youtubeUrl: job.youtubeUrl,
          manualPath: job.manualPath,
          unetFlag: job.unetFlag,
          faceRestoreFlag: job.faceRestoreFlag,
          upscaleFlag: job.upscaleFlag,
          upscaleValue: job.upscaleValue,
          claheFlag: job.claheFlag,
          qualityMode: job.qualityMode || 'quality',
          type: job.type,
          batchCsvPath: job.batchCsvPath,
        })

        await this.updateJob(jobId, { remoteJobId: remoteJob.id })
        
        // Poll for job status
        await this.pollRemoteJobStatus(jobId, node, remoteJob.id)
      } else {
        // Use SSH executor
        const command = this.buildPipelineCommand(job)
        const result = await this.sshExecutor.executeCommand(node, command, (progress) => {
          this.updateJob(jobId, { progress }).catch(console.error)
        })
        
        // Update job status to completed
        const logText = result?.stdout || ''
        const updates = {
          status: 'completed',
          progress: 100,
          logs: logText,
        }
        const outputPath = this.extractFinalOutputPath(logText)
        if (outputPath) {
          updates.outputPath = outputPath
        }
        await this.updateJob(jobId, updates)
      }
    } catch (error) {
      console.error(`[JobManager] Job ${jobId} failed:`, {
        message: error.message,
        stack: error.stack,
        code: error.code,
      })
      await this.updateJob(jobId, {
        status: 'failed',
        error: error.message,
        errorDetails: {
          code: error.code,
          level: error.level,
          timestamp: new Date().toISOString(),
        },
      })
    }
  }

  async pollRemoteJobStatus(localJobId, node, remoteJobId) {
    const { RemoteAPIClient } = await import('./remoteAPIClient.js')
    const apiClient = new RemoteAPIClient(node)
    
    const maxAttempts = 3600 // 1 hour with 1 second intervals
    let attempts = 0
    
    while (attempts < maxAttempts) {
      try {
        const remoteJob = await apiClient.getJob(remoteJobId)
        
        // Update local job status
        const logText = remoteJob.output || ''
        const updatePayload = {
          progress: remoteJob.progress || 0,
          status: remoteJob.status,
          error: remoteJob.error,
          logs: logText,
        }
        const batchResults = remoteJob.batch_results || remoteJob.batchResults
        if (Array.isArray(batchResults)) {
          updatePayload.batchResults = batchResults
        }
        const outputPath = this.extractFinalOutputPath(logText)
        if (outputPath) {
          updatePayload.outputPath = outputPath
        }
        await this.updateJob(localJobId, updatePayload)
        
        // Check if job is complete
        if (remoteJob.status === 'completed' || remoteJob.status === 'failed' || remoteJob.status === 'cancelled') {
          break
        }
        
        // Wait before next poll - poll more frequently for live logs
        await new Promise(resolve => setTimeout(resolve, 1000)) // Poll every 1 second for live logs
        attempts++
      } catch (error) {
        console.error(`[JobManager] Error polling remote job ${remoteJobId}:`, error.message)
        const currentJob = await this.getJob(localJobId)
        await this.updateJob(localJobId, {
          status: 'failed',
          error: `Failed to poll remote job: ${error.message}`,
          logs: (currentJob?.logs || '') + `\n[Error] Failed to poll remote job: ${error.message}\n`
        })
        break
      }
    }
  }

  async executeBatchJob(jobId) {
    const job = await this.getJob(jobId)
    if (!job) {
      throw new Error('Job not found')
    }
    if (!job.batchCsvPath) {
      throw new Error('Batch CSV path is required')
    }
    if (!job.nodeId) {
      throw new Error('Batch jobs require a node assignment')
    }

    const node = this.nodeManager.getNodeWithPassword(job.nodeId)
    if (!node) {
      throw new Error('Node not found')
    }
    if (node.connectionType && node.connectionType !== 'http') {
      throw new Error('Batch jobs are only supported on HTTP nodes')
    }

    try {
      await this.updateJob(jobId, { 
        status: 'running', 
        progress: 0, 
        batchResults: [],
        logs: 'Starting batch job...\n'
      })

      const { RemoteAPIClient } = await import('./remoteAPIClient.js')
      const apiClient = new RemoteAPIClient(node)
      
      // Test connection first
      const isConnected = await apiClient.testConnection()
      if (!isConnected) {
        throw new Error(`Cannot connect to node ${node.name} (${node.host})`)
      }

      const remoteJob = await apiClient.createJob({
        inputMethod: 'batch_csv',
        type: 'batch_csv',
        batchCsvPath: job.batchCsvPath,
        csvPath: job.batchCsvPath,
        batch_csv_path: job.batchCsvPath, // Also include snake_case version
        unetFlag: job.unetFlag || false,
        faceRestoreFlag: job.faceRestoreFlag || false,
        upscaleFlag: job.upscaleFlag || false,
        upscaleValue: job.upscaleValue || 2.0,
        claheFlag: job.claheFlag || false,
        qualityMode: job.qualityMode || 'quality',
      })

      await this.updateJob(jobId, { 
        remoteJobId: remoteJob.id,
        logs: `Batch job created on remote node. Job ID: ${remoteJob.id}\n`
      })
      
      await this.pollRemoteJobStatus(jobId, node, remoteJob.id)
    } catch (error) {
      console.error(`[JobManager] Error executing batch job ${jobId}:`, error)
      await this.updateJob(jobId, {
        status: 'failed',
        error: error.message,
        logs: (job.logs || '') + `\n[Error] ${error.message}\n`
      })
      throw error
    }
  }

  buildPipelineCommand(job) {
    // Use wrapper script that handles both YouTube URLs and manual paths
    const parts = ['python', 'pipeline_wrapper.py']

    // Input path or URL (wrapper will determine if it's YouTube or manual)
    if (job.inputMethod === 'youtube') {
      parts.push(`"${job.youtubeUrl}"`)
    } else {
      parts.push(job.manualPath)
    }

    // Flags
    parts.push(job.unetFlag ? 'true' : 'false')
    parts.push(job.faceRestoreFlag ? 'true' : 'false')
    parts.push(job.upscaleFlag ? 'true' : 'false')
    parts.push(job.upscaleValue.toString())
    parts.push(job.claheFlag ? 'true' : 'false')
    
    // Quality mode (quality or fast)
    parts.push(job.qualityMode || 'quality')

    return parts.join(' ')
  }

  loadJobsFromDisk() {
    const persistedJobs = readJsonFile(storagePaths.jobs, [])
    if (Array.isArray(persistedJobs)) {
      persistedJobs.forEach((job) => {
        if (job?.id) {
          this.jobs.set(job.id, {
            ...job,
            logs: job.logs || '',
            outputPath: job.outputPath || null,
          })
        }
      })
    }
  }

  persistJobs() {
    writeJsonFile(storagePaths.jobs, Array.from(this.jobs.values()))
  }

  extractFinalOutputPath(logText) {
    if (!logText) {
      return null
    }

    const lines = logText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)

    for (let i = lines.length - 1; i >= 0; i--) {
      const match = lines[i].match(/final\s+video\s+at:\s*(.+)$/i)
      if (match && match[1]) {
        return match[1].trim()
      }
    }

    return null
  }

  async maybeSendStatusEmail(previousJob, updatedJob) {
    if (!updatedJob?.emailOptIn || !updatedJob.emailAddress) {
      return
    }

    const terminalStatuses = new Set(['completed', 'failed', 'cancelled'])
    if (!terminalStatuses.has(updatedJob.status)) {
      return
    }

    if (previousJob && previousJob.status === updatedJob.status) {
      return
    }

    if (!isEmailEnabled()) {
      logEmail({
        jobId: updatedJob.id,
        status: updatedJob.status,
        result: 'skipped',
        reason: 'email transport disabled',
      })
      return
    }

    const subject = `[Rapid Restore] Job ${updatedJob.id} ${updatedJob.status}`
    const lines = [
      `Job ID: ${updatedJob.id}`,
      `Type: ${updatedJob.type}`,
      `Node: ${updatedJob.nodeName || updatedJob.nodeId || 'N/A'}`,
      `Status: ${updatedJob.status}`,
    ]

    if (updatedJob.batchCsvPath) {
      lines.push(`Batch CSV: ${updatedJob.batchCsvPath}`)
    }
    if (updatedJob.outputPath) {
      lines.push(`Output: ${updatedJob.outputPath}`)
    }
    if (updatedJob.error) {
      lines.push(`Error: ${updatedJob.error}`)
    }

    try {
      await sendJobEmail({
        to: updatedJob.emailAddress,
        subject,
        text: lines.join('\n'),
      })
      logEmail({
        jobId: updatedJob.id,
        status: updatedJob.status,
        result: 'sent',
        to: updatedJob.emailAddress,
      })
    } catch (error) {
      logEmail({
        jobId: updatedJob.id,
        status: updatedJob.status,
        result: 'failed',
        to: updatedJob.emailAddress,
        error: error.message,
      })
      throw error
    }
  }

  startRemoteSyncLoop() {
    if (this.remoteSyncInterval) {
      clearInterval(this.remoteSyncInterval)
    }
    this.remoteSyncInterval = setInterval(() => {
      this.refreshActiveRemoteJobs().catch((error) => {
        console.error('[JobManager] Failed to refresh active remote jobs:', error)
      })
    }, REMOTE_SYNC_INTERVAL_MS)
  }

  getActiveRemoteJobs(force = false) {
    const now = Date.now()
    const jobsToSync = []
    this.jobs.forEach((job) => {
      if (!job) return
      if (job.type === 'rapid_restore' || job.rapidRestore) return
      if (!job.remoteJobId || !job.nodeId) return
      if (!ACTIVE_REMOTE_STATUSES.has(job.status)) return
      if (!force) {
        const updatedAt = job.updatedAt ? new Date(job.updatedAt).getTime() : 0
        if (updatedAt && now - updatedAt <= REMOTE_STALE_THRESHOLD_MS) {
          return
        }
      }
      jobsToSync.push(job)
    })
    return jobsToSync
  }

  async refreshActiveRemoteJobs() {
    const jobsToSync = this.getActiveRemoteJobs(false)
    for (const job of jobsToSync) {
      await this.syncJobFromRemote(job.id).catch((error) => {
        console.error(`[JobManager] Failed to sync job ${job.id}:`, error.message)
      })
    }
  }

  async resumeInFlightJobs() {
    const jobsToResume = this.getActiveRemoteJobs(true)
    for (const job of jobsToResume) {
      let updatedJob = job
      try {
        updatedJob = await this.syncJobFromRemote(job.id)
      } catch (error) {
        console.error(`[JobManager] Failed to resume job ${job.id}:`, error.message)
        continue
      }

      if (!updatedJob?.remoteJobId || !updatedJob.nodeId) {
        continue
      }
      if (!ACTIVE_REMOTE_STATUSES.has(updatedJob.status)) {
        continue
      }

      const node = this.nodeManager.getNodeWithPassword(updatedJob.nodeId)
      if (!node) {
        continue
      }

      this.pollRemoteJobStatus(updatedJob.id, node, updatedJob.remoteJobId).catch((error) => {
        console.error(`[JobManager] Failed to resume polling for job ${updatedJob.id}:`, error.message)
      })
    }
  }

  async syncJobFromRemote(jobId) {
    const job = await this.getJob(jobId)
    if (!job) {
      throw new Error('Job not found')
    }
    if (job.type === 'rapid_restore' || job.rapidRestore) {
      throw new Error('Sync is not supported for Rapid Restore jobs')
    }
    if (!job.remoteJobId || !job.nodeId) {
      throw new Error('Job is not linked to a remote node')
    }

    const node = this.nodeManager.getNodeWithPassword(job.nodeId)
    if (!node) {
      throw new Error('Node not found')
    }
    if (node.connectionType && node.connectionType !== 'http') {
      throw new Error('Sync is only supported for HTTP nodes')
    }

    const { RemoteAPIClient } = await import('./remoteAPIClient.js')
    const apiClient = new RemoteAPIClient(node)
    const remoteJob = await apiClient.getJob(job.remoteJobId)

    const logText = remoteJob.output || ''
    const updatePayload = {
      progress: remoteJob.progress ?? job.progress ?? 0,
      status: remoteJob.status || job.status,
      error: remoteJob.error ?? null,
      logs: logText || job.logs || '',
    }

    const remoteOutputPath = remoteJob.output_path || remoteJob.outputPath
    if (remoteOutputPath) {
      updatePayload.outputPath = remoteOutputPath
    } else {
      const derivedOutput = this.extractFinalOutputPath(logText)
      if (derivedOutput) {
        updatePayload.outputPath = derivedOutput
      }
    }

    const batchResults = remoteJob.batch_results || remoteJob.batchResults
    if (Array.isArray(batchResults)) {
      updatePayload.batchResults = batchResults
    }

    const updatedJob = await this.updateJob(jobId, updatePayload)
    return updatedJob
  }
}

const ACTIVE_REMOTE_STATUSES = new Set(['pending', 'queued', 'uploading', 'dispatching', 'running'])
const REMOTE_SYNC_INTERVAL_MS = 30000
const REMOTE_STALE_THRESHOLD_MS = 60000

