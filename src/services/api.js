import axios from 'axios'

const API_BASE_URL = '/api'

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 30000,
})

// Jobs API
export const jobsAPI = {
  getAll: () => api.get('/jobs'),
  getById: (id) => api.get(`/jobs/${id}`),
  create: (jobData, options = {}) => {
    const params = new URLSearchParams()
    if (options.mode) {
      params.set('mode', options.mode)
    }
    const suffix = params.toString() ? `?${params.toString()}` : ''
    return api.post(`/jobs${suffix}`, jobData)
  },
  createRapidRestore: (jobData) => jobsAPI.create(jobData, { mode: 'rapid_restore' }),
  createBatchCsv: (jobData) => jobsAPI.create(jobData, { mode: 'batch_csv' }),
  cancel: (id) => api.post(`/jobs/${id}/cancel`),
  sync: (id) => api.post(`/jobs/${id}/sync`),
  delete: (id) => api.delete(`/jobs/${id}`),
  getParts: (id) => api.get(`/jobs/${id}/parts`),
  uploadBatchCsv: (file, nodeId, targetPath) => {
    const data = new FormData()
    data.append('file', file)
    if (nodeId) data.append('nodeId', nodeId)
    if (targetPath) data.append('targetPath', targetPath)
    return api.post('/batch-csv/upload', data, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
  },
  downloadBatchSample: () =>
    api.get('/batch-csv/sample', {
      responseType: 'blob',
    }),
}

// Nodes API
export const nodesAPI = {
  getAll: () => api.get('/nodes'),
  getById: (id) => api.get(`/nodes/${id}`),
  add: (nodeData) => api.post('/nodes', nodeData),
  update: (id, nodeData) => api.put(`/nodes/${id}`, nodeData),
  delete: (id) => api.delete(`/nodes/${id}`),
  test: (id) => api.post(`/nodes/${id}/test`),
  verify: (id) => api.post(`/nodes/${id}/verify`),
  getGpuStatus: (id) => api.get(`/nodes/${id}/gpu`),
}

export default api

