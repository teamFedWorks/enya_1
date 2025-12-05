import React, { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { jobsAPI, nodesAPI } from '../services/api'
import { Video, Upload, Youtube, FileVideo, CheckCircle, XCircle, Loader, Layers, Download } from 'lucide-react'

function JobCreator() {
  const navigate = useNavigate()
  const [nodes, setNodes] = useState([])
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [jobMode, setJobMode] = useState('single') // 'single' | 'rapid' | 'batch'
  const [formData, setFormData] = useState({
    inputMethod: 'upload', // 'youtube', 'manual', or 'upload'
    youtubeUrl: '',
    manualPath: '',
    uploadedFile: null,
    nodeId: '',
    unetFlag: 'true',
    faceRestoreFlag: 'false',
    upscaleFlag: 'false',
    upscaleValue: '2.0',
    claheFlag: 'false',
    qualityMode: 'quality', // 'quality' or 'fast'
    csvPath: '',
    notifyEmail: 'no',
    emailAddress: '',
  })
  const [errors, setErrors] = useState({})
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [idleGpuCount, setIdleGpuCount] = useState(0)
  const [batchUploading, setBatchUploading] = useState(false)
  const [batchUploadedPath, setBatchUploadedPath] = useState('')
  const isRapidMode = jobMode === 'rapid'
  const isBatchMode = jobMode === 'batch'

  useEffect(() => {
    fetchNodes()
  }, [])

  useEffect(() => {
    if (!isBatchMode) {
      setBatchUploadedPath('')
    }
  }, [isBatchMode])

  const fetchNodes = async () => {
    try {
      const res = await nodesAPI.getAll()
      const availableNodes = (res.data || []).filter(node => node.status === 'online')
      setNodes(availableNodes)
      const idleCount = availableNodes.filter((node) => {
        const active = node.activeJobs ?? node.jobs ?? 0
        return active === 0
      }).length
      setIdleGpuCount(idleCount)
      if (availableNodes.length > 0) {
        setFormData(prev => ({ ...prev, nodeId: availableNodes[0].id || prev.nodeId }))
      }
    } catch (error) {
      console.error('Error fetching nodes:', error)
    }
  }

  const validateForm = () => {
    const newErrors = {}

    if (isBatchMode) {
      if (!formData.csvPath.trim()) {
        newErrors.csvPath = 'CSV path is required'
      }
    } else {
      if (formData.inputMethod === 'youtube') {
        if (!formData.youtubeUrl.trim()) {
          newErrors.youtubeUrl = 'YouTube URL is required'
        } else if (
          !formData.youtubeUrl.includes('youtube.com') &&
          !formData.youtubeUrl.includes('youtu.be')
        ) {
          newErrors.youtubeUrl = 'Invalid YouTube URL'
        }
      } else if (formData.inputMethod === 'upload') {
        if (!formData.uploadedFile) {
          newErrors.uploadedFile = 'Please upload a video file'
        }
      } else {
        if (!formData.manualPath.trim()) {
          newErrors.manualPath = 'Video path is required'
        }
      }
    }

    if (!formData.nodeId) {
      if (isRapidMode && formData.inputMethod === 'upload') {
        newErrors.nodeId = 'Select a staging node to handle the initial upload'
      } else if (!isRapidMode) {
        newErrors.nodeId = 'Please select a node'
      }
    }

    if (formData.upscaleFlag === 'true') {
      const upscaleValue = parseFloat(formData.upscaleValue)
      if (isNaN(upscaleValue) || upscaleValue < 1.0 || upscaleValue > 4.0) {
        newErrors.upscaleValue = 'Upscale value must be between 1.0 and 4.0'
      }
    }

    if (formData.notifyEmail === 'yes') {
      const email = formData.emailAddress.trim()
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
      if (!email) {
        newErrors.emailAddress = 'Email is required for notifications'
      } else if (!emailRegex.test(email)) {
        newErrors.emailAddress = 'Please enter a valid email address'
      }
    }

    setErrors(newErrors)
    return Object.keys(newErrors).length === 0
  }

  const handleFileUpload = async (file) => {
    if (!isRapidMode && !formData.nodeId) {
      alert('Please select a node first')
      return
    }

    setUploading(true)
    setUploadProgress(0)

    try {
      const uploadFormData = new FormData()
      uploadFormData.append('file', file)

      // Use XMLHttpRequest for progress tracking
      const xhr = new XMLHttpRequest()
      
      const uploadPromise = new Promise((resolve, reject) => {
        xhr.upload.addEventListener('progress', (e) => {
          if (e.lengthComputable) {
            const percentCompleted = Math.round((e.loaded * 100) / e.total)
            setUploadProgress(percentCompleted)
          }
        })

        xhr.addEventListener('load', () => {
          if (xhr.status === 200) {
            try {
              const result = JSON.parse(xhr.responseText)
              resolve(result)
            } catch (e) {
              reject(new Error('Invalid response'))
            }
          } else {
            reject(new Error(`Upload failed: ${xhr.statusText}`))
          }
        })

        xhr.addEventListener('error', () => {
          reject(new Error('Upload failed'))
        })

        const uploadUrl = isRapidMode
          ? '/api/rapid-upload'
          : `/api/upload/${formData.nodeId}`

        xhr.open('POST', uploadUrl)
        xhr.send(uploadFormData)
      })

      const result = await uploadPromise
      const storedPath = result.path || result.relativePath || `input_videos/${file.name}`
      setFormData(prev => ({
        ...prev,
        uploadedFile: file,
        manualPath: storedPath,
      }))
      alert('✅ File uploaded successfully!')
    } catch (error) {
      console.error('Upload error:', error)
      alert('❌ Upload failed: ' + error.message)
    } finally {
      setUploading(false)
      setUploadProgress(0)
    }
  }

  const handleBatchSampleDownload = async () => {
    try {
      const response = await jobsAPI.downloadBatchSample()
      const blob = new Blob([response.data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      })
      const url = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = 'batch_template.xlsx'
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      window.URL.revokeObjectURL(url)
    } catch (error) {
      console.error('Failed to download sample template:', error)
      alert('Failed to download sample template')
    }
  }

  const handleBatchCsvUpload = async (file) => {
    if (!file) return
    if (!formData.nodeId) {
      alert('Please select a node before uploading the CSV/Excel file.')
      return
    }

    // Validate file type
    const fileName = file.name.toLowerCase()
    const isValidFile = fileName.endsWith('.csv') || fileName.endsWith('.xlsx') || fileName.endsWith('.xls')
    if (!isValidFile) {
      alert('Invalid file type. Please upload a .csv, .xlsx, or .xls file.')
      return
    }

    setBatchUploading(true)
    try {
      const response = await jobsAPI.uploadBatchCsv(file, formData.nodeId)
      const remotePath = response.data?.path || response.data?.fullPath || ''
      if (!remotePath) {
        throw new Error('Remote path missing from response')
      }
      handleInputChange('csvPath', remotePath)
      setBatchUploadedPath(remotePath)
      
      // Show success message with file info
      const fileType = fileName.endsWith('.xlsx') || fileName.endsWith('.xls') ? 'Excel' : 'CSV'
      alert(`✅ ${fileType} file uploaded successfully!\n\nFile: ${file.name}\nRemote path: ${remotePath}\n\nThe file will be used for batch processing.`)
    } catch (error) {
      console.error('Batch upload error:', error)
      const errorMsg = error.response?.data?.error || error.message
      const errorDetails = error.response?.data?.details || ''
      alert(`Failed to upload batch file:\n\n${errorMsg}${errorDetails ? `\n\nDetails: ${errorDetails}` : ''}`)
    } finally {
      setBatchUploading(false)
    }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()

    if (!validateForm()) {
      return
    }

    setSubmitting(true)
    try {
      const emailOptIn = formData.notifyEmail === 'yes'
      const emailAddress = emailOptIn ? formData.emailAddress.trim() : ''

      // If upload method, ensure file is uploaded
      if (!isBatchMode && formData.inputMethod === 'upload' && !formData.manualPath) {
        alert('Please upload a file first')
        setSubmitting(false)
        return
      }

      if (isBatchMode) {
        await jobsAPI.createBatchCsv({
          type: 'batch_csv',
          inputMethod: 'batch_csv',
          nodeId: formData.nodeId,
          csvPath: formData.csvPath.trim(),
          emailOptIn,
          emailAddress,
        })
      } else {
        const jobData = {
          inputMethod: formData.inputMethod === 'upload' ? 'manual' : formData.inputMethod,
          youtubeUrl: formData.inputMethod === 'youtube' ? formData.youtubeUrl : null,
          manualPath:
            formData.inputMethod === 'upload' || formData.inputMethod === 'manual'
              ? formData.manualPath
              : null,
          unetFlag: formData.unetFlag === 'true',
          faceRestoreFlag: formData.faceRestoreFlag === 'true',
          upscaleFlag: formData.upscaleFlag === 'true',
          upscaleValue: parseFloat(formData.upscaleValue),
          claheFlag: formData.claheFlag === 'true',
          qualityMode: formData.qualityMode || 'quality',
          rapidRestore: isRapidMode,
          emailOptIn,
          emailAddress,
        }

        if (isRapidMode) {
          if (formData.nodeId) {
            jobData.stagingNodeId = formData.nodeId
          }
          await jobsAPI.createRapidRestore(jobData)
        } else {
          jobData.nodeId = formData.nodeId
          await jobsAPI.create(jobData)
        }
      }
      navigate('/')
    } catch (error) {
      console.error('Error creating job:', error)
      alert('Failed to create job: ' + (error.response?.data?.message || error.message))
    } finally {
      setSubmitting(false)
    }
  }

  const handleInputChange = (field, value) => {
    setFormData(prev => {
      const next = { ...prev, [field]: value }
      if (field === 'notifyEmail' && value !== 'yes') {
        next.emailAddress = ''
      }
      return next
    })
    if (errors[field]) {
      setErrors(prev => ({ ...prev, [field]: null }))
    }
  }

  const handleModeChange = (mode) => {
    setJobMode(mode)
    setErrors({})
    setFormData((prev) => ({
      ...prev,
      inputMethod: mode === 'rapid' ? 'upload' : prev.inputMethod,
    }))
  }

  return (
    <div className="max-w-4xl mx-auto">
      <div className="mb-8">
        <h1 className="text-3xl font-bold text-gray-900">Create New Job</h1>
        <p className="text-gray-600 mt-1">Submit a video processing job to the pipeline</p>
      </div>

      <form onSubmit={handleSubmit} className="card space-y-6">
        {/* Processing Mode */}
        <div>
          <label className="label">Processing Mode</label>
          <div className="grid grid-cols-3 gap-4">
            <button
              type="button"
              onClick={() => handleModeChange('single')}
              className={`flex items-center justify-center px-4 py-3 border-2 rounded-lg transition-all ${
                jobMode === 'single'
                  ? 'border-primary-600 bg-primary-50 text-primary-700'
                  : 'border-gray-300 hover:border-gray-400 text-gray-700'
              }`}
            >
              <Video className="h-5 w-5 mr-2" />
              Single Job
            </button>
            <button
              type="button"
              onClick={() => handleModeChange('rapid')}
              className={`flex items-center justify-center px-4 py-3 border-2 rounded-lg transition-all ${
                isRapidMode
                  ? 'border-primary-600 bg-primary-50 text-primary-700'
                  : 'border-gray-300 hover:border-gray-400 text-gray-700'
              }`}
            >
              <Upload className="h-5 w-5 mr-2" />
              Rapid Restore
            </button>
            <button
              type="button"
              onClick={() => handleModeChange('batch')}
              className={`flex items-center justify-center px-4 py-3 border-2 rounded-lg transition-all ${
                isBatchMode
                  ? 'border-primary-600 bg-primary-50 text-primary-700'
                  : 'border-gray-300 hover:border-gray-400 text-gray-700'
              }`}
            >
              <Layers className="h-5 w-5 mr-2" />
              Batch (CSV)
            </button>
          </div>
        </div>

        {/* Input Method Selection */}
        {!isBatchMode && (
          <div>
            <label className="label">Input Method</label>
            <div className="grid grid-cols-3 gap-4">
              <button
                type="button"
                onClick={() => handleInputChange('inputMethod', 'upload')}
                className={`flex items-center justify-center px-4 py-3 border-2 rounded-lg transition-all ${
                  formData.inputMethod === 'upload'
                    ? 'border-primary-600 bg-primary-50 text-primary-700'
                    : 'border-gray-300 hover:border-gray-400 text-gray-700'
                }`}
              >
                <Upload className="h-5 w-5 mr-2" />
                Upload Video
              </button>
              <button
                type="button"
                onClick={() => handleInputChange('inputMethod', 'manual')}
                className={`flex items-center justify-center px-4 py-3 border-2 rounded-lg transition-all ${
                  formData.inputMethod === 'manual'
                    ? 'border-primary-600 bg-primary-50 text-primary-700'
                    : 'border-gray-300 hover:border-gray-400 text-gray-700'
                } ${isRapidMode ? 'opacity-50 cursor-not-allowed' : ''}`}
                disabled={isRapidMode}
              >
                <FileVideo className="h-5 w-5 mr-2" />
                Manual Path
              </button>
              <button
                type="button"
                onClick={() => handleInputChange('inputMethod', 'youtube')}
                className={`flex items-center justify-center px-4 py-3 border-2 rounded-lg transition-all ${
                  formData.inputMethod === 'youtube'
                    ? 'border-primary-600 bg-primary-50 text-primary-700'
                    : 'border-gray-300 hover:border-gray-400 text-gray-700'
                } ${isRapidMode ? 'opacity-50 cursor-not-allowed' : ''}`}
                disabled={isRapidMode}
              >
                <Youtube className="h-5 w-5 mr-2" />
                YouTube URL
              </button>
            </div>
            {isRapidMode && (
              <p className="mt-2 text-sm text-gray-500">
                Rapid Restore works with a single uploaded file, so other input methods are temporarily
                disabled.
              </p>
            )}
          </div>
        )}

        {/* Rapid Restore Info */}
        {isRapidMode && (
          <div className="border rounded-lg p-4 bg-gray-50">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
              <div>
                <p className="font-semibold text-gray-900">Rapid Restore Mode</p>
                <p className="text-sm text-gray-600">
                  Automatically split the uploaded video across idle GPUs, then merge the outputs.
                </p>
              </div>
            </div>
            <div className="mt-3 text-sm text-gray-600 space-y-1">
              <p>
                Idle GPUs detected: <span className="font-medium">{idleGpuCount}</span>
              </p>
              <p className="text-xs text-gray-500">
                Source video must be uploaded once; the orchestrator will handle splitting, dispatching and
                merging.
              </p>
            </div>
          </div>
        )}
        {/* Batch CSV Info */}
        {isBatchMode && (
          <div className="border rounded-lg p-4 bg-amber-50 space-y-3 text-sm text-gray-700">
            <div>
              <p className="font-semibold text-gray-900">Batch CSV/Excel Processing</p>
              <p>
                Upload a CSV or Excel (.xlsx, .xls) file that matches the batch template. The file will be converted to CSV (if needed),
                uploaded to the remote node, and the pipeline will automatically process each row.
              </p>
            </div>
            <ul className="list-disc list-inside text-xs text-gray-600 space-y-1">
              <li><strong>Supported formats:</strong> .csv, .xlsx, .xls (Excel files are automatically converted to CSV)</li>
              <li><strong>Required column:</strong> "YouTube URL" (other columns are optional with defaults)</li>
              <li>The uploaded file is saved to the remote node under <code className="bg-white px-1 py-0.5 rounded">/workspace</code></li>
              <li>Each row in the CSV will be processed sequentially as a separate video job</li>
              <li>Download the sample template to see the expected format</li>
            </ul>
          </div>
        )}

        {/* File Upload */}
        {!isBatchMode && formData.inputMethod === 'upload' && (
          <div>
            <label className="label">Upload Video File</label>
            <div className="border-2 border-dashed border-gray-300 rounded-lg p-6 text-center">
              <input
                type="file"
                accept="video/*"
                onChange={(e) => {
                  const file = e.target.files[0]
                  if (file) {
                    handleFileUpload(file)
                  }
                }}
                className="hidden"
                id="file-upload"
                disabled={uploading || !formData.nodeId}
              />
              <label
                htmlFor="file-upload"
                className={`cursor-pointer ${uploading || !formData.nodeId ? 'opacity-50 cursor-not-allowed' : ''}`}
              >
                {uploading ? (
                  <div>
                    <Loader className="h-8 w-8 mx-auto mb-2 animate-spin text-primary-600" />
                    <p className="text-sm text-gray-600">Uploading... {uploadProgress}%</p>
                  </div>
                ) : formData.uploadedFile ? (
                  <div>
                    <CheckCircle className="h-8 w-8 mx-auto mb-2 text-green-600" />
                    <p className="text-sm text-gray-900 font-medium">{formData.uploadedFile.name}</p>
                    <p className="text-xs text-gray-500 mt-1">Click to upload different file</p>
                  </div>
                ) : (
                  <div>
                    <Upload className="h-8 w-8 mx-auto mb-2 text-gray-400" />
                    <p className="text-sm text-gray-600">
                      {!formData.nodeId ? 'Select a node first' : 'Click to upload or drag and drop'}
                    </p>
                    <p className="text-xs text-gray-500 mt-1">MP4, AVI, MOV, MKV, WebM (max 10GB)</p>
                  </div>
                )}
              </label>
            </div>
            {errors.uploadedFile && (
              <p className="mt-1 text-sm text-red-600">{errors.uploadedFile}</p>
            )}
            {formData.uploadedFile && (
              <p className="mt-2 text-sm text-gray-600">
                Stored at {isRapidMode ? 'orchestrator' : 'remote node'} path:{' '}
                <code className="bg-gray-100 px-2 py-1 rounded">{formData.manualPath}</code>
              </p>
            )}
          </div>
        )}

        {/* YouTube URL Input */}
        {formData.inputMethod === 'youtube' && (
          <div>
            <label className="label">YouTube URL</label>
            <input
              type="text"
              value={formData.youtubeUrl}
              onChange={(e) => handleInputChange('youtubeUrl', e.target.value)}
              placeholder="https://www.youtube.com/watch?v=..."
              className={`input-field ${errors.youtubeUrl ? 'border-red-500' : ''}`}
            />
            {errors.youtubeUrl && (
              <p className="mt-1 text-sm text-red-600">{errors.youtubeUrl}</p>
            )}
          </div>
        )}

        {/* Manual Path Input */}
        {formData.inputMethod === 'manual' && !isBatchMode && (
          <div>
            <label className="label">Video Path</label>
            <input
              type="text"
              value={formData.manualPath}
              onChange={(e) => handleInputChange('manualPath', e.target.value)}
              placeholder="input_videos/file.mp4"
              className={`input-field ${errors.manualPath ? 'border-red-500' : ''}`}
            />
            {errors.manualPath && (
              <p className="mt-1 text-sm text-red-600">{errors.manualPath}</p>
            )}
          </div>
        )}

        {/* Batch CSV Input */}
        {isBatchMode && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleBatchSampleDownload}
                className="btn-secondary inline-flex items-center"
              >
                <Download className="h-4 w-4 mr-2" />
                Download sample (.xlsx)
              </button>
            </div>
            <div>
              <label className="label">Upload CSV / Excel</label>
              <div className="border-2 border-dashed border-gray-300 rounded-lg p-6 text-center">
                <input
                  type="file"
                  accept=".csv,.xlsx,.xls"
                  onChange={(e) => handleBatchCsvUpload(e.target.files?.[0])}
                  className="hidden"
                  id="batch-upload"
                  disabled={batchUploading || !formData.nodeId}
                />
                <label
                  htmlFor="batch-upload"
                  className={`cursor-pointer ${batchUploading || !formData.nodeId ? 'opacity-50 cursor-not-allowed' : ''}`}
                >
                  {batchUploading ? (
                    <div>
                      <Loader className="h-8 w-8 mx-auto mb-2 animate-spin text-primary-600" />
                      <p className="text-sm text-gray-600">Uploading batch file...</p>
                    </div>
                  ) : batchUploadedPath ? (
                    <div>
                      <CheckCircle className="h-8 w-8 mx-auto mb-2 text-green-600" />
                      <p className="text-sm text-gray-900 font-medium">File uploaded successfully</p>
                      <p className="text-xs text-gray-500 mt-1">Click to upload a different file</p>
                    </div>
                  ) : (
                    <div>
                      <Upload className="h-8 w-8 mx-auto mb-2 text-gray-400" />
                      <p className="text-sm text-gray-600">
                        {!formData.nodeId ? 'Select a node first' : 'Click to upload CSV or Excel'}
                      </p>
                      <p className="text-xs text-gray-500 mt-1">
                        Supports .csv, .xlsx, .xls files. Excel files are automatically converted to CSV.
                      </p>
                      <p className="text-xs text-gray-500 mt-1">The file will replace the remote master CSV</p>
                    </div>
                  )}
                </label>
              </div>
              {!formData.nodeId && (
                <p className="mt-1 text-sm text-red-600">Select a node before uploading the batch file.</p>
              )}
            </div>
            <div>
              <label className="label">Remote CSV Path</label>
              <input
                type="text"
                value={formData.csvPath || batchUploadedPath || ''}
                placeholder="/workspace/first_youtube_urls.csv or batch_uploads/..."
                className={`input-field ${errors.csvPath ? 'border-red-500' : ''} ${batchUploadedPath ? 'bg-green-50' : ''}`}
                onChange={(e) => {
                  // Allow manual entry if no file uploaded
                  if (!batchUploadedPath) {
                    handleInputChange('csvPath', e.target.value)
                  }
                }}
                readOnly={!!batchUploadedPath}
              />
              {errors.csvPath && (
                <p className="mt-1 text-sm text-red-600">{errors.csvPath}</p>
              )}
              {batchUploadedPath && (
                <p className="mt-1 text-sm text-green-600">
                  ✓ File uploaded successfully. Path: <code className="bg-green-50 px-2 py-1 rounded text-green-800">{batchUploadedPath}</code>
                </p>
              )}
              {!batchUploadedPath && !formData.csvPath && (
                <p className="mt-1 text-sm text-gray-500">
                  Upload a CSV/Excel file above, or manually enter the path to an existing CSV on the remote node.
                </p>
              )}
            </div>
          </div>
        )}

        {/* Node Selection */}
        <div>
          <label className="label">Select Node</label>
          <select
            value={formData.nodeId}
            onChange={(e) => handleInputChange('nodeId', e.target.value)}
            disabled={isRapidMode}
            className={`input-field ${errors.nodeId ? 'border-red-500' : ''} ${
              isRapidMode ? 'bg-gray-100 cursor-not-allowed' : ''
            }`}
          >
            <option value="">Select a node...</option>
            {nodes.map((node) => (
              <option key={node.id} value={node.id}>
                {node.name} - {node.gpu || 'GPU'} ({node.status}) - {node.connectionType === 'http' ? 'HTTP API' : 'SSH'}
              </option>
            ))}
          </select>
          {errors.nodeId && (
            <p className="mt-1 text-sm text-red-600">{errors.nodeId}</p>
          )}
          {isRapidMode && (
            <p className="mt-1 text-sm text-gray-500">
              Rapid Restore manages worker selection automatically. File uploads go directly to the orchestrator.
            </p>
          )}
          {nodes.length === 0 && (
            <p className="mt-1 text-sm text-yellow-600">No online nodes available. Go to Settings to add nodes.</p>
          )}
        </div>

        {/* Email Notifications */}
        <div className="border rounded-lg p-4 bg-gray-50 space-y-3">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-gray-900">Email Notifications</p>
              <p className="text-xs text-gray-600">
                Receive an email when the job completes or gets interrupted.
              </p>
            </div>
            <div className="flex items-center gap-4 text-sm text-gray-700">
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="notifyEmail"
                  value="no"
                  checked={formData.notifyEmail === 'no'}
                  onChange={() => handleInputChange('notifyEmail', 'no')}
                  className="text-primary-600 focus:ring-primary-500"
                />
                No
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="notifyEmail"
                  value="yes"
                  checked={formData.notifyEmail === 'yes'}
                  onChange={() => handleInputChange('notifyEmail', 'yes')}
                  className="text-primary-600 focus:ring-primary-500"
                />
                Yes
              </label>
            </div>
          </div>
          {formData.notifyEmail === 'yes' && (
            <div>
              <label className="label">Notification Email</label>
              <input
                type="email"
                value={formData.emailAddress}
                onChange={(e) => handleInputChange('emailAddress', e.target.value)}
                placeholder="you@example.com"
                className={`input-field ${errors.emailAddress ? 'border-red-500' : ''}`}
              />
              {errors.emailAddress && (
                <p className="mt-1 text-sm text-red-600">{errors.emailAddress}</p>
              )}
            </div>
          )}
        </div>

        {/* Pipeline Options */}
        {!isBatchMode && (
          <div className="border-t border-gray-200 pt-6">
          <h3 className="text-lg font-semibold text-gray-900 mb-4">Pipeline Options</h3>

          {/* Face Restore */}
          <div className="mb-4">
            <label className="flex items-center justify-between cursor-pointer">
              <span className="label mb-0">Face Restore</span>
              <button
                type="button"
                onClick={() =>
                  handleInputChange(
                    'faceRestoreFlag',
                    formData.faceRestoreFlag === 'true' ? 'false' : 'true'
                  )
                }
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                  formData.faceRestoreFlag === 'true' ? 'bg-primary-600' : 'bg-gray-300'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    formData.faceRestoreFlag === 'true' ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </label>
            <p className="text-sm text-gray-500 mt-1">
              Enable face enhancement for better facial features
            </p>
          </div>

          {/* Upscale */}
          <div className="mb-4">
            <label className="flex items-center justify-between cursor-pointer">
              <span className="label mb-0">Background Upscale</span>
              <button
                type="button"
                onClick={() =>
                  handleInputChange(
                    'upscaleFlag',
                    formData.upscaleFlag === 'true' ? 'false' : 'true'
                  )
                }
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                  formData.upscaleFlag === 'true' ? 'bg-primary-600' : 'bg-gray-300'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    formData.upscaleFlag === 'true' ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </label>
            <p className="text-sm text-gray-500 mt-1">
              Upscale background using Real-ESRGAN
            </p>
          </div>

          {/* Upscale Value */}
          {formData.upscaleFlag === 'true' && (
            <div className="mb-4 ml-6">
              <label className="label">Upscale Value (1.0 - 4.0)</label>
              <input
                type="number"
                value={formData.upscaleValue}
                onChange={(e) => handleInputChange('upscaleValue', e.target.value)}
                min="1.0"
                max="4.0"
                step="0.1"
                className={`input-field ${errors.upscaleValue ? 'border-red-500' : ''}`}
              />
              {errors.upscaleValue && (
                <p className="mt-1 text-sm text-red-600">{errors.upscaleValue}</p>
              )}
            </div>
          )}

          {/* CLAHE */}
          <div className="mb-4">
            <label className="flex items-center justify-between cursor-pointer">
              <span className="label mb-0">CLAHE Enhancement</span>
              <button
                type="button"
                onClick={() =>
                  handleInputChange(
                    'claheFlag',
                    formData.claheFlag === 'true' ? 'false' : 'true'
                  )
                }
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                  formData.claheFlag === 'true' ? 'bg-primary-600' : 'bg-gray-300'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    formData.claheFlag === 'true' ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </label>
            <p className="text-sm text-gray-500 mt-1">
              Apply Contrast Limited Adaptive Histogram Equalization
            </p>
          </div>

          {/* Quality Mode */}
          <div className="mb-4">
            <label className="label mb-2">Processing Mode</label>
            <div className="grid grid-cols-2 gap-4">
              <button
                type="button"
                onClick={() => handleInputChange('qualityMode', 'quality')}
                className={`flex items-center justify-center px-4 py-3 border-2 rounded-lg transition-all ${
                  formData.qualityMode === 'quality'
                    ? 'border-primary-600 bg-primary-50 text-primary-700'
                    : 'border-gray-300 hover:border-gray-400 text-gray-700'
                }`}
              >
                Quality
              </button>
              <button
                type="button"
                onClick={() => handleInputChange('qualityMode', 'fast')}
                className={`flex items-center justify-center px-4 py-3 border-2 rounded-lg transition-all ${
                  formData.qualityMode === 'fast'
                    ? 'border-primary-600 bg-primary-50 text-primary-700'
                    : 'border-gray-300 hover:border-gray-400 text-gray-700'
                }`}
              >
                Fast
              </button>
            </div>
            <p className="text-sm text-gray-500 mt-1">
              {formData.qualityMode === 'quality' 
                ? 'Uses pipeline.py for higher quality processing (slower)'
                : 'Uses pipeline_colorful.py for faster processing (lower quality)'}
            </p>
          </div>
          </div>
        )}

        {/* Submit Button */}
        <div className="flex justify-end space-x-4 pt-4 border-t border-gray-200">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="btn-secondary"
            disabled={submitting}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="btn-primary flex items-center"
            disabled={submitting || nodes.length === 0}
          >
            {submitting ? (
              <>
                <Loader className="h-4 w-4 mr-2 animate-spin" />
                Creating...
              </>
            ) : (
              <>
                <Video className="h-4 w-4 mr-2" />
                Create Job
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  )
}

export default JobCreator

