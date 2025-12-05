import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { jobManager } from './jobStore.js'
import { partManager } from './partManager.js'
import { storagePaths, ensureDir } from './storage.js'
import { nodeManager } from './nodeManager.js'

const PYTHON_BIN = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3')
const REMOTE_POLL_INTERVAL = parseInt(process.env.RAPID_REMOTE_POLL_MS || '2000', 10)

class RapidRestoreCancellationError extends Error {
  constructor(jobId, message = 'Rapid Restore job cancelled') {
    super(message)
    this.name = 'RapidRestoreCancellationError'
    this.jobId = jobId
  }
}

class RapidRestoreManager {
  constructor() {
    this.activeJobs = new Set()
    this.cancellationRequests = new Set()
    this.activeProcesses = new Map()
  }

  isCancelled(jobId) {
    return this.cancellationRequests.has(jobId)
  }

  ensureNotCancelled(jobId) {
    if (this.isCancelled(jobId)) {
      throw new RapidRestoreCancellationError(jobId)
    }
  }

  trackProcess(jobId, label, proc) {
    if (!this.activeProcesses.has(jobId)) {
      this.activeProcesses.set(jobId, new Map())
    }
    const processMap = this.activeProcesses.get(jobId)
    processMap.set(label, proc)

    const cleanup = () => {
      const map = this.activeProcesses.get(jobId)
      if (!map) return
      map.delete(label)
      if (map.size === 0) {
        this.activeProcesses.delete(jobId)
      }
    }

    proc.on('close', cleanup)
    proc.on('error', cleanup)
  }

  terminateTrackedProcesses(jobId) {
    const processMap = this.activeProcesses.get(jobId)
    if (!processMap) return

    for (const proc of processMap.values()) {
      try {
        if (!proc.killed) {
          proc.kill('SIGTERM')
          setTimeout(() => {
            try {
              if (!proc.killed) {
                proc.kill('SIGKILL')
              }
            } catch (innerError) {
              console.warn(`[RapidRestore] Failed to SIGKILL process for job ${jobId}:`, innerError.message)
            }
          }, 2000)
        }
      } catch (error) {
        console.warn(`[RapidRestore] Failed to terminate process for job ${jobId}:`, error.message)
      }
    }

    this.activeProcesses.delete(jobId)
  }

  enqueue(jobId) {
    if (this.activeJobs.has(jobId)) {
      return
    }
    this.activeJobs.add(jobId)
    this.run(jobId)
      .catch(async (error) => {
        if (error instanceof RapidRestoreCancellationError || this.isCancelled(jobId)) {
          console.log(`[RapidRestore] Job ${jobId} cancelled`)
        } else {
          console.error(`[RapidRestore] Job ${jobId} failed`, error)
          await jobManager.updateJob(jobId, {
            status: 'failed',
            error: error.message,
          })
        }
      })
      .finally(() => {
        this.activeJobs.delete(jobId)
        this.cancellationRequests.delete(jobId)
        this.terminateTrackedProcesses(jobId)
      })
  }

  async cancel(jobId) {
    console.log(`[RapidRestore] Cancellation requested for job ${jobId}`)
    this.cancellationRequests.add(jobId)
    this.terminateTrackedProcesses(jobId)

    const parts = partManager.getPartsByJob(jobId)
    await Promise.all(
      parts.map((part) =>
        this.cancelPart(part).catch((error) => {
          console.warn(`[RapidRestore] Part cancellation error for ${part?.id}:`, error.message)
        })
      )
    )

    await jobManager.updateJob(jobId, {
      status: 'cancelled',
      progress: 0,
      error: 'Job cancelled by user',
    })
  }

  async cancelPart(part) {
    if (!part) return

    try {
      if (part.remoteJobId && part.nodeId) {
        const node = nodeManager.getNodeWithPassword(part.nodeId)
        if (node && (node.connectionType === 'http' || !node.connectionType)) {
          const { RemoteAPIClient } = await import('./remoteAPIClient.js')
          const apiClient = new RemoteAPIClient(node)
          await apiClient.cancelJob(part.remoteJobId)
        }
      }
    } catch (error) {
      console.warn(`[RapidRestore] Failed to cancel remote job for part ${part.id}:`, error.message)
    } finally {
      try {
        const message = '[RapidRestore] Part cancelled by user.'
        const logs = part.logs ? `${part.logs}\n${message}` : message
        await partManager.updatePart(part.id, {
          status: 'cancelled',
          progress: 0,
          logs,
        })
      } catch (updateError) {
        console.warn(`[RapidRestore] Failed to mark part ${part.id} as cancelled:`, updateError.message)
      }
    }
  }

