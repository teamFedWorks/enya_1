import axios from 'axios'
import FormData from 'form-data'

/**
 * Remote API Client
 * Connects to Python API server running in Docker containers
 */
export class RemoteAPIClient {
  constructor(node) {
    this.node = node

    // ✅ Default base URL
    this.baseURL = `http://${node.host}:${node.apiPort || 9090}`

    // Create axios client with chosen base URL
    this.client = axios.create({
      baseURL: this.baseURL,
      timeout: 10000, // 10s default
    })
  }

  async testConnection() {
    try {
      console.log(`[RemoteAPI] Testing connection to: ${this.baseURL}/health`)
      console.log(`[RemoteAPI] Node config:`, {
        host: this.node.host,
        apiPort: this.node.apiPort,
        baseURL: this.baseURL
      })
      
      const response = await axios.get(`${this.baseURL}/health`, { 
        timeout: 100000, // 100 seconds
        validateStatus: () => true 
      })
      
      console.log(`[RemoteAPI] Response status: ${response.status}`)
      console.log(`[RemoteAPI] Response data:`, JSON.stringify(response.data, null, 2))
      
      if (response.status === 200) {
        if (response.data && response.data.status === 'ok') {
          console.log(`[RemoteAPI] Connection test SUCCESS for ${this.baseURL}`)
          return true
        } else {
          console.error(`[RemoteAPI] Unexpected response format:`, response.data)
          return false
        }
      } else {
        console.error(`[RemoteAPI] HTTP status ${response.status} for ${this.baseURL}/health`)
        return false
      }
    } catch (error) {
      console.error(`[RemoteAPI] Connection test error for ${this.baseURL}:`, {
        message: error.message,
        code: error.code,
        response: error.response?.data,
        status: error.response?.status
      })
      
      if (error.code === 'ECONNREFUSED') {
        console.error(`[RemoteAPI] Connection refused to ${this.baseURL} - Is the API server running?`)
      } else if (error.code === 'ETIMEDOUT') {
        console.error(`[RemoteAPI] Connection timeout to ${this.baseURL} - Check network/VPN`)
      } else if (error.code === 'ENOTFOUND') {
        console.error(`[RemoteAPI] Host not found: ${this.node.host} - Check hostname/IP`)
      } else if (error.response) {
        console.error(`[RemoteAPI] HTTP error ${error.response.status}:`, error.response.data)
      } else {
        console.error(`[RemoteAPI] Connection test failed:`, error.message)
      }
      return false
    }
  }

  // --- everything else remains unchanged below ---

  async getStatus() {
    try {
      const response = await this.client.get('/status')
      return response.data
    } catch (error) {
      throw new Error(`Failed to get status: ${error.message}`)
    }
  }

  async getGpuStatus() {
    try {
      const response = await this.client.get('/gpu/status')
      return response.data
    } catch (error) {
      throw new Error(`Failed to get GPU status: ${error.message}`)
    }
  }

  async uploadFile(fileBuffer, filename, mimetype, onProgress) {
    const formData = new FormData()
    formData.append('file', fileBuffer, {
      filename: filename,
      contentType: mimetype,
    })

    const uploadUrl = `${this.baseURL}/upload`
    console.log(`[RemoteAPI] Uploading ${filename} (${(fileBuffer.length / 1024 / 1024).toFixed(2)}MB) to ${uploadUrl}`)

    try {
      const response = await axios.post(
        uploadUrl,
        formData,
        {
          headers: {
            ...formData.getHeaders(),
          },
          maxContentLength: Infinity,
          maxBodyLength: Infinity,
          timeout: 300000, // 5 mins
          onUploadProgress: (progressEvent) => {
            if (onProgress && progressEvent.total) {
              const percentCompleted = Math.round(
                (progressEvent.loaded * 100) / progressEvent.total
              )
              onProgress(percentCompleted)
            }
          },
        }
      )
      
      console.log(`[RemoteAPI] Upload response status: ${response.status}`)
      console.log(`[RemoteAPI] Upload response data:`, JSON.stringify(response.data, null, 2))
      
      if (!response.data || !response.data.path) {
        console.error(`[RemoteAPI] Upload succeeded but no path in response:`, response.data)
        throw new Error('Upload succeeded but no file path returned')
      }
      
      return response.data
    } catch (error) {
      console.error(`[RemoteAPI] Upload failed for ${filename}:`, {
        message: error.message,
        code: error.code,
        response: error.response?.data,
        status: error.response?.status,
        url: uploadUrl,
      })
      throw new Error(`Upload failed: ${error.response?.data?.error || error.message}`)
    }
  }

