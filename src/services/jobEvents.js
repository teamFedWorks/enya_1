class JobEventStream {
  constructor() {
    this.baseUrl = this.resolveBaseUrl()
    this.ws = null
    this.status = 'disconnected'
    this.listeners = new Map()
    this.statusListeners = new Set()
    this.reconnectDelay = 5000
    this.shouldReconnect = false
  }

  resolveBaseUrl() {
    if (typeof window === 'undefined') return ''
    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws'
    return `${protocol}://${window.location.host}/ws`
  }

  connect() {
    if (this.ws || typeof window === 'undefined') {
      return
    }
    this.shouldReconnect = true
    try {
      this.ws = new WebSocket(this.baseUrl)
      this.setStatus('connecting')

      this.ws.addEventListener('open', () => {
        this.setStatus('connected')
      })

      this.ws.addEventListener('message', (event) => {
        this.handleMessage(event.data)
      })

      this.ws.addEventListener('close', () => {
        this.setStatus('disconnected')
        this.ws = null
        if (this.shouldReconnect) {
          setTimeout(() => this.connect(), this.reconnectDelay)
        }
      })

      this.ws.addEventListener('error', (err) => {
        console.warn('[JobEvents] WebSocket error', err)
        this.setStatus('error')
      })
    } catch (error) {
      console.error('[JobEvents] Failed to create WebSocket:', error)
      this.setStatus('error')
    }
  }

  disconnect() {
    this.shouldReconnect = false
    if (this.ws) {
      this.ws.close()
      this.ws = null
    }
  }

  setStatus(nextStatus) {
    if (this.status === nextStatus) return
    this.status = nextStatus
    this.statusListeners.forEach((listener) => listener(this.status))
  }

  onStatusChange(listener) {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  on(eventName, handler) {
    if (!this.listeners.has(eventName)) {
      this.listeners.set(eventName, new Set())
    }
    const handlers = this.listeners.get(eventName)
    handlers.add(handler)
    return () => {
      handlers.delete(handler)
      if (handlers.size === 0) {
        this.listeners.delete(eventName)
      }
    }
  }

  emit(eventName, payload) {
    if (!this.listeners.has(eventName)) return
    this.listeners.get(eventName).forEach((handler) => {
      try {
        handler(payload)
      } catch (error) {
        console.error('[JobEvents] Listener error:', error)
      }
    })
  }

  handleMessage(raw) {
    try {
      const parsed = JSON.parse(raw)
      if (!parsed || !parsed.type) {
        console.warn('[JobEvents] Unknown payload', parsed)
        return
      }
      this.emit(parsed.type, parsed.payload || {})
    } catch (error) {
      console.error('[JobEvents] Failed to parse message:', error)
    }
  }
}

const jobEventStream = new JobEventStream()

export default jobEventStream

