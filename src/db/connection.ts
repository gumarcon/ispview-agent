import mysql from 'mysql2/promise'
import { logger } from '../logger.js'

let pool: mysql.Pool | null = null

export function getMysqlPool(): mysql.Pool {
  if (!pool) {
    // exactOptionalPropertyTypes: undefined !== absent — use spread para omitir undefined
    const user = process.env['AGENT_MYSQL_USER']
    const password = process.env['AGENT_MYSQL_PASSWORD']
    const database = process.env['AGENT_MYSQL_DATABASE']

    pool = mysql.createPool({
      host: process.env['AGENT_MYSQL_HOST'] ?? 'localhost',
      port: parseInt(process.env['AGENT_MYSQL_PORT'] ?? '3306', 10),
      ...(user !== undefined ? { user } : {}),
      ...(password !== undefined ? { password } : {}),
      ...(database !== undefined ? { database } : {}),
      connectionLimit: 5,
      waitForConnections: true,
      queueLimit: 0,
      timezone: '+00:00',
    })
    logger.info('Pool MySQL criado', {
      host: process.env['AGENT_MYSQL_HOST'] ?? 'localhost',
      database: process.env['AGENT_MYSQL_DATABASE'],
    })
  }
  return pool
}

export async function closeMysqlPool(): Promise<void> {
  if (pool) {
    await pool.end()
    pool = null
    logger.info('Pool MySQL encerrado')
  }
}
