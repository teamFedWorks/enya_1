import React, { useState, useEffect, useCallback, useRef } from 'react'
import { jobsAPI, nodesAPI } from '../services/api'
import jobEventStream from '../services/jobEvents'
import {
  PlayCircle,
  CheckCircle,
  XCircle,
  Clock,
  Cpu,
  HardDrive,
  Activity,
  RefreshCw,
  Trash2,
  Download,
  Share2,
  ChevronDown,
  ChevronRight,
} from 'lucide-react'
import { formatDistanceToNow } from 'date-fns'

const statusConfig = {
  pending: { icon: Clock, color: 'text-yellow-600', bg: 'bg-yellow-50', label: 'Pending' },
  running: { icon: PlayCircle, color: 'text-blue-600', bg: 'bg-blue-50', label: 'Running' },
  completed: { icon: CheckCircle, color: 'text-green-600', bg: 'bg-green-50', label: 'Completed' },
  failed: { icon: XCircle, color: 'text-red-600', bg: 'bg-red-50', label: 'Failed' },
  cancelled: { icon: XCircle, color: 'text-gray-600', bg: 'bg-gray-50', label: 'Cancelled' },
}

const jobTypeMeta = {
  rapid_restore: { label: 'Rapid Restore', className: 'bg-purple-100 text-purple-800' },
  batch_csv: { label: 'Batch Job', className: 'bg-amber-100 text-amber-800' },
}

