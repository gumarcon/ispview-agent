import type mysql from 'mysql2/promise'
import type { InadimplenciaPayload, BlocksPayload } from '../canonical.js'
import { getMysqlPool } from '../db/connection.js'
import { httpClient } from '../http-client.js'
import { logger } from '../logger.js'

// ---------------------------------------------------------------------------
// Tipos das linhas retornadas pelo MySQL
// ---------------------------------------------------------------------------

interface InadimplenciaRow {
  id_filial: number
  contratos_inadimplentes: number
  titulos_em_aberto: number
  valor_total_aberto: number
  dias_atraso_medio: number
}

interface BlocksRow {
  id_filial: number
  status_internet: string
  total: number
}

// ---------------------------------------------------------------------------
// Labels dos status_internet
// ---------------------------------------------------------------------------

const STATUS_LABELS: Record<string, string> = {
  FA: 'Financeiro em Atraso',
  CM: 'Bloqueio Manual',
  CA: 'Cancelado pelo Assinante',
  CE: 'Cancelado pela Empresa',
  AA: 'Aguardando Ativação',
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

const QUERY_INADIMPLENCIA = `
SELECT
  cc.id_filial,
  COUNT(DISTINCT fa.id_contrato) AS contratos_inadimplentes,
  COUNT(fa.id)                   AS titulos_em_aberto,
  ROUND(SUM(fa.valor_aberto), 2) AS valor_total_aberto,
  ROUND(AVG(DATEDIFF(CURDATE(), fa.data_vencimento)), 0) AS dias_atraso_medio
FROM fn_areceber fa
JOIN cliente_contrato cc ON cc.id = fa.id_contrato
WHERE fa.status = 'A'
  AND fa.data_vencimento < CURDATE()
  AND fa.valor_aberto > 0
  AND cc.status = 'A'
GROUP BY cc.id_filial
ORDER BY cc.id_filial
`

const QUERY_BLOCKS = `
SELECT
  cc.id_filial,
  cc.status_internet,
  COUNT(*) AS total
FROM cliente_contrato cc
WHERE cc.status = 'A'
  AND cc.status_internet IN ('CM','CA','CE','FA','AA')
GROUP BY cc.id_filial, cc.status_internet
ORDER BY cc.id_filial, cc.status_internet
`

// ---------------------------------------------------------------------------
// Módulo principal
// ---------------------------------------------------------------------------

export async function runSnapshotFinanceiro(): Promise<void> {
  logger.info('Iniciando módulo SNAPSHOT_FINANCEIRO (INADIMPLENCIA + BLOCKS_CURRENT)')
  const startedAt = Date.now()

  const pool = getMysqlPool()

  const [[inadRows], [blocksRows]] = await Promise.all([
    (pool as mysql.Pool).execute<mysql.RowDataPacket[]>(QUERY_INADIMPLENCIA),
    (pool as mysql.Pool).execute<mysql.RowDataPacket[]>(QUERY_BLOCKS),
  ])

  logger.info('Queries concluídas', {
    inadimplencia: inadRows.length,
    bloqueios: blocksRows.length,
  })

  const generatedAt = new Date().toISOString()

  const inadimplenciaPayload: InadimplenciaPayload = {
    records: (inadRows as InadimplenciaRow[]).map((r) => ({
      filialId: String(r.id_filial),
      contratosInadimplentes: Number(r.contratos_inadimplentes),
      titulosEmAberto: Number(r.titulos_em_aberto),
      valorTotalAberto: Number(r.valor_total_aberto),
      diasAtrasoMedio: Number(r.dias_atraso_medio),
    })),
    totalCount: inadRows.length,
    generatedAt,
  }

  const blocksPayload: BlocksPayload = {
    records: (blocksRows as BlocksRow[]).map((r) => ({
      filialId: String(r.id_filial),
      statusInternet: r.status_internet,
      statusLabel: STATUS_LABELS[r.status_internet] ?? r.status_internet,
      total: Number(r.total),
    })),
    totalCount: blocksRows.length,
    generatedAt,
  }

  const sends = [
    { module: 'INADIMPLENCIA', payload: inadimplenciaPayload },
    { module: 'BLOCKS_CURRENT', payload: blocksPayload },
  ] as const

  const results = await Promise.allSettled(
    sends.map(({ module, payload }) =>
      httpClient.post<{ syncLogId: string; status: string }>(`/ingest/${module}`, payload),
    ),
  )

  for (let i = 0; i < results.length; i++) {
    const result = results[i]!
    const { module } = sends[i]!
    if (result.status === 'fulfilled') {
      logger.info(`${module} sincronizado`, {
        syncLogId: result.value.data.syncLogId,
        status: result.value.data.status,
        records: sends[i]!.payload.totalCount,
      })
    } else {
      const err = result.reason
      logger.error(`Falha ao enviar ${module}`, {
        error: err instanceof Error ? err.message : String(err),
        responseStatus: (err as { response?: { status?: number } })?.response?.status,
        responseBody: (err as { response?: { data?: unknown } })?.response?.data,
      })
    }
  }

  const failures = results.filter((r) => r.status === 'rejected').length
  if (failures > 0) {
    throw new Error(`SNAPSHOT_FINANCEIRO: ${failures} de ${results.length} envios falharam`)
  }

  logger.info('SNAPSHOT_FINANCEIRO concluído', {
    durationMs: Date.now() - startedAt,
    inadimplenciaRows: inadRows.length,
    blocksRows: blocksRows.length,
  })
}