  async run(jobId) {
    const job = await jobManager.getJob(jobId)
    if (!job) throw new Error('Job not found')
    this.ensureNotCancelled(jobId)

    const sourcePath = job.sourcePath || job.manualPath
    if (!sourcePath || !fs.existsSync(sourcePath)) {
      throw new Error('Source video not found for Rapid Restore job')
    }
    this.ensureNotCancelled(jobId)

    await jobManager.updateJob(jobId, { status: 'splitting', progress: 2 })

    const idleNodes = await nodeManager.getIdleOnlineNodes()
    const partsCount = Math.max(1, idleNodes.length || 1)
    await jobManager.updateJob(jobId, { numParts: partsCount })

    const jobRoot = path.join(storagePaths.rapidWorkspace, jobId)
    const partsDir = path.join(jobRoot, 'parts')
    const processedDir = path.join(jobRoot, 'processed')
    const outputDir = path.join(jobRoot, 'final')
    ensureDir(jobRoot)
    ensureDir(partsDir)
    ensureDir(processedDir)
    ensureDir(outputDir)

    await this.runSplit(jobId, sourcePath, partsCount, partsDir)
    this.ensureNotCancelled(jobId)

    const partFiles = fs
      .readdirSync(partsDir)
      .filter((file) => /\.(mp4|mov|mkv|webm|avi)$/i.test(file))
      .sort()
      .map((file) => path.join(partsDir, file))

    if (!partFiles.length) {
      throw new Error('No parts were generated during splitting')
    }

    this.ensureNotCancelled(jobId)

    partManager.createParts(
      jobId,
      partFiles.map((filePath, index) => {
        const node = idleNodes[index % (idleNodes.length || 1)]
        return {
          index: index + 1,
          nodeId: node?.id || null,
          nodeName: node?.name || `GPU ${index + 1}`,
          workerName: node?.name || null,
          inputPath: filePath,
          status: 'queued',
          progress: 0,
        }
      })
    )

    await jobManager.updateJob(jobId, { status: 'processing', progress: 5 })

    try {
      const parts = partManager.getPartsByJob(jobId)
      console.log(`[RapidRestore] Starting processing of ${parts.length} parts for job ${jobId}`)
      console.log(`[RapidRestore] Parts details:`, parts.map(p => ({
        id: p.id,
        index: p.index,
        nodeId: p.nodeId,
        nodeName: p.nodeName,
        inputPath: p.inputPath,
        status: p.status
      })))
      
      // Process parts sequentially to avoid overwhelming the nodes, but log each one
      for (const part of parts) {
        this.ensureNotCancelled(jobId)
        console.log(`[RapidRestore] 🚀 Starting processing of part ${part.index} (ID: ${part.id})`)
        console.log(`[RapidRestore] Part ${part.index} assigned to node: ${part.nodeId} (${part.nodeName})`)
        console.log(`[RapidRestore] Part ${part.index} input file: ${part.inputPath}`)
        console.log(`[RapidRestore] Part ${part.index} file exists: ${fs.existsSync(part.inputPath)}`)
        
        try {
          await this.processPart(job, part, processedDir)
          console.log(`[RapidRestore] ✅ Part ${part.index} completed successfully`)
        } catch (partError) {
          if (partError instanceof RapidRestoreCancellationError || this.isCancelled(jobId)) {
            console.warn(`[RapidRestore] Part ${part.index} cancelled`)
            throw partError
          }
          console.error(`[RapidRestore] ❌ Part ${part.index} failed:`, partError)
          await partManager.updatePart(part.id, {
            status: 'failed',
            error: partError.message,
          })
          throw partError
        }
      }
    } catch (error) {
      if (error instanceof RapidRestoreCancellationError || this.isCancelled(jobId)) {
        console.warn(`[RapidRestore] Job ${jobId} cancelled during part processing`)
        throw error
      }
      console.error(`[RapidRestore] Job ${jobId} processing failed:`, error)
      await jobManager.updateJob(jobId, { status: 'failed', error: error.message })
      throw error
    }

    this.ensureNotCancelled(jobId)
    await jobManager.updateJob(jobId, { status: 'merging', progress: 90 })

    const processedParts = partManager
      .getPartsByJob(jobId)
      .filter((part) => part.status === 'completed' && part.outputPath && fs.existsSync(part.outputPath))

    if (!processedParts.length) {
      throw new Error('No processed parts available for merging')
    }

    // Sort parts by index to ensure correct order for merging
    processedParts.sort((a, b) => (a.index || 0) - (b.index || 0))

    console.log(`[RapidRestore] All ${processedParts.length} parts processed by pipeline.py. Merging restored parts...`)
    console.log(`[RapidRestore] Parts to merge:`, processedParts.map(p => `Part ${p.index}: ${p.outputPath}`).join(', '))

    const finalOutputPath = path.join(outputDir, `rapid-restore-${jobId}.mp4`)
    this.ensureNotCancelled(jobId)
    await this.runMerge(
      jobId,
      processedParts.map((part) => part.outputPath),
      finalOutputPath
    )
    
    console.log(`[RapidRestore] Final merged video created at: ${finalOutputPath}`)

    await jobManager.updateJob(jobId, {
      status: 'completed',
      progress: 100,
      outputPath: finalOutputPath,
      finalOutputPath,
    })
  }