  async createJob(jobData) {
    try {
      const response = await this.client.post('/jobs', jobData)
      return response.data
    } catch (error) {
      throw new Error(`Failed to create job: ${error.message}`)
    }
  }

  async getJob(jobId) {
    try {
      const response = await this.client.get(`/jobs/${jobId}`)
      return response.data
    } catch (error) {
      throw new Error(`Failed to get job: ${error.message}`)
    }
  }

  async listJobs() {
    try {
      const response = await this.client.get('/jobs')
      return response.data.jobs || []
    } catch (error) {
      throw new Error(`Failed to list jobs: ${error.message}`)
    }
  }

  async cancelJob(jobId) {
    try {
      const response = await this.client.post(`/jobs/${jobId}/cancel`)
      return response.data
    } catch (error) {
      throw new Error(`Failed to cancel job: ${error.message}`)
    }
  }

  async downloadFile(filePath) {
    try {
      const response = await this.client.get('/download', {
        params: { path: filePath },
        responseType: 'stream',
      })
      return response
    } catch (error) {
      throw new Error(`Failed to download file: ${error.message}`)
    }
  }

  async downloadBatchZip(remoteJobId) {
    try {
      const response = await this.client.get(`/jobs/${remoteJobId}/batch_download`, {
        responseType: 'stream',
      })
      return response
    } catch (error) {
      throw new Error(`Failed to download batch zip: ${error.message}`)
    }
  }

  async uploadBatchCsv(fileBuffer, filename, targetPath) {
    const formData = new FormData()
    formData.append('file', fileBuffer, {
      filename,
      contentType: 'text/csv',
    })
    if (targetPath) {
      formData.append('targetPath', targetPath)
    }

    try {
      console.log(`[RemoteAPI] Uploading batch CSV ${filename} (${(fileBuffer.length / 1024).toFixed(2)}KB) to ${this.baseURL}/batch_csv/upload`)
      const response = await this.client.post('/batch_csv/upload', formData, {
        headers: {
          ...formData.getHeaders(),
        },
        maxContentLength: Infinity,
        maxBodyLength: Infinity,
        timeout: 60000, // 60 second timeout for large files
      })
      
      if (!response.data || (!response.data.path && !response.data.full_path)) {
        console.error(`[RemoteAPI] Upload response missing path:`, response.data)
        throw new Error('Upload succeeded but no path returned in response')
      }
      
      console.log(`[RemoteAPI] Batch CSV uploaded successfully:`, response.data)
      return response.data
    } catch (error) {
      const errorMsg = error.response?.data?.error || error.message
      const errorDetails = error.response?.data?.details || ''
      console.error(`[RemoteAPI] Batch CSV upload failed:`, {
        message: errorMsg,
        details: errorDetails,
        status: error.response?.status,
        url: `${this.baseURL}/batch_csv/upload`
      })
      throw new Error(`Failed to upload batch CSV: ${errorMsg}${errorDetails ? ` - ${errorDetails}` : ''}`)
    }
  }

  async listFiles() {
    try {
      const response = await this.client.get('/files')
      return response.data.files || []
    } catch (error) {
      throw new Error(`Failed to list files: ${error.message}`)
    }
  }
}
