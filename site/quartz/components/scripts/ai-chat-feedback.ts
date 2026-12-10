// Feedback 👍/👎 das respostas do Assistente IA (FEAT-007): envio ao Web App do Apps Script (telemetry.ts).
// Privacidade: o payload é montado por lista branca de campos a partir dos metadados da resposta.
// A chave de API do usuário NUNCA entra aqui (não existe em TurnMeta e campos com "key" são descartados);
// pergunta e comentário passam por redactPII antes de sair do navegador.
import { redactPII, sendTelemetry } from "./telemetry"

/** Registro local antigo (até o FEAT-011): não é mais gravado; a chave segue para limpar o que sobrou. */
export const FEEDBACK_LOG_KEY = "mprj_ai_feedback_log"

export const FEEDBACK_REASONS = [
  "Não encontrou a norma certa",
  "Citou norma revogada/desatualizada",
  "Explicação confusa ou incompleta",
  "Outro",
] as const

export interface TurnMeta {
  question: string
  expansions: { trigger: string; targets: string[] }[]
  retrievedSlugs: { primary: string[]; related: string[] }
  provider: string
  model: string
  pageSlug: string
}

export type FeedbackRating = "up" | "down"

/** Contrato exato esperado pelo Code.gs (upsert por messageId: "removed" atualiza a mesma linha). */
export interface FeedbackPayload {
  type: "feedback"
  /** Id único da resposta avaliada (aleatório; não identifica o usuário). */
  messageId: string
  rating: FeedbackRating | "removed"
  reason: string
  comment: string
  question: string
  /** Termos acrescentados pela expansão de sinônimos (synonyms.json). */
  expandedTerms: string[]
  /** Slugs recuperados para a resposta (principais + relacionados, sem repetição). */
  slugs: string[]
  provider: string
  model: string
}

/** Data/hora atual em ISO 8601 no fuso de Brasília (UTC-3), ex.: 2026-12-08T14:05:09-03:00. */
export function nowBrasiliaIso(): string {
  const shifted = new Date(Date.now() - 3 * 60 * 60 * 1000)
  return shifted.toISOString().replace(/\.\d{3}Z$/, "-03:00")
}

const COMMENT_MAX_CHARS = 1000
const QUESTION_MAX_CHARS = 2000

/** Id curto e único por resposta (aleatório; não identifica o usuário). */
export function newMessageId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID()
  } catch {
    // contexto sem crypto.randomUUID (ex.: http não local): cai no gerador abaixo
  }
  return `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

const unique = (list: string[]): string[] => [...new Set(list.filter((x) => typeof x === "string" && x))]

/** rating null = o usuário desmarcou: vai como "removed" com o mesmo messageId. */
export function buildFeedbackPayload(
  messageId: string,
  meta: TurnMeta | undefined,
  rating: FeedbackRating | null,
  reason = "",
  comment = "",
): FeedbackPayload {
  const payload: FeedbackPayload = {
    type: "feedback",
    messageId,
    rating: rating ?? "removed",
    reason: rating === "down" ? reason : "",
    comment: rating === "down" ? redactPII(comment.trim().slice(0, COMMENT_MAX_CHARS)) : "",
    question: redactPII((meta?.question ?? "").slice(0, QUESTION_MAX_CHARS)),
    expandedTerms: unique((meta?.expansions ?? []).flatMap((e) => e.targets ?? [])),
    slugs: unique([...(meta?.retrievedSlugs.primary ?? []), ...(meta?.retrievedSlugs.related ?? [])]),
    provider: meta?.provider ?? "",
    model: meta?.model ?? "",
  }
  // Defesa extra: nenhum campo cujo nome lembre credencial sai daqui.
  for (const k of Object.keys(payload)) {
    if (/key|token|secret|senha|password/i.test(k)) delete (payload as any)[k]
  }
  return payload
}

/** Apaga o registro local antigo de feedback (usado por "Limpar conversa" e "Esquecer chave"). */
export function clearFeedbackLog(): void {
  try {
    localStorage.removeItem(FEEDBACK_LOG_KEY)
  } catch {
    // storage bloqueado: nada a apagar
  }
}

/** Apaga do registro local antigo o feedback destas respostas (usado ao excluir conversas). */
export function removeFeedbackFor(messageIds: string[]): void {
  if (messageIds.length === 0) return
  try {
    const raw = localStorage.getItem(FEEDBACK_LOG_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return
    const drop = new Set(messageIds)
    const kept = parsed.filter((entry: any) => !drop.has(entry?.messageId))
    if (kept.length === 0) localStorage.removeItem(FEEDBACK_LOG_KEY)
    else localStorage.setItem(FEEDBACK_LOG_KEY, JSON.stringify(kept))
  } catch {
    // storage bloqueado: nada a apagar
  }
}

/** Envia a avaliação (fire-and-forget; erro de rede nunca interrompe o chat). */
export function submitFeedback(payload: FeedbackPayload): void {
  sendTelemetry(payload as unknown as Record<string, unknown>)
}
