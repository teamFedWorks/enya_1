import { v4 as uuidv4 } from 'uuid'
import { readJsonFile, storagePaths, writeJsonFile } from './storage.js'
import { jobEventBus } from './jobEventBus.js'

class PartManager {
  constructor() {
    this.parts = new Map()
    this.loadParts()
  }

  loadParts() {
    const saved = readJsonFile(storagePaths.parts, [])
    if (Array.isArray(saved)) {
      saved.forEach((part) => {
        if (part?.id) {
          this.parts.set(part.id, part)
        }
      })
    }
  }

  persist() {
    writeJsonFile(storagePaths.parts, Array.from(this.parts.values()))
  }

  getPartsByJob(jobId) {
    return Array.from(this.parts.values()).filter((part) => part.jobId === jobId)
  }

  getAllParts() {
    return Array.from(this.parts.values())
  }

  createParts(jobId, definitions = []) {
    const created = definitions.map((definition, index) => {
      const part = {
        id: uuidv4(),
        jobId,
        index: definition.index ?? index + 1,
        nodeId: definition.nodeId || null,
        nodeName: definition.nodeName || null,
        workerName: definition.workerName || null,
        status: definition.status || 'pending',
        progress: definition.progress ?? 0,
        inputPath: definition.inputPath || null,
        outputPath: definition.outputPath || null,
        logs: definition.logs || '',
        remoteJobId: definition.remoteJobId || null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }
      this.parts.set(part.id, part)
      return part
    })

    if (created.length) {
      this.persist()
      jobEventBus.emitPartsCreated(jobId, created)
    }

    return created
  }

  updatePart(partId, updates) {
    const existing = this.parts.get(partId)
    if (!existing) {
      throw new Error('Part not found')
    }

    const updated = {
      ...existing,
      ...updates,
      updatedAt: new Date().toISOString(),
    }
    this.parts.set(partId, updated)
    this.persist()

    jobEventBus.emitPartProgress(updated.jobId, updated)
    if (updated.status === 'completed') {
      jobEventBus.emitPartCompleted(updated.jobId, updated)
    }
    return updated
  }

  deletePartsForJob(jobId) {
    let changed = false
    for (const [id, part] of this.parts.entries()) {
      if (part.jobId === jobId) {
        this.parts.delete(id)
        changed = true
      }
    }

    if (changed) {
      this.persist()
    }
  }
}

export const partManager = new PartManager()

