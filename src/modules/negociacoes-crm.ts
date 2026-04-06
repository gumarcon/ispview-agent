import type mysql from 'mysql2/promise'
import type { NegociacaoCrmPayload, NegociacaoCrmRecord } from '../canonical.js'
import { getMysqlPool } from '../db/connection.js'
import { httpClient } from '../http-client.js'
import { logger } from '../logger.js'

// ---------------------------------------------------------------------------
// Tipos das linhas retornadas pelo MySQL
// ---------------------------------------------------------------------------

interface NegociacaoRow {
  negociacao_id: number
  filial_id: number | null
  vendedor_id: number | null
  vendedor_nome: string | null
  canal: string | null
  status: string
  status_label: string
  mes_lead: string | null
  mes_venda: string | null
  mes_perda: string | null
  data_inicio: Date | null
  data_vencemos: Date | null
  data_perdemos: Date | null
  previsao_fechamento: Date | null
  mrr_negociacao: string  // DECIMAL vem como string no mysql2
}

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

const QUERY_NEGOCIACOES = `
SELECT
  cn.id                                           AS negociacao_id,
  cn.id_filial                                    AS filial_id,
  cn.id_responsavel                               AS vendedor_id,
  f.funcionario                                   AS vendedor_nome,
  ca.canal_atendimento                            AS canal,
  cn.status,
  CASE cn.status
    WHEN 'V' THEN 'Vencemos'
    WHEN 'D' THEN 'Perdemos'
    WHEN 'N' THEN 'Em Negociacao'
    ELSE cn.status
  END                                             AS status_label,
  DATE_FORMAT(cn.data_inicio, '%Y-%m')            AS mes_lead,
  DATE_FORMAT(cn.data_vencemos, '%Y-%m')          AS mes_venda,
  DATE_FORMAT(cn.data_perdemos, '%Y-%m')          AS mes_perda,
  cn.data_inicio,
  cn.data_vencemos,
  cn.data_perdemos,
  cn.previsao_fechamento,
  COALESCE(cn.valor_mensal, 0)                    AS mrr_negociacao
FROM crm_negociacoes cn
LEFT JOIN funcionarios f          ON f.id  = cn.id_responsavel
LEFT JOIN su_canal_atendimento ca ON ca.id = cn.id_canal_origem
WHERE cn.data_inicio >= DATE_SUB(CURDATE(), INTERVAL 13 MONTH)
  AND cn.data_inicio IS NOT NULL
  AND cn.data_inicio > '2020-01-01'
ORDER BY cn.data_inicio DESC
`

function toIso(d: Date | string | null): string | null {
  if (!d) return null
  const dt = d instanceof Date ? d : new Date(d)
  return isNaN(dt.getTime()) ? null : dt.toISOString()
}

// ---------------------------------------------------------------------------
// Módulo principal
// ---------------------------------------------------------------------------

export async function runNegociacoesCrm(): Promise<void> {
  logger.info('Iniciando módulo NEGOCIACOES_CRM')
  const startedAt = Date.now()

  const pool = getMysqlPool()
  const [rows] = await (pool as mysql.Pool).query<mysql.RowDataPacket[]>(QUERY_NEGOCIACOES)
  logger.info('Query negociações CRM concluída', { rows: rows.length })

  const records: NegociacaoCrmRecord[] = (rows as NegociacaoRow[]).map((r) => ({
    negociacaoId: r.negociacao_id,
    filialId: r.filial_id || null,      // 0 → null (IXC usa 0 como ausente)
    vendedorId: r.vendedor_id || null,  // 0 → null
    vendedorNome: r.vendedor_nome,
    canal: r.canal,
    status: r.status,
    statusLabel: r.status_label,
    mesLead: r.mes_lead,
    mesVenda: r.mes_venda,
    mesPerda: r.mes_perda,
    dataInicio: toIso(r.data_inicio),
    dataVencemos: toIso(r.data_vencemos),
    dataPerdemos: toIso(r.data_perdemos),
    previsaoFechamento: toIso(r.previsao_fechamento),
    mrrNegociacao: Number(r.mrr_negociacao),
  }))

  const payload: NegociacaoCrmPayload = {
    records,
    totalCount: records.length,
    generatedAt: new Date().toISOString(),
  }

  const response = await httpClient.post<{ syncLogId: string; status: string; recordsSaved: number }>(
    '/ingest/negociacoes-crm',
    payload,
  )

  const durationMs = Date.now() - startedAt
  logger.info('NEGOCIACOES_CRM sincronizado', {
    syncLogId: response.data.syncLogId,
    status: response.data.status,
    records: records.length,
    recordsSaved: response.data.recordsSaved,
    durationMs,
  })
}
