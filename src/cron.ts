import { schedule } from 'node-cron'
import { runAgent } from './index.js'
import { logger } from './logger.js'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Retorna a data da próxima execução às 05:00 no fuso de Brasília */
function nextExecLabel(): string {
  const now = new Date()

  // Hora atual em Brasília
  const brtParts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(now)

  const hour = Number(brtParts.find((p) => p.type === 'hour')?.value ?? 0)
  const minute = Number(brtParts.find((p) => p.type === 'minute')?.value ?? 0)

  // Se já passou das 5h hoje, próxima execução é amanhã
  const daysAhead = hour > 5 || (hour === 5 && minute > 0) ? 1 : 0

  const nextDate = new Date(now)
  nextDate.setDate(nextDate.getDate() + daysAhead)

  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(nextDate) + ' 05:00'
}

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------

logger.info('Agente em modo daemon — aguardando cron', {
  expressao: '0 5 * * *',
  timezone: 'America/Sao_Paulo',
  proximaExecucao: nextExecLabel(),
})

schedule(
  '0 5 * * *',
  async () => {
    const inicio = new Date()
    logger.info('Execução iniciada pelo cron', {
      timestamp: inicio.toISOString(),
    })

    try {
      const { hadErrors } = await runAgent()
      logger.info('Execução concluída pelo cron', {
        durationMs: Date.now() - inicio.getTime(),
        hadErrors,
      })
    } catch (err) {
      // Loga o erro mas não derruba o processo — próxima execução continua agendada
      logger.error('Execução do cron falhou com erro inesperado', {
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - inicio.getTime(),
      })
    }
  },
  { timezone: 'America/Sao_Paulo' },
)
