import type mysql from 'mysql2/promise'
import type { ChurnScorePayload, ChurnScoreRecord } from '../canonical.js'
import { getMysqlPool } from '../db/connection.js'
import { httpClient } from '../http-client.js'
import { logger } from '../logger.js'

interface ScoreRow {
  id_cliente: number
  cliente: string
  contato: string | null
  email: string | null
  id_filial: number
  plano: string | null
  titulos_em_aberto: number
  valor_em_aberto: string
  maior_atraso_dias: number
  os_suporte_90dias: number
  tentativas_cancelamento: number
  data_ultima_os: Date | string | null
  score_risco: number
}

// Params order — 7 '?' in the query:
// 1: osExcludeIds (os_suporte_90dias NOT IN)
// 2: osCancellationIds (tentativas_cancelamento IN)
// 3: osExcludeIds (data_ultima_os NOT IN)
// 4: osExcludeIds (score CASE >= 5)
// 5: osExcludeIds (score CASE >= 3)
// 6: osExcludeIds (score CASE >= 1)
// 7: osCancellationIds (score CASE cancel)
const QUERY_SCORE = `
SELECT
  c.id                                                              AS id_cliente,
  c.razao                                                           AS cliente,
  COALESCE(c.whatsapp, c.telefone_celular, c.fone)                 AS contato,
  c.email,
  MAX(cc.id_filial)                                                 AS id_filial,
  (SELECT vc.nome FROM vd_contratos vc
   INNER JOIN cliente_contrato cc2 ON cc2.id_vd_contrato = vc.id
   WHERE cc2.id_cliente = c.id AND cc2.status = 'A' LIMIT 1)       AS plano,
  COUNT(DISTINCT fa.id)                                             AS titulos_em_aberto,
  COALESCE(SUM(fa.valor), 0)                                        AS valor_em_aberto,
  COALESCE(MAX(DATEDIFF(CURDATE(), fa.data_vencimento)), 0)         AS maior_atraso_dias,
  (SELECT COUNT(*) FROM su_oss_chamado os
   WHERE os.id_cliente = c.id
   AND os.data_abertura >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
   AND os.id_assunto NOT IN (?)
   AND os.status != 'AN')                                           AS os_suporte_90dias,
  (SELECT COUNT(*) FROM su_oss_chamado os2
   WHERE os2.id_cliente = c.id
   AND os2.id_assunto IN (?)
   AND os2.data_abertura >= DATE_SUB(CURDATE(), INTERVAL 6 MONTH)) AS tentativas_cancelamento,
  (SELECT MAX(os3.data_abertura) FROM su_oss_chamado os3
   WHERE os3.id_cliente = c.id
   AND os3.id_assunto NOT IN (?))                                   AS data_ultima_os,
  LEAST(100,
    CASE
      WHEN MAX(DATEDIFF(CURDATE(), fa.data_vencimento)) >= 20 THEN 50
      WHEN MAX(DATEDIFF(CURDATE(), fa.data_vencimento)) >= 10 THEN 35
      WHEN MAX(DATEDIFF(CURDATE(), fa.data_vencimento)) >= 5  THEN 20
      WHEN MAX(DATEDIFF(CURDATE(), fa.data_vencimento)) >= 1  THEN 10
      ELSE 0
    END +
    CASE
      WHEN (SELECT COUNT(*) FROM su_oss_chamado os
            WHERE os.id_cliente = c.id
            AND os.data_abertura >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
            AND os.id_assunto NOT IN (?)
            AND os.status != 'AN') >= 5 THEN 30
      WHEN (SELECT COUNT(*) FROM su_oss_chamado os
            WHERE os.id_cliente = c.id
            AND os.data_abertura >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
            AND os.id_assunto NOT IN (?)
            AND os.status != 'AN') >= 3 THEN 20
      WHEN (SELECT COUNT(*) FROM su_oss_chamado os
            WHERE os.id_cliente = c.id
            AND os.data_abertura >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
            AND os.id_assunto NOT IN (?)
            AND os.status != 'AN') >= 1 THEN 10
      ELSE 0
    END +
    CASE
      WHEN (SELECT COUNT(*) FROM su_oss_chamado os2
            WHERE os2.id_cliente = c.id
            AND os2.id_assunto IN (?)
            AND os2.data_abertura >= DATE_SUB(CURDATE(), INTERVAL 6 MONTH)) >= 1 THEN 20
      ELSE 0
    END
  )                                                                 AS score_risco
FROM cliente c
INNER JOIN cliente_contrato cc ON cc.id_cliente = c.id AND cc.status = 'A'
LEFT JOIN fn_areceber fa
  ON fa.id_cliente = c.id
  AND fa.status = 'A'
  AND fa.data_vencimento < CURDATE()
  AND fa.data_vencimento >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
WHERE c.ativo = 'S'
AND c.id NOT IN (1, 2)
GROUP BY c.id, c.razao, c.whatsapp, c.telefone_celular, c.fone, c.email
HAVING score_risco > 0
ORDER BY score_risco DESC, maior_atraso_dias DESC
LIMIT 2000
`

