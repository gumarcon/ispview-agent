import type mysql from 'mysql2/promise'
import type { AcaoProativaPayload, AcaoProativaRecord } from '../canonical.js'
import { getMysqlPool } from '../db/connection.js'
import { httpClient } from '../http-client.js'
import { logger } from '../logger.js'

interface AcaoRow {
  id_cliente: number
  cliente: string
  contato: string | null
  email: string | null
  id_filial: number
  data_ativacao: Date | string | null
  dias_como_cliente: number | null
  plano: string | null
  maior_atraso_dias: number
  valor_em_aberto: string
  os_abertas: number
  os_suporte_30dias: number
  tentativa_cancel_30dias: number
  ultima_interacao: Date | string | null
  dias_sem_interacao: number | null
  motivo_alerta: string
  prioridade: number
}

// Params order — 5 '?' in the query:
// 1: osExcludeIds (os_suporte_30dias NOT IN)
// 2: osCancellationIds (tentativa_cancel_30dias IN)
// 3: osCancellationIds (motivo_alerta Solicitou Cancelamento)
// 4: osExcludeIds (motivo_alerta Suporte Recorrente NOT IN)
// 5: osCancellationIds (prioridade 1 IN)
const QUERY_ACAO = `
SELECT
  c.id                                                                           AS id_cliente,
  c.razao                                                                        AS cliente,
  COALESCE(c.whatsapp, c.telefone_celular, c.fone)                              AS contato,
  c.email,
  MAX(cc.id_filial)                                                              AS id_filial,
  MIN(CASE WHEN cc.status = 'A' THEN cc.data_ativacao END)                      AS data_ativacao,
  DATEDIFF(CURDATE(), MIN(CASE WHEN cc.status = 'A' THEN cc.data_ativacao END)) AS dias_como_cliente,
  (SELECT vc.nome FROM vd_contratos vc
   INNER JOIN cliente_contrato cc2 ON cc2.id_vd_contrato = vc.id
   WHERE cc2.id_cliente = c.id AND cc2.status = 'A' LIMIT 1)                    AS plano,
  COALESCE(MAX(DATEDIFF(CURDATE(), fa.data_vencimento)), 0)                     AS maior_atraso_dias,
  COALESCE(SUM(fa.valor), 0)                                                    AS valor_em_aberto,
  (SELECT COUNT(*) FROM su_oss_chamado os
   WHERE os.id_cliente = c.id
   AND os.status IN ('A','AG','AS','EN'))                                        AS os_abertas,
  (SELECT COUNT(*) FROM su_oss_chamado os
   WHERE os.id_cliente = c.id
   AND os.data_abertura >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)
   AND os.id_assunto NOT IN (?)
   AND os.status != 'AN')                                                        AS os_suporte_30dias,
  (SELECT COUNT(*) FROM su_oss_chamado os2
   WHERE os2.id_cliente = c.id
   AND os2.id_assunto IN (?)
   AND os2.data_abertura >= DATE_SUB(CURDATE(), INTERVAL 30 DAY))               AS tentativa_cancel_30dias,
  (SELECT MAX(os3.data_abertura) FROM su_oss_chamado os3
   WHERE os3.id_cliente = c.id)                                                  AS ultima_interacao,
  DATEDIFF(CURDATE(), (SELECT MAX(os3.data_abertura) FROM su_oss_chamado os3
   WHERE os3.id_cliente = c.id))                                                 AS dias_sem_interacao,
  CASE
    WHEN (SELECT COUNT(*) FROM su_oss_chamado os2
          WHERE os2.id_cliente = c.id
          AND os2.id_assunto IN (?)
          AND os2.data_abertura >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)) > 0
      THEN 'Solicitou Cancelamento'
    WHEN MAX(DATEDIFF(CURDATE(), fa.data_vencimento)) >= 20
      THEN 'Risco Cancelamento (20+ dias)'
    WHEN MAX(DATEDIFF(CURDATE(), fa.data_vencimento)) >= 10
      THEN 'Bloqueado (10-20 dias)'
    WHEN MAX(DATEDIFF(CURDATE(), fa.data_vencimento)) >= 5
      THEN 'Pre-bloqueio (5-10 dias)'
    WHEN (SELECT COUNT(*) FROM su_oss_chamado os
          WHERE os.id_cliente = c.id
          AND os.data_abertura >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)
          AND os.id_assunto NOT IN (?)
          AND os.status != 'AN') >= 3
      THEN 'Suporte Recorrente'
    ELSE 'Monitoramento'
  END                                                                             AS motivo_alerta,
  CASE
    WHEN (SELECT COUNT(*) FROM su_oss_chamado os2
          WHERE os2.id_cliente = c.id
          AND os2.id_assunto IN (?)
          AND os2.data_abertura >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)) > 0 THEN 1
    WHEN MAX(DATEDIFF(CURDATE(), fa.data_vencimento)) >= 20 THEN 2
    WHEN MAX(DATEDIFF(CURDATE(), fa.data_vencimento)) >= 10 THEN 3
    WHEN MAX(DATEDIFF(CURDATE(), fa.data_vencimento)) >= 5  THEN 4
    ELSE 5
  END                                                                             AS prioridade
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
HAVING motivo_alerta != 'Monitoramento'
ORDER BY prioridade ASC, maior_atraso_dias DESC
LIMIT 1000
`