function Dashboard() {
  const [jobs, setJobs] = useState([])
  const [nodes, setNodes] = useState([])
  const [jobParts, setJobParts] = useState({})
  const [loading, setLoading] = useState(true)
  const [selectedTab, setSelectedTab] = useState('all')
  const [selectedJobId, setSelectedJobId] = useState(null)
  const [expandedJobId, setExpandedJobId] = useState(null)
  const [wsStatus, setWsStatus] = useState('disconnected')
  const [gpuStatuses, setGpuStatuses] = useState({}) // nodeId -> gpu data
  const logsEndRef = useRef(null)
  const logsContainerRef = useRef(null)

  const sortJobsByDate = useCallback((jobList = []) => {
    return [...jobList].sort((a, b) => {
      const getTimestamp = (job) => {
        const timestamp =
          job.createdAt ||
          job.updatedAt ||
          job.created_at ||
          job.updated_at ||
          0
        return timestamp ? new Date(timestamp).getTime() : 0
      }
      return getTimestamp(b) - getTimestamp(a)
    })
  }, [])

  const fetchGpuStatuses = useCallback(async (nodesList) => {
    if (!nodesList || nodesList.length === 0) {
      return
    }
    
    try {
      const onlineHttpNodes = nodesList.filter(
        node => node && node.status === 'online' && (node.connectionType === 'http' || !node.connectionType)
      )
      
      if (onlineHttpNodes.length === 0) {
        return
      }
      
      const gpuPromises = onlineHttpNodes.map(async (node) => {
        try {
          const gpuData = await nodesAPI.getGpuStatus(node.id)
          return { nodeId: node.id, gpuData }
        } catch (error) {
          console.warn(`Failed to fetch GPU status for node ${node.id}:`, error.message || error)
          return { nodeId: node.id, gpuData: null }
        }
      })

      const results = await Promise.allSettled(gpuPromises)
      const gpuMap = {}
      results.forEach((result) => {
        if (result.status === 'fulfilled' && result.value && result.value.gpuData) {
          gpuMap[result.value.nodeId] = result.value.gpuData
        }
      })
      setGpuStatuses(gpuMap)
    } catch (error) {
      console.error('Error in fetchGpuStatuses:', error)
    }
  }, [])

  const fetchJobParts = useCallback(async (jobId) => {
    try {
      const response = await jobsAPI.getParts(jobId)
      setJobParts((prev) => ({
        ...prev,
        [jobId]: response.data || [],
      }))
    } catch (error) {
      console.warn('Unable to fetch job parts:', error)
      setJobParts((prev) => ({
        ...prev,
        [jobId]: prev[jobId] || [],
      }))
    }
  }, [])

  const fetchData = useCallback(async () => {
    try {
      const [jobsRes, nodesRes] = await Promise.all([
        jobsAPI.getAll().catch(err => {
          console.error('Error fetching jobs:', err)
          return { data: [] }
        }),
        nodesAPI.getAll().catch(err => {
          console.error('Error fetching nodes:', err)
          return { data: [] }
        }),
      ])
      const sortedJobs = sortJobsByDate(jobsRes.data || [])
      setJobs(sortedJobs)
      const nodesData = nodesRes.data || []
      setNodes(nodesData)
      
      setSelectedJobId((currentId) => {
        if (sortedJobs.length === 0) {
          return null
        }
        const stillExists = sortedJobs.find(job => job.id === currentId)
        return stillExists ? currentId : sortedJobs[0].id
      })
    } catch (error) {
      console.error('Error fetching data:', error)
      setLoading(false)
    } finally {
      setLoading(false)
    }
  }, [sortJobsByDate])

  // Helper functions (defined before use)
  const isRapidRestoreJob = (job) =>
    job?.type === 'rapid_restore' ||
    job?.mode === 'rapid_restore' ||
    job?.rapidRestore === true

  const isBatchJob = (job) => job?.type === 'batch_csv'

  useEffect(() => {
    fetchData()
    
    // Poll every 1 second for live updates (especially for running jobs)
    const interval = setInterval(() => {
      fetchData()
    }, 1000) // Poll every 1 second for live logs
    
    return () => clearInterval(interval)
  }, [fetchData])

  // Separate effect for GPU status fetching
  useEffect(() => {
    if (nodes.length === 0) return
    
    const updateGpuStatuses = async () => {
      try {
        await fetchGpuStatuses(nodes)
      } catch (err) {
        console.warn('Error fetching GPU statuses:', err)
      }
    }
    
    updateGpuStatuses()
    const gpuInterval = setInterval(updateGpuStatuses, 5000) // Update GPU status every 5 seconds
    
    return () => clearInterval(gpuInterval)
  }, [nodes, fetchGpuStatuses])

  useEffect(() => {
    if (selectedJobId) {
      const job = jobs.find((j) => j.id === selectedJobId)
      if (job && isRapidRestoreJob(job) && !jobParts[job.id]) {
        fetchJobParts(job.id)
      }
    }
  }, [selectedJobId, jobs, jobParts, fetchJobParts])

  // Poll selected job more frequently if it's running for live logs
  useEffect(() => {
    if (!selectedJobId) return
    
    const job = jobs.find((j) => j.id === selectedJobId)
    if (!job || (job.status !== 'running' && job.status !== 'pending')) {
      return
    }

    // Poll this specific job every 1 second for live logs
    const interval = setInterval(async () => {
      try {
        const response = await jobsAPI.getById(selectedJobId)
        if (response.data) {
          setJobs((prevJobs) => {
            const index = prevJobs.findIndex(j => j.id === selectedJobId)
            if (index !== -1) {
              const updated = [...prevJobs]
              // Merge logs to ensure we get the latest
              updated[index] = { 
                ...updated[index], 
                ...response.data,
                logs: response.data.logs || updated[index].logs || ''
              }
              return updated
            }
            return prevJobs
          })
        }
      } catch (error) {
        console.warn('Error fetching selected job logs:', error)
      }
    }, 1000) // Poll every 1 second for live logs

    return () => clearInterval(interval)
  }, [selectedJobId]) // Only depend on selectedJobId, check job status inside

  // Auto-scroll logs to bottom when they update
  useEffect(() => {
    if (logsContainerRef.current && selectedJobId) {
      const job = jobs.find(j => j.id === selectedJobId)
      if (job && job.logs) {
        // Use requestAnimationFrame to ensure DOM has updated, then scroll
        requestAnimationFrame(() => {
          if (logsContainerRef.current) {
            logsContainerRef.current.scrollTop = logsContainerRef.current.scrollHeight
          }
        })
      }
    }
  }, [selectedJobId, jobs])

  useEffect(() => {
    jobEventStream.connect()
    const offStatus = jobEventStream.onStatusChange(setWsStatus)

    const upsertJob = (incoming) => {
      if (!incoming?.id) return
      setJobs((prev) => {
        const exists = prev.some((job) => job.id === incoming.id)
        const merged = exists
          ? prev.map((job) => (job.id === incoming.id ? { ...job, ...incoming } : job))
          : [incoming, ...prev]
        return sortJobsByDate(merged)
      })
    }

    const removeJob = ({ id }) => {
      if (!id) return
      setJobs((prev) => prev.filter((job) => job.id !== id))
      setJobParts((prev) => {
        if (!prev[id]) return prev
        const next = { ...prev }
        delete next[id]
        return next
      })
    }

    const onPartsCreated = ({ jobId, parts = [] }) => {
      if (!jobId) return
      setJobParts((prev) => ({
        ...prev,
        [jobId]: parts,
      }))
    }

    const onPartUpdate = ({ jobId, part }) => {
      if (!jobId || !part) return
      setJobParts((prev) => {
        const existing = prev[jobId] || []
        const idx = existing.findIndex(
          (p) => p.id === part.id || p.partId === part.partId
        )
        if (idx === -1) {
          return {
            ...prev,
            [jobId]: [...existing, part],
          }
        }
        const nextParts = [...existing]
        nextParts[idx] = { ...nextParts[idx], ...part }
        return {
          ...prev,
          [jobId]: nextParts,
        }
      })
    }

    const offJobCreated = jobEventStream.on('job.created', upsertJob)
    const offJobUpdated = jobEventStream.on('job.updated', upsertJob)
    const offJobDeleted = jobEventStream.on('job.deleted', removeJob)
    const offPartsCreated = jobEventStream.on('job.parts.created', onPartsCreated)
    const offPartProgress = jobEventStream.on('part.progress', onPartUpdate)
    const offPartCompleted = jobEventStream.on('part.completed', onPartUpdate)

    return () => {
      offStatus()
      offJobCreated()
      offJobUpdated()
      offJobDeleted()
      offPartsCreated()
      offPartProgress()
      offPartCompleted()
    }
  }, [sortJobsByDate])

  const handleCancelJob = async (jobId) => {
    if (!confirm('Are you sure you want to cancel this job?')) return
    try {
      await jobsAPI.cancel(jobId)
      fetchData()
    } catch (error) {
      console.error('Error cancelling job:', error)
      alert('Failed to cancel job')
    }
  }

  const handleSyncJob = async (jobId) => {
    try {
      await jobsAPI.sync(jobId)
      fetchData()
    } catch (error) {
      console.error('Error syncing job:', error)
      alert('Failed to sync job status')
    }
  }

  const handleDeleteJob = async (jobId) => {
    if (!confirm('Are you sure you want to delete this job?')) return
    try {
      await jobsAPI.delete(jobId)
      fetchData()
    } catch (error) {
      console.error('Error deleting job:', error)
      alert('Failed to delete job')
    }
  }

  const handleDownloadJob = (job) => {
    if (!job) return
    if (isBatchJob(job)) {
      if (!job.remoteJobId) {
        alert('Batch results are not ready for download yet.')
        return
      }
      window.open(`/api/jobs/${job.id}/download`, '_blank', 'noopener,noreferrer')
      return
    }
    if (!job.outputPath) {
      alert('Output file is not ready for download yet.')
      return
    }
    window.open(`/api/jobs/${job.id}/download`, '_blank', 'noopener,noreferrer')
  }

  const handleDownloadBatchVideo = (jobId, videoPath) => {
    if (!videoPath) {
      alert('Video output not available yet.')
      return
    }
    const url = `/api/jobs/${jobId}/download?videoPath=${encodeURIComponent(videoPath)}`
    window.open(url, '_blank', 'noopener,noreferrer')
  }

  const handleShareJob = () => {
    alert('Share functionality will be available soon.')
  }

  const filteredJobs = selectedTab === 'all' 
    ? jobs 
    : jobs.filter(job => job.status === selectedTab)

  const displayedJobs = filteredJobs.slice(0, 10)
  const selectedJob = jobs.find(job => job.id === selectedJobId) || null
  const selectedJobParts = selectedJob ? jobParts[selectedJob.id] || [] : []

  const wsStatusColor = wsStatus === 'connected'
    ? 'bg-green-500'
    : wsStatus === 'connecting'
      ? 'bg-yellow-500'
      : 'bg-gray-400'

  const handleRowSelect = (jobId) => {
    setSelectedJobId(jobId)
  }

  const handleToggleExpand = (job) => {
    if (!isRapidRestoreJob(job)) return
    setExpandedJobId((current) => {
      const next = current === job.id ? null : job.id
      if (next === job.id && (!jobParts[job.id] || jobParts[job.id].length === 0)) {
        fetchJobParts(job.id)
      }
      return next
    })
  }

  const renderRapidParts = (jobId) => {
    const parts = jobParts[jobId] || []
    if (!parts.length) {
      return <p className="text-sm text-gray-500">Waiting for part information...</p>
    }

    const completed = parts.filter((p) => p.status === 'completed').length
    const overallProgress =
      parts.reduce((sum, part) => sum + (part.progress || 0), 0) /
      (parts.length || 1)

    return (
      <div>
        <div className="flex flex-wrap items-center justify-between mb-3 text-sm text-gray-600">
          <span>Parts completed: {completed}/{parts.length}</span>
          <span>Overall: {Math.round(overallProgress)}%</span>
        </div>
        <div className="space-y-3">
          {parts.map((part, index) => {
            const StatusIcon = statusConfig[part.status]?.icon || Clock
            const statusColor = statusConfig[part.status]?.color || 'text-gray-600'
            const statusBg = statusConfig[part.status]?.bg || 'bg-gray-50'
            return (
              <div
                key={part.id || `${jobId}-${index}`}
                className="border border-gray-200 rounded-lg p-3 bg-white"
              >
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center space-x-2">
                    <span className="text-sm font-medium text-gray-900">
                      Part {part.index || index + 1}
                    </span>
                    {part.nodeName && (
                      <span className="text-xs text-gray-500">{part.nodeName}</span>
                    )}
                  </div>
                  <span
                    className={`inline-flex items-center px-2 py-1 rounded-full text-xs font-medium ${statusBg} ${statusColor}`}
                  >
                    <StatusIcon className="h-3 w-3 mr-1" />
                    {statusConfig[part.status]?.label || part.status || 'Pending'}
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs text-gray-600">
                  <span>Progress: {part.progress != null ? `${Math.round(part.progress)}%` : 'N/A'}</span>
                  {part.workerName && (
                    <span className="flex items-center space-x-1">
                      <Cpu className="h-3 w-3 text-gray-400" />
                      <span>{part.workerName}</span>
                    </span>
                  )}
                </div>
                <div className="w-full bg-gray-200 rounded-full h-2 mt-2">
                  <div
                    className="bg-primary-600 h-2 rounded-full transition-all"
                    style={{ width: `${Math.min(100, part.progress || 0)}%` }}
                  />
                </div>
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  const stats = {
    total: jobs.length,
    running: jobs.filter(j => j.status === 'running').length,
    completed: jobs.filter(j => j.status === 'completed').length,
    failed: jobs.filter(j => j.status === 'failed').length,
    pending: jobs.filter(j => j.status === 'pending').length,
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <RefreshCw className="h-8 w-8 text-primary-600 animate-spin" />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">Dashboard</h1>
          <p className="text-gray-600 mt-1">Monitor jobs and nodes</p>
        </div>
        <div className="flex items-center space-x-3">
          <div className="flex items-center text-sm text-gray-600">
            <span className={`h-2 w-2 rounded-full mr-2 ${wsStatusColor}`} />
            Live updates: {wsStatus}
          </div>
          <button
            onClick={fetchData}
            className="btn-secondary flex items-center"
          >
            <RefreshCw className="h-4 w-4 mr-2" />
            Refresh
          </button>
        </div>
      </div>

      {/* Stats Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="card">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-600">Total Jobs</p>
              <p className="text-2xl font-bold text-gray-900">{stats.total}</p>
            </div>
            <Activity className="h-8 w-8 text-primary-600" />
          </div>
        </div>
        <div className="card">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-600">Running</p>
              <p className="text-2xl font-bold text-blue-600">{stats.running}</p>
            </div>
            <PlayCircle className="h-8 w-8 text-blue-600" />
          </div>
        </div>
        <div className="card">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-600">Completed</p>
              <p className="text-2xl font-bold text-green-600">{stats.completed}</p>
            </div>
            <CheckCircle className="h-8 w-8 text-green-600" />
          </div>
        </div>
        <div className="card">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-600">Failed</p>
              <p className="text-2xl font-bold text-red-600">{stats.failed}</p>
            </div>
            <XCircle className="h-8 w-8 text-red-600" />
          </div>
        </div>
      </div>

      {/* Nodes Section */}
      <div className="card">
        <h2 className="text-xl font-semibold text-gray-900 mb-4">Nodes</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {nodes.map((node) => {
            const activeJobs = node.activeJobs ?? node.jobs ?? 0
            const isOnline = node.status === 'online'
            const activityLabel = !isOnline ? 'Offline' : activeJobs > 0 ? 'Running' : 'Idle'
            const activityBadgeClass = !isOnline
              ? 'bg-red-100 text-red-800'
              : activeJobs > 0
                ? 'bg-blue-100 text-blue-800'
                : 'bg-gray-100 text-gray-700'
            
            const gpuStatus = gpuStatuses[node.id]
            const primaryGpu = gpuStatus?.gpus?.[0]

            return (
              <div
                key={node.id}
                className="border border-gray-200 rounded-lg p-4 hover:shadow-md transition-shadow"
              >
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h3 className="font-semibold text-gray-900">{node.name}</h3>
                    <p className="text-xs text-gray-500 mt-0.5">{node.host}</p>
                  </div>
                  <div className="flex items-center space-x-2">
                    <span
                      className={`px-2 py-1 rounded-full text-xs font-medium ${
                        isOnline ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'
                      }`}
                    >
                      {isOnline ? 'Online' : 'Offline'}
                    </span>
                    <span className={`px-2 py-1 rounded-full text-xs font-medium ${activityBadgeClass}`}>
                      {activityLabel}
                    </span>
                  </div>
                </div>
                <div className="space-y-2 text-sm text-gray-600">
                  <div className="flex items-center">
                    <Cpu className="h-4 w-4 mr-2" />
                    <span>{node.gpu || 'N/A'}</span>
                  </div>
                  <div className="flex items-center">
                    <HardDrive className="h-4 w-4 mr-2" />
                    <span>{activeJobs} active {activeJobs === 1 ? 'job' : 'jobs'}</span>
                  </div>
                  <div className="flex items-center">
                    <Activity className="h-4 w-4 mr-2" />
                    <span>{node.location || 'Remote'}</span>
                  </div>
                  
                  {/* GPU Status */}
                  {isOnline && primaryGpu && typeof primaryGpu.utilization_gpu === 'number' && (
                    <div className="mt-3 pt-3 border-t border-gray-200 space-y-2">
                      <div className="text-xs font-medium text-gray-700">
                        GPU {primaryGpu.index !== undefined ? primaryGpu.index : 0}: {primaryGpu.name || 'Unknown'}
                      </div>
                      
                      {/* GPU Utilization */}
                      <div>
                        <div className="flex items-center justify-between text-xs mb-1">
                          <span className="text-gray-600">GPU Usage</span>
                          <span className="font-medium">{primaryGpu.utilization_gpu}%</span>
                        </div>
                        <div className="w-full bg-gray-200 rounded-full h-2">
                          <div
                            className={`h-2 rounded-full transition-all ${
                              primaryGpu.utilization_gpu > 80 ? 'bg-green-600' :
                              primaryGpu.utilization_gpu > 50 ? 'bg-yellow-500' :
                              'bg-blue-500'
                            }`}
                            style={{ width: `${Math.min(100, primaryGpu.utilization_gpu)}%` }}
                          />
                        </div>
                      </div>
                      
                      {/* Memory Usage */}
                      {typeof primaryGpu.memory_used_mb === 'number' && typeof primaryGpu.memory_total_mb === 'number' && (
                        <div>
                          <div className="flex items-center justify-between text-xs mb-1">
                            <span className="text-gray-600">Memory</span>
                            <span className="font-medium">
                              {primaryGpu.memory_used_mb}MB / {primaryGpu.memory_total_mb}MB ({primaryGpu.memory_used_percent || 0}%)
                            </span>
                          </div>
                          <div className="w-full bg-gray-200 rounded-full h-2">
                            <div
                              className={`h-2 rounded-full transition-all ${
                                (primaryGpu.memory_used_percent || 0) > 80 ? 'bg-red-600' :
                                (primaryGpu.memory_used_percent || 0) > 50 ? 'bg-yellow-500' :
                                'bg-blue-500'
                              }`}
                              style={{ width: `${Math.min(100, primaryGpu.memory_used_percent || 0)}%` }}
                            />
                          </div>
                        </div>
                      )}
                      
                      {/* Temperature */}
                      {typeof primaryGpu.temperature === 'number' && (
                        <div className="text-xs text-gray-500">
                          Temp: {primaryGpu.temperature}°C
                        </div>
                      )}
                    </div>
                  )}
                  
                  {isOnline && (!gpuStatus || !primaryGpu || typeof (primaryGpu && primaryGpu.utilization_gpu) !== 'number') && (
                    <div className="mt-3 pt-3 border-t border-gray-200 text-xs text-gray-500">
                      GPU status loading...
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* Jobs Section */}
      <div className="card">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl font-semibold text-gray-900">Jobs</h2>
          <div className="flex space-x-2">
            {['all', 'running', 'pending', 'completed', 'failed'].map((tab) => (
              <button
                key={tab}
                onClick={() => setSelectedTab(tab)}
                className={`px-3 py-1 rounded-lg text-sm font-medium transition-colors ${
                  selectedTab === tab
                    ? 'bg-primary-100 text-primary-700'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                {tab.charAt(0).toUpperCase() + tab.slice(1)}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-gray-200">
                <th className="text-left py-3 px-4 text-sm font-semibold text-gray-700">ID</th>
                <th className="text-left py-3 px-4 text-sm font-semibold text-gray-700">Input</th>
                <th className="text-left py-3 px-4 text-sm font-semibold text-gray-700">Node</th>
                <th className="text-left py-3 px-4 text-sm font-semibold text-gray-700">Status</th>
                <th className="text-left py-3 px-4 text-sm font-semibold text-gray-700">Progress</th>
                <th className="text-left py-3 px-4 text-sm font-semibold text-gray-700">Created</th>
                <th className="text-left py-3 px-4 text-sm font-semibold text-gray-700">Actions</th>
              </tr>
            </thead>
            <tbody>
              {displayedJobs.map((job) => {
                const StatusIcon = statusConfig[job.status]?.icon || Clock
                const statusColor = statusConfig[job.status]?.color || 'text-gray-600'
                const statusBg = statusConfig[job.status]?.bg || 'bg-gray-50'
                const statusLabel = statusConfig[job.status]?.label || job.status
                const jobTypeBadge = jobTypeMeta[job.type]
                const inputLabel = isBatchJob(job)
                  ? job.batchCsvPath?.split('/').pop() || 'Batch CSV'
                  : job.inputPath?.split('/').pop() ||
                    job.manualPath?.split('/').pop() ||
                    job.youtubeUrl ||
                    'N/A'

                return (
                  <React.Fragment key={job.id}>
                    <tr
                      onClick={() => handleRowSelect(job.id)}
                      className={`border-b border-gray-100 cursor-pointer transition-colors ${
                        selectedJobId === job.id ? 'bg-primary-50' : 'hover:bg-gray-50'
                      }`}
                    >
                      <td className="py-3 px-4 text-sm text-gray-900 font-mono">
                        <div className="flex items-center space-x-2">
                          {isRapidRestoreJob(job) && (
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation()
                                handleToggleExpand(job)
                              }}
                              className="inline-flex items-center justify-center text-gray-500 hover:text-primary-600"
                              title="View parts"
                            >
                              {expandedJobId === job.id ? (
                                <ChevronDown className="h-4 w-4" />
                              ) : (
                                <ChevronRight className="h-4 w-4" />
                              )}
                            </button>
                          )}
                          <span>{job.id.slice(0, 8)}...</span>
                          {jobTypeBadge && (
                            <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${jobTypeBadge.className}`}>
                              {jobTypeBadge.label}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-sm text-gray-600">
                        {inputLabel}
                      </td>
                      <td className="py-3 px-4 text-sm text-gray-600">
                        {job.nodeName || 'N/A'}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center px-2 py-1 rounded-full text-xs font-medium ${statusBg} ${statusColor}`}
                        >
                          <StatusIcon className="h-3 w-3 mr-1" />
                          {statusLabel}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="w-24 bg-gray-200 rounded-full h-2">
                          <div
                            className="bg-primary-600 h-2 rounded-full transition-all"
                            style={{ width: `${job.progress || 0}%` }}
                          />
                        </div>
                      </td>
                      <td className="py-3 px-4 text-sm text-gray-600">
                        {job.createdAt
                          ? formatDistanceToNow(new Date(job.createdAt), { addSuffix: true })
                          : 'N/A'}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex space-x-2">
                          {job.remoteJobId && (job.status === 'running' || job.status === 'pending') && (
                            <button
                              onClick={(event) => {
                                event.stopPropagation()
                                handleSyncJob(job.id)
                              }}
                              className="text-gray-500 hover:text-primary-600"
                              title="Sync status with remote worker"
                            >
                              <RefreshCw className="h-4 w-4" />
                            </button>
                          )}
                          {job.status === 'running' && (
                            <button
                              onClick={(event) => {
                                event.stopPropagation()
                                handleCancelJob(job.id)
                              }}
                              className="text-red-600 hover:text-red-800"
                              title="Cancel"
                            >
                              <XCircle className="h-4 w-4" />
                            </button>
                          )}
                          {job.status === 'completed' && (
                            <>
                              <button
                                onClick={(event) => {
                                  event.stopPropagation()
                                  handleDownloadJob(job)
                                }}
                                className={`text-primary-600 hover:text-primary-800 flex items-center ${
                                  !job.outputPath ? 'opacity-50 cursor-not-allowed' : ''
                                }`}
                                title={job.outputPath ? 'Download video' : 'Output not available yet'}
                                disabled={!job.outputPath}
                              >
                                <Download className="h-4 w-4" />
                              </button>
                              <button
                                onClick={(event) => {
                                  event.stopPropagation()
                                  handleShareJob(job)
                                }}
                                className="text-indigo-600 hover:text-indigo-800 flex items-center"
                                title="Share"
                              >
                                <Share2 className="h-4 w-4" />
                              </button>
                            </>
                          )}
                          {(job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') && (
                            <button
                              onClick={(event) => {
                                event.stopPropagation()
                                handleDeleteJob(job.id)
                              }}
                              className="text-gray-600 hover:text-red-600"
                              title="Delete"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {isRapidRestoreJob(job) && expandedJobId === job.id && (
                      <tr className="border-b border-gray-100 bg-gray-50">
                        <td colSpan={7} className="py-4 px-6">
                          <div className="flex items-center justify-between mb-4">
                            <div>
                              <p className="text-sm font-semibold text-gray-900">
                                Rapid Restore workflow
                              </p>
                              <p className="text-xs text-gray-500">
                                GPUs used: {job.numParts || jobParts[job.id]?.length || '—'}
                              </p>
                            </div>
                            {job.status === 'completed' && job.outputPath && (
                              <button
                                onClick={(event) => {
                                  event.stopPropagation()
                                  handleDownloadJob(job)
                                }}
                                className="btn-primary flex items-center"
                              >
                                <Download className="h-4 w-4 mr-2" />
                                Download Final Output
                              </button>
                            )}
                          </div>
                          {renderRapidParts(job.id)}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                )
              })}
            </tbody>
          </table>
          {filteredJobs.length === 0 && (
            <div className="text-center py-8 text-gray-500">
              No jobs found
            </div>
          )}
        </div>
        <div className="mt-6 border border-gray-200 rounded-lg p-4 bg-gray-50">
          {selectedJob ? (
            <>
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                <div>
                  <p className="text-sm text-gray-500">Job ID</p>
                  <p className="font-mono text-gray-900">{selectedJob.id}</p>
                </div>
                <div className="flex flex-wrap gap-6 text-sm">
                  <div>
                    <p className="text-gray-500">Node</p>
                    <p className="text-gray-900">{selectedJob.nodeName || 'N/A'}</p>
                  </div>
                  <div>
                    <p className="text-gray-500">Status</p>
                    <p className="text-gray-900 capitalize">{selectedJob.status}</p>
                  </div>
                  <div>
                    <p className="text-gray-500">Progress</p>
                    <p className="text-gray-900">{selectedJob.progress || 0}%</p>
                  </div>
                  <div>
                    <p className="text-gray-500">Job Type</p>
                    <p className="text-gray-900">
                      {jobTypeMeta[selectedJob.type]?.label ||
                        (isRapidRestoreJob(selectedJob) ? 'Rapid Restore' : isBatchJob(selectedJob) ? 'Batch Job' : 'Standard')}
                    </p>
                  </div>
                </div>
              </div>
              {selectedJob.remoteJobId && selectedJob.status !== 'completed' && (
                <div className="mt-3">
                  <button
                    onClick={() => handleSyncJob(selectedJob.id)}
                    className="inline-flex items-center px-3 py-1.5 border border-gray-300 rounded-md text-sm text-gray-700 hover:text-primary-700 hover:border-primary-400 transition-colors"
                  >
                    <RefreshCw className="h-4 w-4 mr-2" />
                    Sync remote status
                  </button>
                </div>
              )}
              <div className="mt-4">
                <p className="text-sm font-medium text-gray-700 mb-2">
                  Live Logs
                  {selectedJob.status === 'running' && (
                    <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-green-100 text-green-800">
                      <span className="h-1.5 w-1.5 bg-green-500 rounded-full mr-1.5 animate-pulse" />
                      Streaming
                    </span>
                  )}
                </p>
                <pre 
                  ref={logsContainerRef}
                  className="bg-black text-green-400 text-xs md:text-sm p-3 rounded-lg max-h-80 overflow-y-auto whitespace-pre-wrap font-mono"
                  style={{ direction: 'ltr', textAlign: 'left' }}
                >
                  {selectedJob.logs?.trim() || 'Logs will appear here once the remote node starts streaming output.'}
                  <span ref={logsEndRef} />
                </pre>
              </div>
              {isRapidRestoreJob(selectedJob) && (
                <div className="mt-4">
                  <p className="text-sm font-medium text-gray-700 mb-2">Rapid Restore parts</p>
                  <div className="border border-gray-200 rounded-lg p-3 bg-gray-50">
                    {selectedJobParts.length === 0 ? (
                      <p className="text-sm text-gray-500">Waiting for part updates...</p>
                    ) : (
                      <div className="space-y-2">
                        {selectedJobParts.map((part, index) => (
                          <div
                            key={part.id || `${selectedJob.id}-part-${index}`}
                            className="flex items-center justify-between text-sm text-gray-700 bg-white rounded-lg p-2 border border-gray-200"
                          >
                            <div>
                              <p className="font-medium">
                                Part {part.index || index + 1}
                                {part.nodeName ? ` • ${part.nodeName}` : ''}
                              </p>
                              <p className="text-xs text-gray-500">
                                Status: {part.status || 'pending'}
                              </p>
                            </div>
                            <div className="flex items-center space-x-2 text-xs text-gray-500">
                              <span>{Math.round(part.progress || 0)}%</span>
                              <div className="w-20 bg-gray-200 rounded-full h-1.5">
                                <div
                                  className="bg-primary-600 h-1.5 rounded-full"
                                  style={{ width: `${Math.min(100, part.progress || 0)}%` }}
                                />
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
              {isBatchJob(selectedJob) && (
                <div className="mt-4 space-y-4">
                  <div>
                    <p className="text-sm font-medium text-gray-700 mb-2">Batch CSV path</p>
                    <div className="bg-white border border-gray-200 rounded-lg p-3 text-sm text-gray-800 break-all">
                      {selectedJob.batchCsvPath || selectedJob.csvPath || 'N/A'}
                    </div>
                    <p className="text-xs text-gray-500 mt-1">
                      This job iterates through every entry in the CSV and runs the remote pipeline sequentially.
                    </p>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-gray-700 mb-2">Per-video results</p>
                    {selectedJob.batchResults && selectedJob.batchResults.length > 0 ? (
                      <div className="space-y-3">
                        {selectedJob.batchResults.map((result, index) => (
                          <div
                            key={`${selectedJob.id}-batch-${index}-${result.videoUrl || 'video'}`}
                            className="bg-white border border-gray-200 rounded-lg p-3"
                          >
                            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2">
                              <div>
                                <p className="font-semibold text-gray-900">
                                  {result.videoUrl || `Entry ${index + 1}`}
                                </p>
                                <p className="text-xs text-gray-500">
                                  Status: {result.status || selectedJob.status}
                                </p>
                              </div>
                              {result.finalOutput && (
                                <span className="text-xs font-medium text-green-600">
                                  Output ready
                                </span>
                              )}
                            </div>
                            {result.finalOutput && (
                              <p className="text-xs text-gray-700 break-all mt-2">
                                {result.finalOutput}
                              </p>
                            )}
                            {Array.isArray(result.log) && result.log.length > 0 && (
                              <details className="mt-2">
                                <summary className="text-xs text-gray-500 cursor-pointer">
                                  View log snippet
                                </summary>
                                <pre className="bg-black text-green-500 text-xs p-2 rounded mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap">
                                  {result.log.join('\n')}
                                </pre>
                              </details>
                            )}
                            <div className="mt-3">
                              <button
                                onClick={() => handleDownloadBatchVideo(selectedJob.id, result.finalOutput || result.final_output)}
                                className="inline-flex items-center text-sm text-primary-600 hover:text-primary-800"
                                disabled={!result.finalOutput && !result.final_output}
                              >
                                <Download className="h-4 w-4 mr-1" />
                                Download video
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-gray-500">
                        Batch results will appear here as soon as the remote node starts processing each video.
                      </p>
                    )}
                  </div>
                </div>
              )}
              <div className="mt-4 space-y-2">
                <p className="text-sm font-medium text-gray-700">Output video</p>
                {selectedJob.outputPath ? (
                  <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 bg-white border border-gray-200 rounded-lg p-3">
                    <code className="text-sm text-gray-800 break-words flex-1">{selectedJob.outputPath}</code>
                    <button
                      onClick={() => handleDownloadJob(selectedJob)}
                      className="btn-primary mt-3 md:mt-0 self-start md:self-auto flex items-center justify-center"
                    >
                      <Download className="h-4 w-4 mr-2" />
                      Download
                    </button>
                  </div>
                ) : (
                  <p className="text-sm text-gray-500">
                    The final video path will appear here once the job finishes successfully.
                  </p>
                )}
              </div>
            </>
          ) : (
            <div className="text-center text-gray-500">
              Select a job to view detailed logs
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export default Dashboard

