import type mysql from 'mysql2/promise'
import type { SupportPayload, SupportRecord } from '../canonical.js'
import { getMysqlPool } from '../db/connection.js'
import { httpClient } from '../http-client.js'
import { logger } from '../logger.js'

// ---------------------------------------------------------------------------
// Tipos das linhas retornadas pelo MySQL
// ---------------------------------------------------------------------------

interface SupportRow {
  mes: string
  id_filial: number
  contratos_ativos_mes: number
  contratos_com_chamado: number
  total_chamados: number
  n1_tickets: number
  n1_tickets_com_n3: number
  n3_chamados_do_ticket_n1: number
  n3_chamados: number
  n3_contratos_unicos: number
  reincidentes_n1_7d: number
  reincidentes_pos_n3_30d: number
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function toDateStr(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  return `${y}-${m}-01`
}

function nextMonthStr(dateStr: string): string {
  const [y, m] = dateStr.split('-').map(Number) as [number, number]
  const next = new Date(y, m, 1)
  return toDateStr(next)
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

const QUERY_SUPPORT = `
WITH RECURSIVE
meses AS (
  SELECT STR_TO_DATE(?, '%Y-%m-%d') AS mes
  UNION ALL
  SELECT DATE_ADD(mes, INTERVAL 1 MONTH)
  FROM meses WHERE mes < STR_TO_DATE(?, '%Y-%m-%d')
),
base_contratos AS (
  SELECT
    m.mes,
    co.id_filial,
    SUM(
      CASE WHEN
        co.data_ativacao <= LAST_DAY(m.mes)
        AND co.status = 'A'
      THEN 1 ELSE 0 END
    ) AS contratos_ativos_mes
  FROM meses m
  CROSS JOIN cliente_contrato co
  WHERE co.data_ativacao IS NOT NULL
  GROUP BY m.mes, co.id_filial
),
n1 AS (
  SELECT
    STR_TO_DATE(DATE_FORMAT(ch.data_abertura,'%Y-%m-01'),'%Y-%m-%d') AS mes,
    cc.id_filial,
    COUNT(*) AS n1_chamados,
    COUNT(DISTINCT ch.id_contrato_kit) AS n1_contratos_unicos,
    COUNT(DISTINCT ch.id_ticket) AS n1_tickets
  FROM su_oss_chamado ch
  JOIN cliente_contrato cc ON cc.id = ch.id_contrato_kit
  WHERE ch.setor = ?
    AND ch.id_contrato_kit IS NOT NULL
    AND ch.data_abertura >= STR_TO_DATE(?, '%Y-%m-%d')
    AND ch.data_abertura < DATE_ADD(STR_TO_DATE(?, '%Y-%m-%d'), INTERVAL 1 MONTH)
  GROUP BY 1, 2
),
n1_n3_ticket AS (
  SELECT
    STR_TO_DATE(DATE_FORMAT(n1c.data_abertura,'%Y-%m-01'),'%Y-%m-%d') AS mes,
    cc.id_filial,
    COUNT(DISTINCT CASE WHEN n3c.id IS NOT NULL THEN n1c.id_ticket END) AS n1_tickets_com_n3,
    COUNT(n3c.id) AS n3_chamados_do_ticket_n1
  FROM su_oss_chamado n1c
  JOIN cliente_contrato cc ON cc.id = n1c.id_contrato_kit
  LEFT JOIN su_oss_chamado n3c
    ON n3c.id_ticket = n1c.id_ticket
   AND n3c.setor = ?
   AND n3c.id_contrato_kit = n1c.id_contrato_kit
   AND n3c.data_abertura >= n1c.data_abertura
  WHERE n1c.setor = ?
    AND n1c.id_contrato_kit IS NOT NULL
    AND n1c.id_ticket IS NOT NULL
    AND n1c.data_abertura >= STR_TO_DATE(?, '%Y-%m-%d')
    AND n1c.data_abertura < DATE_ADD(STR_TO_DATE(?, '%Y-%m-%d'), INTERVAL 1 MONTH)
  GROUP BY 1, 2
),
n3 AS (
  SELECT
    STR_TO_DATE(DATE_FORMAT(ch.data_abertura,'%Y-%m-01'),'%Y-%m-%d') AS mes,
    cc.id_filial,
    COUNT(*) AS n3_chamados,
    COUNT(DISTINCT ch.id_contrato_kit) AS n3_contratos_unicos
  FROM su_oss_chamado ch
  JOIN cliente_contrato cc ON cc.id = ch.id_contrato_kit
  WHERE ch.setor = ?
    AND ch.id_contrato_kit IS NOT NULL
    AND ch.data_abertura >= STR_TO_DATE(?, '%Y-%m-%d')
    AND ch.data_abertura < DATE_ADD(STR_TO_DATE(?, '%Y-%m-%d'), INTERVAL 1 MONTH)
  GROUP BY 1, 2
),
reincidencia_n1 AS (
  SELECT
    STR_TO_DATE(DATE_FORMAT(n1a.data_abertura,'%Y-%m-01'),'%Y-%m-%d') AS mes,
    cc.id_filial,
    COUNT(DISTINCT n1a.id_contrato_kit) AS reincidentes_n1_7d
  FROM su_oss_chamado n1a
  JOIN cliente_contrato cc ON cc.id = n1a.id_contrato_kit
  WHERE n1a.setor = ?
    AND n1a.id_contrato_kit IS NOT NULL
    AND n1a.data_abertura >= STR_TO_DATE(?, '%Y-%m-%d')
    AND n1a.data_abertura < DATE_ADD(STR_TO_DATE(?, '%Y-%m-%d'), INTERVAL 1 MONTH)
    AND EXISTS (
      SELECT 1 FROM su_oss_chamado n1b
      WHERE n1b.setor = n1a.setor
        AND n1b.id_contrato_kit = n1a.id_contrato_kit
        AND n1b.data_abertura > n1a.data_abertura
        AND n1b.data_abertura <= DATE_ADD(n1a.data_abertura, INTERVAL 7 DAY)
    )
  GROUP BY 1, 2
),
reincidencia_pos_n3 AS (
  SELECT
    STR_TO_DATE(DATE_FORMAT(n3a.data_abertura,'%Y-%m-01'),'%Y-%m-%d') AS mes,
    cc.id_filial,
    COUNT(DISTINCT n3a.id_contrato_kit) AS reincidentes_pos_n3_30d
  FROM su_oss_chamado n3a
  JOIN cliente_contrato cc ON cc.id = n3a.id_contrato_kit
  WHERE n3a.setor = ?
    AND n3a.id_contrato_kit IS NOT NULL
    AND n3a.data_abertura >= STR_TO_DATE(?, '%Y-%m-%d')
    AND n3a.data_abertura < DATE_ADD(STR_TO_DATE(?, '%Y-%m-%d'), INTERVAL 1 MONTH)
    AND EXISTS (
      SELECT 1 FROM su_oss_chamado n1c
      WHERE n1c.setor = ?
        AND n1c.id_contrato_kit = n3a.id_contrato_kit
        AND n1c.data_abertura > COALESCE(n3a.data_fechamento, n3a.data_abertura)
        AND n1c.data_abertura <= DATE_ADD(
          COALESCE(n3a.data_fechamento, n3a.data_abertura), INTERVAL 30 DAY)
    )
  GROUP BY 1, 2
)
SELECT
  DATE_FORMAT(b.mes, '%Y-%m') AS mes,
  b.id_filial,
  b.contratos_ativos_mes,
  COALESCE(n1.n1_contratos_unicos, 0) AS contratos_com_chamado,
  COALESCE(n1.n1_chamados, 0) AS total_chamados,
  COALESCE(n1.n1_tickets, 0) AS n1_tickets,
  COALESCE(tk.n1_tickets_com_n3, 0) AS n1_tickets_com_n3,
  COALESCE(tk.n3_chamados_do_ticket_n1, 0) AS n3_chamados_do_ticket_n1,
  COALESCE(n3.n3_chamados, 0) AS n3_chamados,
  COALESCE(n3.n3_contratos_unicos, 0) AS n3_contratos_unicos,
  COALESCE(rn1.reincidentes_n1_7d, 0) AS reincidentes_n1_7d,
  COALESCE(rn3.reincidentes_pos_n3_30d, 0) AS reincidentes_pos_n3_30d
FROM base_contratos b
LEFT JOIN n1 ON n1.mes = b.mes AND n1.id_filial = b.id_filial
LEFT JOIN n1_n3_ticket tk ON tk.mes = b.mes AND tk.id_filial = b.id_filial
LEFT JOIN n3 ON n3.mes = b.mes AND n3.id_filial = b.id_filial
LEFT JOIN reincidencia_n1 rn1 ON rn1.mes = b.mes AND rn1.id_filial = b.id_filial
LEFT JOIN reincidencia_pos_n3 rn3 ON rn3.mes = b.mes AND rn3.id_filial = b.id_filial
ORDER BY b.mes, b.id_filial
`

// ---------------------------------------------------------------------------
// Módulo principal
// ---------------------------------------------------------------------------

export async function runSupport(setorN1: number, setorN3: number): Promise<void> {
  logger.info('Iniciando módulo SUPPORT', { setorN1, setorN3 })
  const startedAt = Date.now()

  const now = new Date()
  const mesFim = new Date(now.getFullYear(), now.getMonth() - 1, 1)
  const mesIni = new Date(mesFim.getFullYear(), mesFim.getMonth() - 11, 1)
  const mesIniStr = toDateStr(mesIni)
  const mesFimStr = toDateStr(mesFim)
  const mesFimProxStr = nextMonthStr(mesFimStr)

  logger.info('Período do suporte', { mesIni: mesIniStr, mesFim: mesFimProxStr })

  const pool = getMysqlPool()

  // Parâmetros na ordem definida na query
  const params = [
    mesIniStr, mesFimProxStr,                            // meses CTE
    setorN1, mesIniStr, mesFimProxStr,                   // n1
    setorN3, setorN1, mesIniStr, mesFimProxStr,          // n1_n3_ticket
    setorN3, mesIniStr, mesFimProxStr,                   // n3
    setorN1, mesIniStr, mesFimProxStr,                   // reincidencia_n1
    setorN3, mesIniStr, mesFimProxStr, setorN1,          // reincidencia_pos_n3
  ]

  const [rows] = await (pool as mysql.Pool).execute<mysql.RowDataPacket[]>(
    QUERY_SUPPORT,
    params,
  )

  logger.info('Query suporte concluída', { rows: rows.length })

  const generatedAt = new Date().toISOString()

  const records: SupportRecord[] = (rows as SupportRow[]).map((r) => {
    const contratosAtivos = Number(r.contratos_ativos_mes)
    const contratosComChamado = Number(r.contratos_com_chamado)
    const n1Tickets = Number(r.n1_tickets)
    const n1TicketsComN3 = Number(r.n1_tickets_com_n3)
    const reincidentesN1_7d = Number(r.reincidentes_n1_7d)

    return {
      mes: r.mes,
      filialId: String(r.id_filial),
      contratosAtivos,
      contratosComChamado,
      totalChamados: Number(r.total_chamados),
      n1Tickets,
      n1TicketsComN3,
      n3ChamadosDoTicketN1: Number(r.n3_chamados_do_ticket_n1),
      n3Chamados: Number(r.n3_chamados),
      n3ContratosUnicos: Number(r.n3_contratos_unicos),
      reincidentesN1_7d,
      reincidentesPosN3_30d: Number(r.reincidentes_pos_n3_30d),
      taxaContato: contratosAtivos > 0 ? round2((contratosComChamado / contratosAtivos) * 100) : 0,
      taxaEscalacao: n1Tickets > 0 ? round2((n1TicketsComN3 / n1Tickets) * 100) : 0,
      taxaReincidencia: contratosComChamado > 0 ? round2((reincidentesN1_7d / contratosComChamado) * 100) : 0,
    }
  })

  const payload: SupportPayload = {
    records,
    totalCount: records.length,
    generatedAt,
    setorN1,
    setorN3,
  }

  const response = await httpClient.post<{ syncLogId: string; status: string }>(
    '/ingest/SUPPORT',
    payload,
  )

  const durationMs = Date.now() - startedAt

  logger.info('SUPPORT sincronizado', {
    syncLogId: response.data.syncLogId,
    status: response.data.status,
    records: records.length,
    durationMs,
  })
}
