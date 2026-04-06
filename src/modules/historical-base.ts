import type mysql from 'mysql2/promise'
import type { ActiveBasePayload, MrrPayload, ChurnPayload } from '../canonical.js'
import { getMysqlPool } from '../db/connection.js'
import { httpClient } from '../http-client.js'
import { logger } from '../logger.js'

// ---------------------------------------------------------------------------
// Tipos das linhas retornadas pelo MySQL
// ---------------------------------------------------------------------------

interface BaseRow {
  mes: string
  id_filial: number
  contratos_ativos: number
  novos_contratos: number
  cancelamentos_reais: number
  crescimento_liquido: number
}

interface MrrRow {
  mes: string
  id_filial: number
  mrr: number
  total_contratos: number
  ticket_medio: number
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Formata Date como 'YYYY-MM-DD' sem depender de timezone */
function toDateStr(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  return `${y}-${m}-01`
}

/** Calcula o primeiro dia do mês seguinte a uma string 'YYYY-MM-DD' */
function nextMonthStr(dateStr: string): string {
  const [y, m] = dateStr.split('-').map(Number) as [number, number]
  const next = new Date(y, m, 1) // mês é 0-based, m já está 1-based → avança um mês
  return toDateStr(next)
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

const QUERY_BASE = `
WITH RECURSIVE meses AS (
  SELECT STR_TO_DATE(?, '%Y-%m-%d') AS mes
  UNION ALL
  SELECT DATE_ADD(mes, INTERVAL 1 MONTH)
  FROM meses
  WHERE mes < STR_TO_DATE(?, '%Y-%m-%d')
),
base AS (
  SELECT
    DATE_FORMAT(m.mes, '%Y-%m')  AS mes,
    cc.id_filial,
    COUNT(DISTINCT CASE
      WHEN cc.status = 'A'
        AND cc.data_ativacao <= LAST_DAY(m.mes)
      THEN cc.id END
    ) AS contratos_ativos,
    COUNT(DISTINCT CASE
      WHEN cc.status = 'A'
        AND DATE_FORMAT(cc.data_ativacao, '%Y-%m') = DATE_FORMAT(m.mes, '%Y-%m')
      THEN cc.id END
    ) AS novos_contratos,
    COUNT(DISTINCT CASE
      WHEN cc.status IN ('I','D')
        AND NULLIF(cc.data_cancelamento, '0000-00-00') IS NOT NULL
        AND DATE_FORMAT(cc.data_cancelamento, '%Y-%m') = DATE_FORMAT(m.mes, '%Y-%m')
        AND NOT EXISTS (
          SELECT 1 FROM cliente_contrato cc2
          WHERE cc2.id_cliente = cc.id_cliente
            AND cc2.id != cc.id
            AND cc2.status = 'A'
            AND cc2.data_ativacao BETWEEN
              DATE_SUB(cc.data_cancelamento, INTERVAL 30 DAY)
              AND DATE_ADD(cc.data_cancelamento, INTERVAL 30 DAY)
        )
      THEN cc.id END
    ) AS cancelamentos_reais
  FROM meses m
  CROSS JOIN cliente_contrato cc
  WHERE cc.data_ativacao IS NOT NULL
  GROUP BY DATE_FORMAT(m.mes, '%Y-%m'), cc.id_filial
)
SELECT
  mes,
  id_filial,
  contratos_ativos,
  novos_contratos,
  cancelamentos_reais,
  (novos_contratos - cancelamentos_reais) AS crescimento_liquido
FROM base
ORDER BY mes, id_filial
`

const QUERY_MRR = `
SELECT
  DATE_FORMAT(fa.pagamento_data, '%Y-%m')                                  AS mes,
  cc.id_filial,
  ROUND(SUM(fa.valor), 2)                                                  AS mrr,
  COUNT(DISTINCT fa.id_contrato)                                           AS total_contratos,
  ROUND(SUM(fa.valor) / NULLIF(COUNT(DISTINCT fa.id_contrato), 0), 2)     AS ticket_medio
FROM fn_areceber fa
JOIN cliente_contrato cc ON cc.id = fa.id_contrato
WHERE fa.status = 'R'
  AND fa.pagamento_data >= ?
  AND fa.pagamento_data <  ?
  AND fa.id_contrato IS NOT NULL
GROUP BY DATE_FORMAT(fa.pagamento_data, '%Y-%m'), cc.id_filial
ORDER BY mes, cc.id_filial
`

// ---------------------------------------------------------------------------
// Processamento de churn a partir dos dados de base
// ---------------------------------------------------------------------------

function buildChurnRecords(baseRows: BaseRow[]): ChurnPayload['records'] {
  // Agrupar por filial, ordenado por mês
  const byFilial = new Map<number, BaseRow[]>()
  for (const row of baseRows) {
    const list = byFilial.get(row.id_filial) ?? []
    list.push(row)
    byFilial.set(row.id_filial, list)
  }

  const result: ChurnPayload['records'] = []

  for (const rows of byFilial.values()) {
    // rows já chegam ordenadas por mes (ORDER BY mes, id_filial na query)
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!
      const prevAtivos = i === 0 ? 0 : (rows[i - 1]!.contratos_ativos)
      const churnRate =
        prevAtivos > 0
          ? Math.round((row.cancelamentos_reais / prevAtivos) * 10000) / 100 // 2 casas
          : 0

      result.push({
        mes: row.mes,
        filialId: String(row.id_filial),
        cancelamentos: row.cancelamentos_reais,
        contratosInicioMes: prevAtivos,
        churnRate,
      })
    }
  }

  return result
}

// ---------------------------------------------------------------------------
// Módulo principal
// ---------------------------------------------------------------------------

export async function runHistoricalBase(): Promise<void> {
  logger.info('Iniciando módulo HISTORICAL_BASE (ACTIVE_BASE + MRR + CHURN_CURRENT)')
  const startedAt = Date.now()

  // Período: últimos 12 meses (primeiro do mês passado → 11 meses atrás)
  const now = new Date()
  const mesFim = new Date(now.getFullYear(), now.getMonth() - 1, 1)
  const mesIni = new Date(mesFim.getFullYear(), mesFim.getMonth() - 11, 1)
  const mesIniStr = toDateStr(mesIni)
  const mesFimStr = toDateStr(mesFim)
  const mesFimProxStr = nextMonthStr(mesFimStr)

  logger.info('Período do histórico', { mesIni: mesIniStr, mesFim: mesFimProxStr })

  const pool = getMysqlPool()

  // ---- Query 1: base ativa ------------------------------------------------
  const [baseRows] = await (pool as mysql.Pool).execute<mysql.RowDataPacket[]>(
    QUERY_BASE,
    [mesIniStr, mesFimProxStr],
  )

  logger.info('Query base ativa concluída', { rows: baseRows.length })

  // ---- Query 2: MRR -------------------------------------------------------
  const [mrrRows] = await (pool as mysql.Pool).execute<mysql.RowDataPacket[]>(
    QUERY_MRR,
    [mesIniStr, mesFimProxStr],
  )

  logger.info('Query MRR concluída', { rows: mrrRows.length })

  // ---- Montar payloads ----------------------------------------------------
  const generatedAt = new Date().toISOString()

  const activeBasePayload: ActiveBasePayload = {
    records: (baseRows as BaseRow[]).map((r) => ({
      mes: r.mes,
      filialId: String(r.id_filial),
      contratosAtivos: Number(r.contratos_ativos),
      novosContratos: Number(r.novos_contratos),
      cancelamentos: Number(r.cancelamentos_reais),
      crescimentoLiquido: Number(r.crescimento_liquido),
    })),
    totalCount: baseRows.length,
    generatedAt,
  }

  const mrrPayload: MrrPayload = {
    records: (mrrRows as MrrRow[]).map((r) => ({
      mes: r.mes,
      filialId: String(r.id_filial),
      mrr: Number(r.mrr),
      ticketMedio: Number(r.ticket_medio),
      totalContratos: Number(r.total_contratos),
    })),
    totalCount: mrrRows.length,
    generatedAt,
  }

  const churnRecords = buildChurnRecords(baseRows as BaseRow[])
  const churnPayload: ChurnPayload = {
    records: churnRecords,
    totalCount: churnRecords.length,
    generatedAt,
  }

  // ---- Enviar os 3 POSTs (independentes) ----------------------------------
  const sends = [
    { module: 'ACTIVE_BASE', payload: activeBasePayload },
    { module: 'MRR', payload: mrrPayload },
    { module: 'CHURN_CURRENT', payload: churnPayload },
  ] as const

  const results = await Promise.allSettled(
    sends.map(({ module, payload }) =>
      httpClient.post<{ syncLogId: string; status: string }>(`/ingest/${module}`, payload),
    ),
  )

  const durationMs = Date.now() - startedAt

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
        responseStatus: (err as any)?.response?.status,
        responseBody: (err as any)?.response?.data,
      })
    }
  }

  const failures = results.filter((r) => r.status === 'rejected').length
  if (failures > 0) {
    throw new Error(`HISTORICAL_BASE: ${failures} de ${results.length} envios falharam`)
  }

  logger.info('HISTORICAL_BASE concluído', {
    durationMs,
    baseRows: baseRows.length,
    mrrRows: mrrRows.length,
    churnRows: churnRecords.length,
  })
}
