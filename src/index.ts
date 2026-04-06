import { acquireLock, releaseLock } from './lock.js'
import { logger } from './logger.js'
import { modules } from './modules/index.js'
import { runSupport } from './modules/support.js'
import { runContratosComercial } from './modules/contratos-comercial.js'
import { runNegociacoesCrm } from './modules/negociacoes-crm.js'
import { runScoreChurn } from './modules/score-churn.js'
import { runAcaoProativa } from './modules/acao-proativa.js'
import { runCustomerJourney } from './modules/customer-journey.js'
import { runChurnDetail } from './modules/churn-detail.js'
import { closeMysqlPool } from './db/connection.js'
import { httpClient } from './http-client.js'

// ---------------------------------------------------------------------------
// Configuração do tenant — buscada via GET /config antes de rodar os módulos
// ---------------------------------------------------------------------------

interface AgentConfig {
  tenantId: string
  osSupportIds: number[]
  osCancellationIds: number[]
  osExcludeIds: number[]
  osRetentionIds: number[]
  osChurnMotivosExclude: number[]
}

async function fetchAgentConfig(): Promise<AgentConfig> {
  const response = await httpClient.get<AgentConfig>('/config')
  return response.data
}

// ---------------------------------------------------------------------------
// runAgent — lógica de execução reutilizável (usado pelo cron e pelo one-shot)
// ---------------------------------------------------------------------------

export async function runAgent(): Promise<{ hadErrors: boolean }> {
  logger.info('ISPView Agent iniciando', { version: process.env['npm_package_version'] ?? 'dev' })

  if (!acquireLock()) {
    logger.info('Execução cancelada — outra instância já está rodando')
    return { hadErrors: false }
  }

  const results: Array<{ module: string; status: 'ok' | 'error'; error?: string }> = []

  try {
    // Busca configuração do tenant antes de rodar os módulos
    let config: AgentConfig
    try {
      config = await fetchAgentConfig()
      logger.info('Configuração do tenant obtida', {
        tenantId: config.tenantId,
        osSupportIds: config.osSupportIds,
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logger.error('Falha ao buscar configuração do tenant — abortando', { error: message })
      return { hadErrors: true }
    }

    // Módulos estáticos (sem parâmetros de configuração)
    for (const mod of modules) {
      logger.info(`Executando módulo: ${mod.name}`)
      try {
        await mod.run()
        results.push({ module: mod.name, status: 'ok' })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        logger.error(`Módulo ${mod.name} falhou`, { error: message })
        results.push({ module: mod.name, status: 'error', error: message })
      }
    }

    // Módulo SUPPORT — requer setorN1 e setorN3 do OnboardingConfig
    if (config.osSupportIds.length >= 2) {
      const setorN1 = config.osSupportIds[0]!
      const setorN3 = config.osSupportIds[1]!
      logger.info('Executando módulo: SUPPORT', { setorN1, setorN3 })
      try {
        await runSupport(setorN1, setorN3)
        results.push({ module: 'SUPPORT', status: 'ok' })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        logger.error('Módulo SUPPORT falhou', { error: message })
        results.push({ module: 'SUPPORT', status: 'error', error: message })
      }
    } else {
      logger.warn('Módulo SUPPORT ignorado — osSupportIds não configurado (requer pelo menos 2 IDs)')
    }

    // Módulos Comercial
    for (const [name, fn] of [
      ['CONTRATOS_COMERCIAL', () => runContratosComercial(config.osChurnMotivosExclude ?? [])],
      ['CHURN_DETAIL', () => runChurnDetail(config.osChurnMotivosExclude ?? [])],
      ['NEGOCIACOES_CRM', () => runNegociacoesCrm()],
    ] as Array<[string, () => Promise<void>]>) {
      logger.info(`Executando módulo: ${name}`)
      try {
        await fn()
        results.push({ module: name, status: 'ok' })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        logger.error(`Módulo ${name} falhou`, { error: message })
        results.push({ module: name, status: 'error', error: message })
      }
    }

    // Módulos CS — requerem IDs de configuração
    if (config.osExcludeIds.length > 0 && config.osCancellationIds.length > 0) {
      logger.info('Executando módulos CS', {
        osExcludeIds: config.osExcludeIds.length,
        osCancellationIds: config.osCancellationIds.length,
      })
      for (const [name, fn] of [
        ['SCORE_CHURN', () => runScoreChurn(config.osExcludeIds, config.osCancellationIds)],
        ['ACAO_PROATIVA', () => runAcaoProativa(config.osExcludeIds, config.osCancellationIds)],
      ] as Array<[string, () => Promise<void>]>) {
        logger.info(`Executando módulo: ${name}`)
        try {
          await fn()
          results.push({ module: name, status: 'ok' })
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          logger.error(`Módulo ${name} falhou`, { error: message })
          results.push({ module: name, status: 'error', error: message })
        }
      }
    } else {
      logger.warn('Módulos CS ignorados — osExcludeIds ou osCancellationIds não configurados')
    }

    if (config.osExcludeIds.length > 0 && config.osRetentionIds.length > 0) {
      logger.info('Executando módulo: CUSTOMER_JOURNEY')
      try {
        await runCustomerJourney(config.osRetentionIds, config.osExcludeIds)
        results.push({ module: 'CUSTOMER_JOURNEY', status: 'ok' })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        logger.error('Módulo CUSTOMER_JOURNEY falhou', { error: message })
        results.push({ module: 'CUSTOMER_JOURNEY', status: 'error', error: message })
      }
    } else {
      logger.warn('Módulo CUSTOMER_JOURNEY ignorado — osExcludeIds ou osRetentionIds não configurados')
    }

    const failed = results.filter((r) => r.status === 'error')
    if (failed.length > 0) {
      logger.warn('Agente concluído com erros parciais', { failed })
      return { hadErrors: true }
    }

    logger.info('Agente concluído com sucesso', {
      modules: results.map((r) => r.module),
    })
    return { hadErrors: false }
  } finally {
    await closeMysqlPool()
    releaseLock()
  }
}

// ---------------------------------------------------------------------------
// One-shot: executa uma vez e sai (modo padrão / CI / execução manual)
// Não roda quando index.ts é importado como módulo pelo cron.ts
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const { hadErrors } = await runAgent()
  process.exit(hadErrors ? 1 : 0)
}

// Não executa automaticamente quando importado pelo cron.ts (AGENT_MODE=cron)
if (process.env['AGENT_MODE'] !== 'cron') {
  main().catch((err) => {
    logger.error('Erro fatal no agente', { error: err instanceof Error ? err.message : String(err) })
    process.exit(1)
  })
}