function toIso(d: Date | string | null | undefined): string | null {
  if (!d) return null
  const dt = d instanceof Date ? d : new Date(d)
  return isNaN(dt.getTime()) ? null : dt.toISOString()
}

export async function runScoreChurn(osExcludeIds: number[], osCancellationIds: number[]): Promise<void> {
  logger.info('Iniciando módulo SCORE_CHURN', { osExcludeIds: osExcludeIds.length, osCancellationIds: osCancellationIds.length })
  const startedAt = Date.now()

  const pool = getMysqlPool()
  const params = [
    osExcludeIds,       // 1: os_suporte_90dias NOT IN
    osCancellationIds,  // 2: tentativas_cancelamento IN
    osExcludeIds,       // 3: data_ultima_os NOT IN
    osExcludeIds,       // 4: score CASE >= 5
    osExcludeIds,       // 5: score CASE >= 3
    osExcludeIds,       // 6: score CASE >= 1
    osCancellationIds,  // 7: score CASE cancel
  ]

  const [rows] = await (pool as mysql.Pool).query<mysql.RowDataPacket[]>(QUERY_SCORE, params)
  logger.info('Query score_churn concluída', { rows: rows.length })

  const records: ChurnScoreRecord[] = (rows as ScoreRow[]).map((r) => ({
    clienteId: r.id_cliente,
    clienteNome: r.cliente,
    contato: r.contato,
    email: r.email,
    filialId: r.id_filial || 1,
    plano: r.plano,
    score: Number(r.score_risco),
    diasAtraso: Number(r.maior_atraso_dias),
    valorEmAberto: Number(r.valor_em_aberto),
    osSuporte90d: Number(r.os_suporte_90dias),
    tentativasCancelamento: Number(r.tentativas_cancelamento),
    dataUltimaOs: toIso(r.data_ultima_os),
  }))

  const scoreSum = records.reduce((acc, r) => acc + r.score, 0)
  const scoreMedio = records.length > 0 ? Math.round(scoreSum / records.length) : 0
  logger.info('Score churn calculado', { clientesEmRisco: records.length, scoreMedio })

  const payload: ChurnScorePayload = {
    records,
    totalCount: records.length,
    generatedAt: new Date().toISOString(),
  }

  const response = await httpClient.post<{ syncLogId: string; status: string; recordsSaved: number }>(
    '/ingest/score-churn',
    payload,
  )

  logger.info('SCORE_CHURN sincronizado', {
    syncLogId: response.data.syncLogId,
    status: response.data.status,
    records: records.length,
    recordsSaved: response.data.recordsSaved,
    durationMs: Date.now() - startedAt,
  })
}
