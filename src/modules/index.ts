import { runHistoricalBase } from './historical-base.js'
import { runSnapshotFinanceiro } from './snapshot-financeiro.js'

export interface AgentModule {
  name: string
  run: () => Promise<void>
}

/**
 * Registry de módulos do agente.
 * Cada módulo é executado de forma independente — a falha de um não
 * bloqueia os demais (tratado no orquestrador principal).
 */
export const modules: AgentModule[] = [
  {
    name: 'HISTORICAL_BASE',
    run: runHistoricalBase,
  },
  {
    name: 'SNAPSHOT_FINANCEIRO',
    run: runSnapshotFinanceiro,
  },
]
