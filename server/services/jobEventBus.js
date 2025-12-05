import { EventEmitter } from 'events'

export class JobEventBus extends EventEmitter {
  constructor() {
    super()
    this.clients = new Set()
  }

  attachWebSocketServer(wss) {
    wss.on('connection', (ws) => {
      this.clients.add(ws)
      ws.send(JSON.stringify({ type: 'connection', payload: { status: 'connected' } }))
      ws.on('close', () => {
        this.clients.delete(ws)
      })
      ws.on('error', () => {
        this.clients.delete(ws)
      })
    })
  }

  broadcast(type, payload) {
    const message = JSON.stringify({ type, payload })
    for (const ws of this.clients) {
      if (ws.readyState === 1) {
        try {
          ws.send(message)
        } catch (error) {
          console.warn('[JobEventBus] failed to send message', error)
        }
      }
    }
  }

  emitJobCreated(job) {
    this.broadcast('job.created', job)
  }

  emitJobUpdated(job) {
    this.broadcast('job.updated', job)
  }

  emitJobDeleted(job) {
    this.broadcast('job.deleted', { id: job.id })
  }

  emitJobStatus(payload) {
    this.broadcast('job.status', payload)
  }

  emitPartsCreated(jobId, parts) {
    this.broadcast('job.parts.created', { jobId, parts })
  }

  emitPartProgress(jobId, part) {
    this.broadcast('part.progress', { jobId, part })
  }

  emitPartCompleted(jobId, part) {
    this.broadcast('part.completed', { jobId, part })
  }
}

export const jobEventBus = new JobEventBus()


