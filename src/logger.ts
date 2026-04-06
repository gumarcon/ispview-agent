import winston from 'winston'
import DailyRotateFile from 'winston-daily-rotate-file'
import path from 'node:path'

const logsDir = path.resolve(process.cwd(), 'logs')

export const logger = winston.createLogger({
  level: process.env['LOG_LEVEL'] ?? 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json(),
  ),
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.printf(({ timestamp, level, message, ...meta }) => {
          const metaStr = Object.keys(meta).length ? ' ' + JSON.stringify(meta) : ''
          return `${String(timestamp)} [${level}] ${String(message)}${metaStr}`
        }),
      ),
    }),
    new DailyRotateFile({
      dirname: logsDir,
      filename: 'agent-%DATE%.log',
      datePattern: 'YYYY-MM-DD',
      maxFiles: '14d',
      zippedArchive: true,
    }),
  ],
})
