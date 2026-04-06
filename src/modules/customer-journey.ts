import type mysql from 'mysql2/promise'
import type { CustomerJourneyPayload, CustomerJourneyRecord } from '../canonical.js'
import { getMysqlPool } from '../db/connection.js'
import { httpClient } from '../http-client.js'
import { logger } from '../logger.js'

interface JourneyRow {
  id_cliente: number
  cliente: string
  contato: string | null
  email: string | null
  id_filial: number
  plano: string | null
  data_ativacao: Date | string | null
  dias_como_cliente: number | null
  anos_como_cliente: number
  is_primeiros_30_dias: number
  is_novo: number
  anos_aniversario: number
  dias_sem_interacao: number | null
  data_ultima_interacao: Date | string | null
  retido_recente: number
  os_suporte_30dias: number
}

// Params order — 2 '?' in the query:
// 1: osRetentionIds (retido_recente IN)
// 2: osExcludeIds (os_suporte_30dias NOT IN)
const QUERY_JOURNEY = `
SELECT
  c.id                                                                           AS id_cliente,
  c.razao                                                                        AS cliente,
  COALESCE(c.whatsapp, c.telefone_celular, c.fone)                              AS contato,
  c.email,
  MAX(cc.id_filial)                                                              AS id_filial,
  MIN(CASE WHEN cc.status = 'A' THEN cc.data_ativacao END)                      AS data_ativacao,
  DATEDIFF(CURDATE(), MIN(CASE WHEN cc.status = 'A' THEN cc.data_ativacao END)) AS dias_como_cliente,
  FLOOR(DATEDIFF(CURDATE(), MIN(CASE WHEN cc.status = 'A'
    THEN cc.data_ativacao END)) / 365)                                           AS anos_como_cliente,
  (SELECT vc.nome FROM vd_contratos vc
   INNER JOIN cliente_contrato cc2 ON cc2.id_vd_contrato = vc.id
   WHERE cc2.id_cliente = c.id AND cc2.status = 'A' LIMIT 1)                    AS plano,
  CASE WHEN DATEDIFF(CURDATE(), MIN(CASE WHEN cc.status = 'A'
    THEN cc.data_ativacao END)) <= 30 THEN 1 ELSE 0 END                          AS is_primeiros_30_dias,
  CASE WHEN DATEDIFF(CURDATE(), MIN(CASE WHEN cc.status = 'A'
    THEN cc.data_ativacao END)) <= 90 THEN 1 ELSE 0 END                          AS is_novo,
  CASE WHEN MONTH(MIN(CASE WHEN cc.status = 'A' THEN cc.data_ativacao END))
    = MONTH(CURDATE())
    AND DATEDIFF(CURDATE(), MIN(CASE WHEN cc.status = 'A'
    THEN cc.data_ativacao END)) >= 365
    THEN FLOOR(DATEDIFF(CURDATE(), MIN(CASE WHEN cc.status = 'A'
    THEN cc.data_ativacao END)) / 365)
    ELSE 0 END                                                                   AS anos_aniversario,
  DATEDIFF(CURDATE(), (SELECT MAX(os.data_abertura) FROM su_oss_chamado os
   WHERE os.id_cliente = c.id))                                                  AS dias_sem_interacao,
  (SELECT MAX(os.data_abertura) FROM su_oss_chamado os
   WHERE os.id_cliente = c.id)                                                   AS data_ultima_interacao,
  (SELECT COUNT(*) FROM su_oss_chamado os2
   WHERE os2.id_cliente = c.id
   AND os2.id_assunto IN (?)
   AND os2.status = 'F'
   AND os2.data_fechamento >= DATE_SUB(CURDATE(), INTERVAL 60 DAY))              AS retido_recente,
  (SELECT COUNT(*) FROM su_oss_chamado os4
   WHERE os4.id_cliente = c.id
   AND os4.data_abertura >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)
   AND os4.id_assunto NOT IN (?)
   AND os4.status != 'AN')                                                       AS os_suporte_30dias
FROM cliente c
INNER JOIN cliente_contrato cc ON cc.id_cliente = c.id AND cc.status = 'A'
WHERE c.ativo = 'S'
AND c.id NOT IN (1, 2)
GROUP BY c.id, c.razao, c.whatsapp, c.telefone_celular, c.fone, c.email
HAVING is_novo = 1
  OR anos_aniversario > 0
  OR dias_sem_interacao >= 90
  OR retido_recente > 0
ORDER BY is_primeiros_30_dias DESC, anos_aniversario DESC,
         retido_recente DESC, dias_sem_interacao DESC
LIMIT 2000
`

