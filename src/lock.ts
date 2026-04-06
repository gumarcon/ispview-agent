import fs from 'node:fs'
import path from 'node:path'
import { logger } from './logger.js'

const LOCK_FILE =
  process.env['AGENT_LOCK_FILE'] ?? path.resolve(process.cwd(), 'agent.lock')

export function acquireLock(): boolean {
  try {
    // O_EXCL garante criação atômica — falha se o arquivo já existir
    const fd = fs.openSync(LOCK_FILE, 'wx')
    fs.writeSync(fd, String(process.pid))
    fs.closeSync(fd)
    logger.info('Lock adquirido', { lockFile: LOCK_FILE, pid: process.pid })
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      // Verifica se o processo que detém o lock ainda está rodando
      try {
        const pidStr = fs.readFileSync(LOCK_FILE, 'utf-8').trim()
        const pid = parseInt(pidStr, 10)
        if (isNaN(pid)) throw new Error('PID inválido no arquivo de lock')
        process.kill(pid, 0) // Sinal 0 apenas verifica existência
        logger.warn('Agente já está rodando', { pid, lockFile: LOCK_FILE })
        return false
      } catch (killErr) {
        if ((killErr as NodeJS.ErrnoException).code === 'ESRCH') {
          // Processo morto — lock obsoleto
          logger.warn('Lock obsoleto encontrado, removendo', { lockFile: LOCK_FILE })
          fs.unlinkSync(LOCK_FILE)
          return acquireLock() // Retenta uma vez
        }
        throw killErr
      }
    }
    throw err
  }
}

export function releaseLock(): void {
  try {
    fs.unlinkSync(LOCK_FILE)
    logger.info('Lock liberado', { lockFile: LOCK_FILE })
  } catch {
    // Ignora — lock pode já ter sido removido
  }
}