function toIso(d: Date | string | null | undefined): string | null {
  if (!d) return null
  const dt = d instanceof Date ? d : new Date(d)
  return isNaN(dt.getTime()) ? null : dt.toISOString()
}

export async function runAcaoProativa(osExcludeIds: number[], osCancellationIds: number[]): Promise<void> {
  logger.info('Iniciando módulo ACAO_PROATIVA', { osExcludeIds: osExcludeIds.length, osCancellationIds: osCancellationIds.length })
  const startedAt = Date.now()

  const pool = getMysqlPool()
  const params = [
    osExcludeIds,       // 1: os_suporte_30dias NOT IN
    osCancellationIds,  // 2: tentativa_cancel_30dias IN
    osCancellationIds,  // 3: motivo_alerta Solicitou Cancelamento
    osExcludeIds,       // 4: motivo_alerta Suporte Recorrente NOT IN
    osCancellationIds,  // 5: prioridade 1
  ]

  const [rows] = await (pool as mysql.Pool).query<mysql.RowDataPacket[]>(QUERY_ACAO, params)
  logger.info('Query acao_proativa concluída', { rows: rows.length })

  const records: AcaoProativaRecord[] = (rows as AcaoRow[]).map((r) => ({
    clienteId: r.id_cliente,
    clienteNome: r.cliente,
    contato: r.contato,
    email: r.email,
    filialId: r.id_filial || 1,
    plano: r.plano,
    prioridade: Number(r.prioridade),
    motivoAlerta: r.motivo_alerta,
    diasSemInteracao: Number(r.dias_sem_interacao ?? 0),
    diasComoCliente: Number(r.dias_como_cliente ?? 0),
    maiorAtrasoDias: Number(r.maior_atraso_dias),
    valorEmAberto: Number(r.valor_em_aberto),
    osAbertas: Number(r.os_abertas),
    osSuporte30d: Number(r.os_suporte_30dias),
    tentativaCancel30d: Number(r.tentativa_cancel_30dias),
    ultimaInteracao: toIso(r.ultima_interacao),
  }))

  // Log por prioridade
  const porPrioridade = records.reduce<Record<number, number>>((acc, r) => {
    acc[r.prioridade] = (acc[r.prioridade] ?? 0) + 1
    return acc
  }, {})
  logger.info('Distribuição por prioridade', porPrioridade)

  const payload: AcaoProativaPayload = {
    records,
    totalCount: records.length,
    generatedAt: new Date().toISOString(),
  }

  const response = await httpClient.post<{ syncLogId: string; status: string; recordsSaved: number; recordsDeleted: number }>(
    '/ingest/acao-proativa',
    payload,
  )

  logger.info('ACAO_PROATIVA sincronizado', {
    syncLogId: response.data.syncLogId,
    status: response.data.status,
    records: records.length,
    recordsSaved: response.data.recordsSaved,
    recordsDeleted: response.data.recordsDeleted,
    durationMs: Date.now() - startedAt,
  })
}
