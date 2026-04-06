import type mysql from 'mysql2/promise'
import type { ContratoComercialPayload, ContratoComercialRecord } from '../canonical.js'
import { getMysqlPool } from '../db/connection.js'
import { httpClient } from '../http-client.js'
import { logger } from '../logger.js'

// ---------------------------------------------------------------------------
// Tipos das linhas retornadas pelo MySQL
// ---------------------------------------------------------------------------

interface ContratoRow {
  contrato_id: number
  cliente_id: number
  filial_id: number
  vendedor_id: number | null
  vendedor_nome: string | null
  ativador_id: number | null
  ativador_nome: string | null
  status: string
  plano: string | null
  mrr_contrato: string  // DECIMAL vem como string no mysql2
  mes_contrato: string | null
  data_contrato: Date | null
  mes_ativacao: string | null
  mes_cancelamento: string | null
  data_ativacao: Date | null
  data_cancelamento: Date | null
  is_reativacao: number
  is_churn_real: number
}

// ---------------------------------------------------------------------------
// Query — adapta a cláusula is_churn_real conforme lista de exclusão
// ---------------------------------------------------------------------------

function buildQuery(excludeIds: number[]): string {
  const churnRealExpr =
    excludeIds.length > 0
      ? `CASE WHEN cc.status = 'I'
          AND (cc.motivo_cancelamento NOT IN (${excludeIds.map(() => '?').join(',')})
               OR cc.motivo_cancelamento IS NULL)
         THEN 1 ELSE 0 END`
      : `CASE WHEN cc.status = 'I' THEN 1 ELSE 0 END`

  return `
SELECT
  cc.id                                         AS contrato_id,
  cc.id_cliente                                 AS cliente_id,
  cc.id_filial                                  AS filial_id,
  cc.id_vendedor                                AS vendedor_id,
  fv.nome                                       AS vendedor_nome,
  cc.id_vendedor_ativ                           AS ativador_id,
  fa.nome                                       AS ativador_nome,
  cc.status,
  vc.nome                                       AS plano,
  COALESCE(vc.valor_contrato, 0)                AS mrr_contrato,
  DATE_FORMAT(cc.data, '%Y-%m')                 AS mes_contrato,
  cc.data                                       AS data_contrato,
  DATE_FORMAT(cc.data_ativacao, '%Y-%m')        AS mes_ativacao,
  DATE_FORMAT(cc.data_cancelamento, '%Y-%m')    AS mes_cancelamento,
  cc.data_ativacao,
  cc.data_cancelamento,
  CASE WHEN EXISTS (
    SELECT 1 FROM cliente_contrato cc_ant
    WHERE cc_ant.id_cliente = cc.id_cliente
      AND cc_ant.status    = 'I'
      AND cc_ant.data_cancelamento < cc.data_ativacao
      AND cc_ant.id != cc.id
  ) THEN 1 ELSE 0 END                           AS is_reativacao,
  ${churnRealExpr}                              AS is_churn_real
FROM cliente_contrato cc
LEFT JOIN vendedor fv       ON fv.id  = cc.id_vendedor
LEFT JOIN vendedor fa       ON fa.id  = cc.id_vendedor_ativ
LEFT JOIN vd_contratos vc  ON vc.id  = cc.id_vd_contrato
WHERE cc.data >= DATE_SUB(CURDATE(), INTERVAL 13 MONTH)
  AND cc.data > '2020-01-01'
  AND cc.id_cliente NOT IN (1, 2)
ORDER BY cc.data DESC
`
}

function toIso(d: Date | string | null): string | null {
  if (!d) return null
  const dt = d instanceof Date ? d : new Date(d)
  return isNaN(dt.getTime()) ? null : dt.toISOString()
}

// ---------------------------------------------------------------------------
// Módulo principal
// ---------------------------------------------------------------------------

export async function runContratosComercial(osChurnMotivosExclude: number[]): Promise<void> {
  logger.info('Iniciando módulo CONTRATOS_COMERCIAL', { osChurnMotivosExclude })
  const startedAt = Date.now()

  const pool = getMysqlPool()
  const query = buildQuery(osChurnMotivosExclude)
  const params: number[] = osChurnMotivosExclude.length > 0 ? [...osChurnMotivosExclude] : []

  const [rows] = await (pool as mysql.Pool).query<mysql.RowDataPacket[]>(query, params)
  logger.info('Query contratos comerciais concluída', { rows: rows.length })

  const records: ContratoComercialRecord[] = (rows as ContratoRow[]).map((r) => ({
    contratoId: r.contrato_id,
    clienteId: r.cliente_id,
    filialId: r.filial_id,
    vendedorId: r.vendedor_id || null,   // 0 → null (IXC usa 0 como ausente)
    vendedorNome: r.vendedor_nome,
    ativadorId: r.ativador_id || null,   // 0 → null
    ativadorNome: r.ativador_nome,
    status: r.status,
    plano: r.plano,
    mrrContrato: Number(r.mrr_contrato),
    mesContrato: r.mes_contrato ?? null,
    dataContrato: toIso(r.data_contrato),
    mesAtivacao: r.mes_ativacao,
    mesCancelamento: r.mes_cancelamento,
    dataAtivacao: toIso(r.data_ativacao),
    dataCancelamento: toIso(r.data_cancelamento),
    isReativacao: r.is_reativacao === 1,
    isChurnReal: r.is_churn_real === 1,
  }))

  const payload: ContratoComercialPayload = {
    records,
    totalCount: records.length,
    generatedAt: new Date().toISOString(),
  }

  const response = await httpClient.post<{ syncLogId: string; status: string; recordsSaved: number }>(
    '/ingest/contratos-comercial',
    payload,
  )

  const durationMs = Date.now() - startedAt
  logger.info('CONTRATOS_COMERCIAL sincronizado', {
    syncLogId: response.data.syncLogId,
    status: response.data.status,
    records: records.length,
    recordsSaved: response.data.recordsSaved,
    durationMs,
  })
}