function toIso(d: Date | string | null | undefined): string | null {
  if (!d) return null
  const dt = d instanceof Date ? d : new Date(d)
  return isNaN(dt.getTime()) ? null : dt.toISOString()
}

function calcSegmento(dias: number): 'ONBOARDING' | 'NOVO' | 'RECENTE' | 'CONSOLIDADO' | 'FIEL' {
  if (dias <= 30) return 'ONBOARDING'
  if (dias <= 90) return 'NOVO'
  if (dias <= 365) return 'RECENTE'
  if (dias <= 730) return 'CONSOLIDADO'
  return 'FIEL'
}

export async function runCustomerJourney(osRetentionIds: number[], osExcludeIds: number[]): Promise<void> {
  logger.info('Iniciando módulo CUSTOMER_JOURNEY', { osRetentionIds: osRetentionIds.length, osExcludeIds: osExcludeIds.length })
  const startedAt = Date.now()

  const pool = getMysqlPool()
  const params = [
    osRetentionIds,  // 1: retido_recente IN
    osExcludeIds,    // 2: os_suporte_30dias NOT IN
  ]

  const [rows] = await (pool as mysql.Pool).query<mysql.RowDataPacket[]>(QUERY_JOURNEY, params)
  logger.info('Query customer_journey concluída', { rows: rows.length })

  const records: CustomerJourneyRecord[] = (rows as JourneyRow[]).map((r) => {
    const dias = Number(r.dias_como_cliente ?? 0)
    return {
      clienteId: r.id_cliente,
      clienteNome: r.cliente,
      contato: r.contato,
      email: r.email,
      filialId: r.id_filial || 1,
      plano: r.plano,
      dataAtivacao: toIso(r.data_ativacao),
      diasComoCliente: dias,
      anosComoCliente: Number(r.anos_como_cliente ?? 0),
      segmento: calcSegmento(dias),
      isPrimeiros30Dias: r.is_primeiros_30_dias === 1,
      isNovo: r.is_novo === 1,
      anosAniversario: Number(r.anos_aniversario ?? 0),
      diasSemInteracao: Number(r.dias_sem_interacao ?? 0),
      dataUltimaInteracao: toIso(r.data_ultima_interacao),
      retidoRecente: Number(r.retido_recente ?? 0),
      osSuporte30d: Number(r.os_suporte_30dias ?? 0),
    }
  })

  const segmentos = records.reduce<Record<string, number>>((acc, r) => {
    acc[r.segmento] = (acc[r.segmento] ?? 0) + 1
    return acc
  }, {})
  logger.info('Distribuição por segmento', segmentos)

  const payload: CustomerJourneyPayload = {
    records,
    totalCount: records.length,
    generatedAt: new Date().toISOString(),
  }

  const response = await httpClient.post<{ syncLogId: string; status: string; recordsSaved: number; recordsDeleted: number }>(
    '/ingest/customer-journey',
    payload,
  )

  logger.info('CUSTOMER_JOURNEY sincronizado', {
    syncLogId: response.data.syncLogId,
    status: response.data.status,
    records: records.length,
    recordsSaved: response.data.recordsSaved,
    recordsDeleted: response.data.recordsDeleted,
    durationMs: Date.now() - startedAt,
  })
}