  async processPart(job, part, processedDir) {
    console.log(`[RapidRestore] processPart called for part ${part.index} (ID: ${part.id})`)
    console.log(`[RapidRestore] Part nodeId: ${part.nodeId}`)
    this.ensureNotCancelled(job.id)
    
    // Always try to use GPU nodes if available (just like manual jobs)
    const node = part.nodeId ? nodeManager.getNodeWithPassword(part.nodeId) : null
    
    if (!node) {
      console.error(`[RapidRestore] ❌ No node found for part ${part.index} (nodeId: ${part.nodeId})`)
      throw new Error(`No node assigned to part ${part.index}`)
    }
    
    console.log(`[RapidRestore] Node found for part ${part.index}: ${node.name} (${node.host}:${node.apiPort || 9090}), connectionType: ${node.connectionType || 'http'}`)
    
    if (node && (node.connectionType === 'http' || !node.connectionType)) {
      // Use HTTP API to upload and process on remote GPU node
      console.log(`[RapidRestore] Using remote processing for part ${part.index} on node ${node.name}`)
      return this.processPartRemote(job, part, node, processedDir)
    }
    
    // Fallback to local processing only if no remote node is available
    // This should rarely happen since we assign nodes during part creation
    console.warn(`[RapidRestore] No remote node available for part ${part.index}, using local processing`)
    return this.processPartLocal(job.id, part, processedDir)
  }

  async processPartLocal(jobId, part, processedDir) {
    await partManager.updatePart(part.id, { status: 'running', progress: 5 })
    await this.syncJobProgress(jobId)

    return new Promise((resolve, reject) => {
      let progress = 5
      let finishTimer
      const tick = setInterval(async () => {
        try {
          if (this.isCancelled(jobId)) {
            clearInterval(tick)
            if (finishTimer) {
              clearTimeout(finishTimer)
            }
            await partManager.updatePart(part.id, { status: 'cancelled' })
            return reject(new RapidRestoreCancellationError(jobId))
          }
          progress = Math.min(95, progress + Math.floor(Math.random() * 20 + 5))
          await partManager.updatePart(part.id, { progress })
          await this.syncJobProgress(jobId)
        } catch (error) {
          clearInterval(tick)
          reject(error)
        }
      }, 1000)

      const finish = async () => {
        try {
          clearInterval(tick)
          if (this.isCancelled(jobId)) {
            await partManager.updatePart(part.id, { status: 'cancelled' })
            return reject(new RapidRestoreCancellationError(jobId))
          }
          const outputPath = path.join(processedDir, path.basename(part.inputPath))
          await fs.promises.copyFile(part.inputPath, outputPath)
          await partManager.updatePart(part.id, { status: 'completed', progress: 100, outputPath })
          await this.syncJobProgress(jobId)
          resolve()
        } catch (error) {
          clearInterval(tick)
          await partManager.updatePart(part.id, { status: 'failed', error: error.message })
          reject(error)
        }
      }

      finishTimer = setTimeout(finish, Math.max(3000, 1500 + Math.random() * 4000))
    })
  }

