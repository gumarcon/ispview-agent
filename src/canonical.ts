// Tipos e enums compartilhados — inlined do pacote @ispview/canonical
// Não edite manualmente; atualize junto com a versão do agente.

export type ChurnCategory = 'VOLUNTARIO' | 'INVOLUNTARIO' | 'SEM_MOTIVO'

export interface ActiveBaseRecord {
  mes: string
  filialId: string
  contratosAtivos: number
  novosContratos: number
  cancelamentos: number
  crescimentoLiquido: number
}
export interface ActiveBasePayload { records: ActiveBaseRecord[]; totalCount: number; generatedAt: string }

export interface MrrRecord { mes: string; filialId: string; mrr: number; ticketMedio: number; totalContratos: number }
export interface MrrPayload { records: MrrRecord[]; totalCount: number; generatedAt: string }

export interface ChurnRecord { mes: string; filialId: string; cancelamentos: number; contratosInicioMes: number; churnRate: number }
export interface ChurnPayload { records: ChurnRecord[]; totalCount: number; generatedAt: string }

export interface ChurnDetailRecord { mes: string; filialId: string; categoria: ChurnCategory; quantidade: number; mrrPerdido: number; motivoPrincipal?: string }
export interface ChurnDetailPayload { records: ChurnDetailRecord[]; totalCount: number; generatedAt: string }

export interface InadimplenciaRecord { filialId: string; contratosInadimplentes: number; titulosEmAberto: number; valorTotalAberto: number; diasAtrasoMedio: number }
export interface InadimplenciaPayload { records: InadimplenciaRecord[]; totalCount: number; generatedAt: string; totalContratos?: number }

export interface BlocksRecord { filialId: string; statusInternet: string; statusLabel: string; total: number }
export interface BlocksPayload { records: BlocksRecord[]; totalCount: number; generatedAt: string }

export interface SupportRecord {
  mes: string; filialId: string; contratosAtivos: number; contratosComChamado: number
  totalChamados: number; n1Tickets: number; n1TicketsComN3: number; n3ChamadosDoTicketN1: number
  n3Chamados: number; n3ContratosUnicos: number; reincidentesN1_7d: number; reincidentesPosN3_30d: number
  taxaContato: number; taxaEscalacao: number; taxaReincidencia: number
}
export interface SupportPayload { records: SupportRecord[]; totalCount: number; generatedAt: string; setorN1: number; setorN3: number }

export interface ContratoComercialRecord {
  contratoId: number; clienteId: number; filialId: number
  vendedorId: number | null; vendedorNome: string | null
  ativadorId: number | null; ativadorNome: string | null
  status: string; plano: string | null; mrrContrato: number
  mesContrato: string | null; dataContrato: string | null
  mesAtivacao: string | null; mesCancelamento: string | null
  dataAtivacao: string | null; dataCancelamento: string | null
  isReativacao: boolean; isChurnReal: boolean
}
export interface ContratoComercialPayload { records: ContratoComercialRecord[]; totalCount: number; generatedAt: string }

export interface NegociacaoCrmRecord {
  negociacaoId: number; filialId: number | null; vendedorId: number | null; vendedorNome: string | null
  canal: string | null; status: string; statusLabel: string
  mesLead: string | null; mesVenda: string | null; mesPerda: string | null
  dataInicio: string | null; dataVencemos: string | null; dataPerdemos: string | null
  previsaoFechamento: string | null; mrrNegociacao: number
}
export interface NegociacaoCrmPayload { records: NegociacaoCrmRecord[]; totalCount: number; generatedAt: string }

export interface ChurnScoreRecord {
  clienteId: number; clienteNome: string; contato: string | null; email: string | null
  filialId: number; plano: string | null; score: number; diasAtraso: number
  valorEmAberto: number; osSuporte90d: number; tentativasCancelamento: number; dataUltimaOs: string | null
}
export interface ChurnScorePayload { records: ChurnScoreRecord[]; totalCount: number; generatedAt: string }

export interface AcaoProativaRecord {
  clienteId: number; clienteNome: string; contato: string | null; email: string | null
  filialId: number; plano: string | null; prioridade: number; motivoAlerta: string
  diasSemInteracao: number; diasComoCliente: number; maiorAtrasoDias: number; valorEmAberto: number
  osAbertas: number; osSuporte30d: number; tentativaCancel30d: number; ultimaInteracao: string | null
}
export interface AcaoProativaPayload { records: AcaoProativaRecord[]; totalCount: number; generatedAt: string }

export interface CustomerJourneyRecord {
  clienteId: number; clienteNome: string; contato: string | null; email: string | null
  filialId: number; plano: string | null; dataAtivacao: string | null
  diasComoCliente: number; anosComoCliente: number; segmento: string
  isPrimeiros30Dias: boolean; isNovo: boolean; anosAniversario: number
  diasSemInteracao: number; dataUltimaInteracao: string | null; retidoRecente: number; osSuporte30d: number
}
export interface CustomerJourneyPayload { records: CustomerJourneyRecord[]; totalCount: number; generatedAt: string }
