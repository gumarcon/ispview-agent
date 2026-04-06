import type { ChurnDetailPayload, ChurnDetailRecord, ChurnCategory } from '../canonical.js'
import type mysql from 'mysql2/promise'
import { getMysqlPool } from '../db/connection.js'
import { httpClient } from '../http-client.js'
import { logger } from '../logger.js'

interface ChurnDetailRow {
  mes_cancelamento: string
  filial_id: number
  motivo_cancelamento: number | null
  quantidade: number
  mrr_perdido: string  // DECIMAL vem como string
  motivo_label: string | null
}

function buildQuery(excludeIds: number[]): string {
  const inList = excludeIds.length > 0 ? excludeIds.map(() => '?').join(',') : '0'

  return `
SELECT
  DATE_FORMAT(cc.data_cancelamento, '%Y-%m') AS mes_cancelamento,
  cc.id_filial                               AS filial_id,
  CASE
    WHEN cc.motivo_cancelamento IS NULL OR cc.motivo_cancelamento = 0
      THEN NULL
    WHEN cc.motivo_cancelamento IN (${inList})
      THEN -1
    ELSE cc.motivo_cancelamento
  END                                        AS motivo_cancelamento,
  COUNT(*)                                   AS quantidade,
  SUM(COALESCE(vc.valor_contrato, 0))        AS mrr_perdido,
  m.descricao                                AS motivo_label
FROM cliente_contrato cc
LEFT JOIN vd_contratos vc  ON vc.id = cc.id_vd_contrato
LEFT JOIN motivos_inativacao_produto m ON m.id = cc.motivo_cancelamento
WHERE cc.status = 'I'
  AND cc.data_cancelamento IS NOT NULL
  AND cc.data_cancelamento >= DATE_SUB(CURDATE(), INTERVAL 13 MONTH)
  AND cc.id_cliente NOT IN (1, 2)
GROUP BY
  DATE_FORMAT(cc.data_cancelamento, '%Y-%m'),
  cc.id_filial,
  CASE
    WHEN cc.motivo_cancelamento IS NULL OR cc.motivo_cancelamento = 0 THEN NULL
    WHEN cc.motivo_cancelamento IN (${inList}) THEN -1
    ELSE cc.motivo_cancelamento
  END,
  m.descricao
ORDER BY mes_cancelamento DESC, filial_id
`
}

function getCategoria(motivoCancelamento: number | null, excludeIds: number[]): ChurnCategory {
  if (motivoCancelamento === null) return 'SEM_MOTIVO'
  if (motivoCancelamento === -1) return 'INVOLUNTARIO'
  return 'VOLUNTARIO'
}

export async function runChurnDetail(osChurnMotivosExclude: number[]): Promise<void> {
  logger.info('Iniciando módulo CHURN_DETAIL', { osChurnMotivosExclude })

  const pool = getMysqlPool()
  const query = buildQuery(osChurnMotivosExclude)
  const params = osChurnMotivosExclude.length > 0
    ? [...osChurnMotivosExclude, ...osChurnMotivosExclude]  // dois IN na query
    : []

  const [rows] = await (pool as mysql.Pool).query<mysql.RowDataPacket[]>(query, params)
  const typedRows = rows as unknown as ChurnDetailRow[]
  logger.info('Query churn_detail concluída', { rows: typedRows.length })

  // Agrega por mes + filial + categoria, pegando o motivo mais frequente por grupo
  type Key = string
  const grouped = new Map<Key, {
    mes: string
    filialId: string
    categoria: ChurnCategory
    quantidade: number
    mrrPerdido: number
    motivoCount: Map<string, number>
  }>()

  for (const row of typedRows) {
    if (!row.mes_cancelamento) continue
    const categoria = getCategoria(row.motivo_cancelamento, osChurnMotivosExclude)
    const key: Key = `${row.mes_cancelamento}|${row.filial_id}|${categoria}`

    const existing = grouped.get(key)
    const qtd = Number(row.quantidade)
    const mrr = Number(row.mrr_perdido ?? 0)
    const label = row.motivo_label
      ?? (row.motivo_cancelamento !== null && row.motivo_cancelamento !== -1
        ? `Motivo ${row.motivo_cancelamento}`
        : null)

    if (existing) {
      existing.quantidade += qtd
      existing.mrrPerdido += mrr
      if (label) {
        existing.motivoCount.set(label, (existing.motivoCount.get(label) ?? 0) + qtd)
      }
    } else {
      const motivoCount = new Map<string, number>()
      if (label) motivoCount.set(label, qtd)
      grouped.set(key, {
        mes: row.mes_cancelamento,
        filialId: String(row.filial_id),
        categoria,
        quantidade: qtd,
        mrrPerdido: mrr,
        motivoCount,
      })
    }
  }

  const records: ChurnDetailRecord[] = Array.from(grouped.values()).map((g) => {
    // Motivo mais frequente no grupo
    let motivoPrincipal: string | undefined
    let maxQtd = 0
    for (const [label, qtd] of g.motivoCount.entries()) {
      if (qtd > maxQtd) { maxQtd = qtd; motivoPrincipal = label }
    }

    return {
      mes: g.mes,
      filialId: g.filialId,
      categoria: g.categoria,
      quantidade: g.quantidade,
      mrrPerdido: Math.round(g.mrrPerdido * 100) / 100,
      ...(motivoPrincipal ? { motivoPrincipal } : {}),
    }
  })

  const payload: ChurnDetailPayload = {
    records,
    totalCount: records.length,
    generatedAt: new Date().toISOString(),
  }

  const response = await httpClient.post('/ingest/CHURN_DETAIL', payload)
  logger.info('CHURN_DETAIL sincronizado', {
    syncLogId: response.data.syncLogId,
    status: response.data.status,
    records: records.length,
  })
}