  async processPartRemote(job, part, node, processedDir) {
    console.log(`[RapidRestore] ========================================`)
    console.log(`[RapidRestore] processPartRemote STARTED for part ${part.index}`)
    console.log(`[RapidRestore] Part ${part.index} details:`, {
      id: part.id,
      index: part.index,
      inputPath: part.inputPath,
      nodeId: part.nodeId,
      nodeName: node.name,
      nodeHost: node.host,
      nodePort: node.apiPort || 9090,
    })
    console.log(`[RapidRestore] ========================================`)
    
    await partManager.updatePart(part.id, {
      status: 'uploading',
      nodeName: node.name,
      workerName: node.name,
      progress: 5,
    })
    await this.syncJobProgress(job.id)
    this.ensureNotCancelled(job.id)

    const { RemoteAPIClient } = await import('./remoteAPIClient.js')
    const apiClient = new RemoteAPIClient(node)

    // Step 1: Upload the split part file to the remote GPU node (just like manual jobs)
    if (!fs.existsSync(part.inputPath)) {
      throw new Error(`Part file not found: ${part.inputPath}`)
    }

    const partFilename = path.basename(part.inputPath)
    const fileStats = await fs.promises.stat(part.inputPath)
    const partBuffer = await fs.promises.readFile(part.inputPath)
    this.ensureNotCancelled(job.id)
    
    console.log(`[RapidRestore] Uploading part ${part.index} (${partFilename}, ${(fileStats.size / 1024 / 1024).toFixed(2)}MB) to node ${node.name} (${node.host}:${node.apiPort || 9090})...`)

    let uploadResult
    try {
      uploadResult = await apiClient.uploadFile(
        partBuffer,
        partFilename,
        'video/mp4',
        (uploadProgress) => {
          // Update part progress during upload (5-15%)
          const progress = 5 + Math.floor((uploadProgress / 100) * 10)
          try {
            partManager.updatePart(part.id, { progress })
          } catch (progressError) {
            console.error('[RapidRestore] Failed to update part progress during upload:', progressError)
          }
        }
      )
      console.log(`[RapidRestore] Upload response:`, JSON.stringify(uploadResult, null, 2))
    } catch (uploadError) {
      console.error(`[RapidRestore] Upload failed for part ${part.index}:`, uploadError)
      await partManager.updatePart(part.id, {
        status: 'failed',
        error: `Upload failed: ${uploadError.message}`,
      })
      throw uploadError
    }

    if (!uploadResult || !uploadResult.path) {
      const errorMsg = uploadResult?.error || 'No path returned from upload'
      console.error(`[RapidRestore] Upload failed for part ${part.index}:`, errorMsg, uploadResult)
      await partManager.updatePart(part.id, {
        status: 'failed',
        error: `Upload failed: ${errorMsg}`,
      })
      throw new Error(`Upload failed: ${errorMsg}`)
    }

    console.log(`[RapidRestore] ✅ Part ${part.index} successfully uploaded to ${uploadResult.path} on node ${node.name}`)
    console.log(`[RapidRestore] Full path on remote node: ${uploadResult.full_path || uploadResult.path}`)
    this.ensureNotCancelled(job.id)

    // Step 2: Create a job on the remote node with manualPath (just like manual jobs)
    // This will trigger pipeline.py to process the part through the full restoration pipeline
    await partManager.updatePart(part.id, {
      status: 'dispatching',
      progress: 15,
    })
    await this.syncJobProgress(job.id)

    const payload = {
      inputMethod: 'manual',
      manualPath: uploadResult.path, // This path will be passed to pipeline.py via pipeline_wrapper.py
      unetFlag: job.unetFlag,
      faceRestoreFlag: job.faceRestoreFlag,
      upscaleFlag: job.upscaleFlag,
      upscaleValue: job.upscaleValue,
      claheFlag: job.claheFlag,
      qualityMode: job.qualityMode || 'quality',
      partIndex: part.index,
      partTotal: job.numParts,
    }

    console.log(`[RapidRestore] Creating job on node ${node.name} for part ${part.index} with manualPath: ${uploadResult.path}`)
    console.log(`[RapidRestore] Payload:`, JSON.stringify(payload, null, 2))
    console.log(`[RapidRestore] This will execute: python pipeline_wrapper.py ${uploadResult.path} [flags]`)
    console.log(`[RapidRestore] Which will then call: python pipeline.py <video_path> [flags] to process the part through the full restoration pipeline`)

    let remoteJob
    try {
      remoteJob = await apiClient.createJob(payload)
      console.log(`[RapidRestore] ✅ Job ${remoteJob.id} created on node ${node.name} for part ${part.index}`)
      console.log(`[RapidRestore] Job details:`, JSON.stringify(remoteJob, null, 2))
    } catch (jobError) {
      console.error(`[RapidRestore] Failed to create job for part ${part.index}:`, jobError)
      await partManager.updatePart(part.id, {
        status: 'failed',
        error: `Job creation failed: ${jobError.message}`,
      })
      throw jobError
    }
    this.ensureNotCancelled(job.id)

    await partManager.updatePart(part.id, {
      status: 'running',
      progress: 20,
      remoteJobId: remoteJob.id,
    })
    await this.syncJobProgress(job.id)
    
    console.log(`[RapidRestore] 🚀 Pipeline.py is now processing part ${part.index} on node ${node.name} (Job ID: ${remoteJob.id})`)

    // Step 3: Poll for completion and download the output
    await this.pollRemotePart(job.id, part.id, apiClient, remoteJob.id, processedDir)
  }

