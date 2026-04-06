import axios from 'axios'
import axiosRetry from 'axios-retry'
import { logger } from './logger.js'

const BASE_URL = process.env['API_BASE_URL'] ?? 'http://localhost:3001'
const AGENT_TOKEN = process.env['AGENT_TOKEN']

if (!AGENT_TOKEN) {
  throw new Error('Variável de ambiente AGENT_TOKEN é obrigatória')
}

export const httpClient = axios.create({
  baseURL: BASE_URL,
  timeout: 120_000,
  headers: {
    Authorization: `Bearer ${AGENT_TOKEN}`,
    'Content-Type': 'application/json',
  },
})

axiosRetry(httpClient, {
  retries: 3,
  retryDelay: axiosRetry.exponentialDelay, // 1s → 2s → 4s
  retryCondition: (error) => {
    return (
      axiosRetry.isNetworkOrIdempotentRequestError(error) ||
      (error.response !== undefined && error.response.status >= 500)
    )
  },
  onRetry: (retryCount, error) => {
    logger.warn('Tentativa de retry', {
      attempt: retryCount,
      url: error.config?.url,
      status: error.response?.status,
      message: error.message,
    })
  },
})