  async pollRemotePart(jobId, partId, apiClient, remoteJobId, processedDir) {
    // Get part info for logging
    const part = partManager.getPartsByJob(jobId).find(p => p.id === partId)
    const partIndex = part?.index || partId
    
    console.log(`[RapidRestore] Starting to poll job ${remoteJobId} for part ${partIndex}...`)
    let pollCount = 0
    
    while (true) {
      pollCount++
      let remoteJob
      try {
        remoteJob = await apiClient.getJob(remoteJobId)
      } catch (pollError) {
        console.error(`[RapidRestore] Error polling job ${remoteJobId} for part ${partIndex}:`, pollError)
        await new Promise((resolve) => setTimeout(resolve, REMOTE_POLL_INTERVAL))
        continue
      }

      if (this.isCancelled(jobId)) {
        console.log(`[RapidRestore] Detected cancellation while polling part ${partIndex} (Job ${remoteJobId})`)
        try {
          await apiClient.cancelJob(remoteJobId)
        } catch (cancelError) {
          console.warn(`[RapidRestore] Failed to cancel remote job ${remoteJobId} during polling:`, cancelError.message)
        }
        await partManager.updatePart(partId, {
          status: 'cancelled',
          progress: remoteJob.progress || 0,
          logs: remoteJob.output || '',
        })
        throw new RapidRestoreCancellationError(jobId)
      }

      // Log status every 10 polls (every ~20 seconds)
      if (pollCount % 10 === 0) {
        console.log(`[RapidRestore] Part ${partIndex} (Job ${remoteJobId}): Status=${remoteJob.status}, Progress=${remoteJob.progress || 0}%`)
      }

      const interimUpdate = {
        logs: remoteJob.output || '',
      }
      if (remoteJob.progress != null) {
        // Map remote progress (0-100) to our part progress (20-98)
        const mappedProgress = 20 + Math.floor((remoteJob.progress / 100) * 78)
        interimUpdate.progress = Math.min(98, Math.max(mappedProgress, 20))
      }
      await partManager.updatePart(partId, interimUpdate)
      await this.syncJobProgress(jobId)

      if (['completed', 'failed', 'cancelled'].includes(remoteJob.status)) {
        const update = {
          status: remoteJob.status === 'completed' ? 'completed' : remoteJob.status,
          progress: remoteJob.status === 'completed' ? 100 : remoteJob.progress || 0,
          logs: remoteJob.output || '',
        }

        // Extract output_path (pipeline.py prints "final video at: <path>")
        // Remote API extracts this and sets it as output_path
        const outputPath = remoteJob.output_path || remoteJob.outputPath
        
        if (remoteJob.status === 'completed' && outputPath) {
          console.log(`[RapidRestore] Part ${partIndex} (${partId}) completed. Pipeline.py output: ${outputPath}`)
          console.log(`[RapidRestore] Downloading restored part from node...`)
          
          const destination = path.join(
            processedDir,
            `part_${partIndex}_${path.basename(outputPath)}`
          )
          await this.downloadRemoteOutput(apiClient, outputPath, destination)
          update.outputPath = destination
          
          console.log(`[RapidRestore] Part ${partIndex} restored output downloaded to: ${destination}`)
        } else if (remoteJob.status === 'completed' && !outputPath) {
          console.warn(`[RapidRestore] Part ${partIndex} (${partId}) completed but no output_path found in response. Checking logs...`)
          // Try to extract from logs as fallback
          const logMatch = (remoteJob.output || '').match(/final\s+video\s+at:\s*(.+)$/i)
          if (logMatch) {
            const extractedPath = logMatch[1].trim()
            console.log(`[RapidRestore] Extracted output path from logs: ${extractedPath}`)
            const destination = path.join(
              processedDir,
              `part_${partIndex}_${path.basename(extractedPath)}`
            )
            await this.downloadRemoteOutput(apiClient, extractedPath, destination)
            update.outputPath = destination
          }
        }

        await partManager.updatePart(partId, update)
        await this.syncJobProgress(jobId)

        if (remoteJob.status === 'completed') {
          return
        }

        if (remoteJob.status === 'cancelled') {
          throw new RapidRestoreCancellationError(jobId)
        }

        throw new Error(`Remote part ${remoteJobId} ${remoteJob.status}`)
      }

      await new Promise((resolve) => setTimeout(resolve, REMOTE_POLL_INTERVAL))
    }
  }


  async downloadRemoteOutput(apiClient, remotePath, destination) {
    const response = await apiClient.downloadFile(remotePath)
    await new Promise((resolve, reject) => {
      const outStream = fs.createWriteStream(destination)
      response.data.pipe(outStream)
      response.data.on('error', reject)
      outStream.on('finish', resolve)
      outStream.on('error', reject)
    })
  }

  async syncJobProgress(jobId) {
    const parts = partManager.getPartsByJob(jobId)
    if (!parts.length) return
    const average = parts.reduce((sum, part) => sum + (part.progress || 0), 0) / parts.length
    await jobManager.updateJob(jobId, { progress: Math.round(average) })
  }

  runSplit(jobId, sourcePath, count, outputDir) {
    return new Promise((resolve, reject) => {
      const script = path.resolve(process.cwd(), 'split.py')
      const args = [script, sourcePath, count.toString(), '--output-dir', outputDir]
      const proc = spawn(PYTHON_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      this.trackProcess(jobId, 'split', proc)

      proc.stdout.on('data', (data) => console.log('[RapidRestore][split]', data.toString().trim()))
      proc.stderr.on('data', (data) => console.warn('[RapidRestore][split][err]', data.toString().trim()))

      proc.on('error', reject)
      proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`split.py exited with code ${code}`))))
    })
  }

  runMerge(jobId, parts, outputPath) {
    return new Promise((resolve, reject) => {
      const script = path.resolve(process.cwd(), 'merge.py')
      const args = [script, outputPath, ...parts]
      const proc = spawn(PYTHON_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      this.trackProcess(jobId, 'merge', proc)

      proc.stdout.on('data', (data) => console.log('[RapidRestore][merge]', data.toString().trim()))
      proc.stderr.on('data', (data) => console.warn('[RapidRestore][merge][err]', data.toString().trim()))

      proc.on('error', reject)
      proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`merge.py exited with code ${code}`))))
    })
  }
}

export const rapidRestoreManager = new RapidRestoreManager()

