// Limites de tokens por provedor, orçamento de contexto do RAG e auto-ajuste do erro 429 do Groq.
// Funções puras (sem DOM): testadas em ai-chat-limits.test.ts.

// ---------- Teto de saída (max_tokens / maxOutputTokens) ----------

/** Teto de saída automático por provedor. Groq: cabe no limite de 1.000 OTPM do plano gratuito. */
export const DEFAULT_MAX_TOKENS: Readonly<Record<string, number>> = {
  gemini: 8192,
  openai: 4096,
  custom: 4096,
  groq: 900,
}
const FALLBACK_MAX_TOKENS = 4096

export const MAX_TOKENS_MIN = 256
export const MAX_TOKENS_MAX = 32768
/** Acima disto, no Groq, a conta não é a gratuita (Dev Tier): volta o contexto amplo. */
export const GROQ_FREE_OUTPUT_CEILING = 1000


/** Raciocínio interno do Gemini 2.5 Flash/Pro (o Flash-Lite já vem sem raciocínio). */
export const GEMINI_THINKING_BUDGET = 2048
const GEMINI_THINKING_RE = /gemini-2\.5-(?:flash|pro)(?!-lite)/i
const GEMINI_FLASH_RE = /gemini-2\.5-flash/i

export function defaultMaxTokens(provider: string): number {
  return DEFAULT_MAX_TOKENS[provider] ?? FALLBACK_MAX_TOKENS
}

/**
 * Valor digitado no campo "Limite de tokens na resposta": vazio/inválido = null (Automático);
 * número = inteiro entre 256 e 32.768. Aceita milhar com ponto ("4.096").
 */
export function parseMaxTokensInput(raw: unknown): number | null {
  if (typeof raw === "number") return clampMaxTokens(raw)
  if (typeof raw !== "string") return null
  let s = raw.trim()
  if (!s) return null
  if (/^\d{1,3}(?:\.\d{3})+$/.test(s)) s = s.replace(/\./g, "")
  s = s.replace(",", ".")
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(s)) return null
  return clampMaxTokens(Number(s))
}

function clampMaxTokens(n: number): number | null {
  if (!Number.isFinite(n) || n <= 0) return null
  return Math.min(MAX_TOKENS_MAX, Math.max(MAX_TOKENS_MIN, Math.round(n)))
}

/**
 * Orçamento de raciocínio do Gemini 2.5 Flash/Pro: no máximo metade do teto de saída (até 2.048).
 * Abaixo de 512: Flash desliga o raciocínio (0); Pro não aceita 0, então o campo é omitido.
 * null = não enviar thinkingConfig.
 */
export function geminiThinkingBudget(model: string, maxTokens: number): number | null {
  if (!GEMINI_THINKING_RE.test(model)) return null
  if (maxTokens < 512) return GEMINI_FLASH_RE.test(model) ? 0 : null
  return Math.min(GEMINI_THINKING_BUDGET, Math.floor(maxTokens * 0.5))
}

export type ContextProfile = "wide" | "lean"

export interface TokenLimits {
  /** Teto de saída enviado ao provedor. */
  maxTokens: number
  /** Só Gemini 2.5 Flash/Pro; null = sem thinkingConfig. */
  thinkingBudget: number | null
  /** "lean" = contexto enxuto do Groq gratuito; "wide" = orçamento amplo de sempre. */
  contextProfile: ContextProfile
  /** true quando veio do campo manual da aba API. */
  custom: boolean
}

/** Precedência: limite manual (se houver) > padrão do provedor. */
export function resolveTokenLimits(provider: string, model: string, customMaxTokens: number | null): TokenLimits {
  const custom = customMaxTokens !== null && Number.isFinite(customMaxTokens)
  const maxTokens = custom ? (clampMaxTokens(customMaxTokens!) ?? defaultMaxTokens(provider)) : defaultMaxTokens(provider)
  const lean = provider === "groq" && !(custom && maxTokens > GROQ_FREE_OUTPUT_CEILING)
  return {
    maxTokens,
    thinkingBudget: provider === "gemini" ? geminiThinkingBudget(model, maxTokens) : null,
    contextProfile: lean ? "lean" : "wide",
    custom,
  }
}

const PROVIDER_SHORT: Readonly<Record<string, string>> = {
  gemini: "Gemini",
  openai: "OpenAI",
  groq: "Groq",
  custom: "provedor compatível/local",
}

export function formatThousands(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".")
}

/** Nota de ajuda abaixo do campo, conforme o provedor escolhido. */
export function describeMaxTokensHint(provider: string, customMaxTokens: number | null): string {
  const auto = `${formatThousands(defaultMaxTokens(provider))} no ${PROVIDER_SHORT[provider] ?? provider}`
  if (customMaxTokens !== null) {
    const extra =
      provider === "groq" && customMaxTokens > GROQ_FREE_OUTPUT_CEILING
        ? " Acima de 1.000 no Groq, o chat também envia mais texto das normas (pensado para o Dev Tier); se a conta for gratuita, ele reduz sozinho."
        : ""
    return `Usando ${formatThousands(customMaxTokens)} tokens. Em branco = Automático (${auto}).${extra}`
  }
  const tip =
    provider === "groq"
      ? " O padrão cabe no plano gratuito; aumente se usar o Groq Dev Tier."
      : provider === "custom"
        ? " Aumente se o seu modelo local (ex.: Ollama) aceitar respostas maiores."
        : ""
  return `Em branco = Automático (${auto}).${tip}`
}

// ---------- Orçamento de contexto do RAG (caracteres) ----------

export interface ContextBudget {
  /** Norma em tela ou de origem do trecho citado. */
  currentPage: number
  /** Top 2 resoluções da busca. */
  topPrimary: number
  /** 3ª a 5ª resoluções. */
  midPrimary: number
  /** 1º diploma da Legislação Estruturante citado na pergunta / demais. */
  refFirst: number
  refOther: number
  /** Artigo de apoio citado pelas resoluções. */
  supportArticle: number
  /** Artigo achado pelo assunto: base principal / apoio. */
  refTopicLead: number
  refTopicSupport: number
  relatedExcerpt: number
  relatedReserve: number
  supportReserveCap: number
  /** Teto global do bloco de normas. */
  total: number
}

/** Orçamento amplo (Gemini, OpenAI, custom, Groq Dev Tier): o de sempre. */
export const WIDE_CONTEXT_BUDGET: Readonly<ContextBudget> = {
  currentPage: 14000,
  topPrimary: 14000,
  midPrimary: 4500,
  refFirst: 16000,
  refOther: 7000,
  supportArticle: 1800,
  refTopicLead: 4000,
  refTopicSupport: 1800,
  relatedExcerpt: 260,
  relatedReserve: 3500,
  supportReserveCap: 6000,
  total: 54000,
}

/**
 * Groq gratuito (6–7 mil tokens de entrada por minuto): ~11,5 mil caracteres, para prompt do sistema +
 * histórico + normas caberem de primeira. Prioridade à norma em tela e às top 2.
 */
export const LEAN_CONTEXT_BUDGET: Readonly<ContextBudget> = {
  currentPage: 5500,
  topPrimary: 2600,
  midPrimary: 900,
  refFirst: 4500,
  refOther: 1800,
  supportArticle: 700,
  refTopicLead: 1500,
  refTopicSupport: 700,
  relatedExcerpt: 140,
  relatedReserve: 900,
  supportReserveCap: 1500,
  total: 11500,
}

export function contextBudgetFor(profile: ContextProfile): ContextBudget {
  return { ...(profile === "lean" ? LEAN_CONTEXT_BUDGET : WIDE_CONTEXT_BUDGET) }
}

/** Encolhe o orçamento inteiro na proporção do novo teto global (retry do erro TPM). */
export function shrinkContextBudget(base: ContextBudget, totalChars: number): ContextBudget {
  const total = Math.max(1000, Math.floor(totalChars))
  if (total >= base.total) return { ...base }
  const k = total / base.total
  const scale = (n: number, min: number) => Math.max(min, Math.floor(n * k))
  return {
    currentPage: Math.min(scale(base.currentPage, 600), Math.floor(total * 0.5)),
    topPrimary: scale(base.topPrimary, 500),
    midPrimary: scale(base.midPrimary, 200),
    refFirst: Math.min(scale(base.refFirst, 600), Math.floor(total * 0.5)),
    refOther: scale(base.refOther, 300),
    supportArticle: scale(base.supportArticle, 200),
    refTopicLead: scale(base.refTopicLead, 300),
    refTopicSupport: scale(base.refTopicSupport, 200),
    relatedExcerpt: scale(base.relatedExcerpt, 80),
    relatedReserve: scale(base.relatedReserve, 200),
    supportReserveCap: scale(base.supportReserveCap, 200),
    total,
  }
}

// ---------- Erro 429 do Groq ----------

/** "itpm" = só entrada (input tokens per minute); "tpm" = entrada + saída; "otpm" = só saída. */
export type GroqLimitKind = "otpm" | "itpm" | "tpm" | "rpm" | "rpd" | "tpd" | "unknown"

export interface GroqRateLimitInfo {
  kind: GroqLimitKind
  limit: number | null
  used: number | null
  requested: number | null
  /** Espera sugerida pelo provedor, em segundos (arredondada para cima). */
  retryAfterSec: number | null
}

const KIND_PATTERNS: [GroqLimitKind, RegExp][] = [
  ["otpm", /\(OTPM\)|output tokens per minute/i],
  ["itpm", /\(ITPM\)|input tokens per minute/i],
  ["tpd", /\(TPD\)|tokens per day/i],
  ["rpd", /\(RPD\)|requests per day/i],
  ["rpm", /\(RPM\)|requests per minute/i],
  ["tpm", /\(TPM\)|tokens per minute/i],
]

function numAfter(message: string, label: string): number | null {
  const m = message.match(new RegExp(`\\b${label}\\s*:?\\s*(\\d[\\d.,]*)`, "i"))
  if (!m) return null
  const n = parseInt(m[1].replace(/[.,]/g, ""), 10)
  return Number.isFinite(n) ? n : null
}

/** "try again in 1h2m3.5s" / "26m3.2s" / "450ms" → segundos. */
function parseRetryAfter(message: string): number | null {
  const m = message.match(/try again in\s+((?:\d+(?:\.\d+)?(?:ms|h|m|s)\s*)+)/i)
  if (!m) return null
  let sec = 0
  for (const part of m[1].matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/gi)) {
    const v = parseFloat(part[1])
    const unit = part[2].toLowerCase()
    sec += unit === "h" ? v * 3600 : unit === "m" ? v * 60 : unit === "ms" ? v / 1000 : v
  }
  return sec > 0 ? Math.ceil(sec) : null
}

/** Lê a mensagem de erro 429 do Groq (null se não parece um limite de uso). */
export function parseGroqRateLimitError(message: string): GroqRateLimitInfo | null {
  const msg = String(message || "")
  if (!/rate limit|request too large|per (?:minute|day)|\((?:[OI]?TPM|RPM|RPD|TPD)\)|reduce max_tokens/i.test(msg)) {
    return null
  }
  let kind: GroqLimitKind = "unknown"
  for (const [k, re] of KIND_PATTERNS) {
    if (re.test(msg)) {
      kind = k
      break
    }
  }
  if (kind === "unknown" && /reduce max_tokens/i.test(msg)) kind = "otpm"
  return {
    kind,
    limit: numAfter(msg, "Limit"),
    used: numAfter(msg, "Used"),
    requested: numAfter(msg, "Requested"),
    retryAfterSec: parseRetryAfter(msg),
  }
}

export type AutoAdjustKind = "output" | "context" | "both"

export interface GroqAdjustment {
  kind: AutoAdjustKind
  maxTokens: number
  /** Novo teto global de caracteres do contexto (só quando o contexto foi reduzido). */
  contextChars: number | null
  /** Caracteres a tirar das mensagens mais antigas do histórico (0 = histórico intacto). */
  historyCharsToDrop: number
}

/** Caracteres por token em português (margem conservadora). */
export const CHARS_PER_TOKEN = 3
const MIN_CONTEXT_CHARS = 1000

/**
 * Parâmetros da única nova tentativa depois de um 429 do Groq; null = não há ajuste que resolva
 * (cota diária, requisições por minuto ou janela momentaneamente cheia).
 * `fixedChars` = prompt do sistema + histórico + pergunta (tudo que não é o bloco de normas).
 */
export function computeAdjustedGroqParams(p: {
  info: GroqRateLimitInfo
  maxTokens: number
  contextChars: number
  fixedChars: number
  /** Parte de fixedChars que vem do histórico da conversa (pode ser cortada, da mais antiga para a mais nova). */
  historyChars?: number
}): GroqAdjustment | null {
  const { info, maxTokens, contextChars, fixedChars } = p
  const historyChars = p.historyChars ?? 0
  if (info.kind === "otpm") {
    if (!info.limit || info.limit <= 0) return null
    const next = Math.max(MAX_TOKENS_MIN, Math.floor(info.limit * 0.9))
    if (next >= maxTokens || next >= info.limit) return null
    return { kind: "output", maxTokens: next, contextChars: null, historyCharsToDrop: 0 }
  }
  if (info.kind === "tpm" || info.kind === "itpm") {
    const { limit, requested } = info
    // Sem "Requested" acima do limite, é a janela de 1 minuto cheia: esperar resolve, encolher não
    if (!limit || !requested || requested <= limit) return null
    let nextMax = maxTokens
    // TPM conta também o max_tokens; ITPM só a entrada
    const countsOutput = info.kind === "tpm"
    if (countsOutput) {
      const usable = Math.floor(limit * 0.9)
      // Teto de saída que sozinho come mais de 60% da cota: encolhe também (Dev Tier com limite manual alto)
      if (usable - nextMax < usable * 0.4) nextMax = Math.max(MAX_TOKENS_MIN, Math.floor(usable * 0.2))
    }
    const inputRequested = Math.max(1, requested - (countsOutput ? maxTokens : 0))
    const inputLimit = limit - (countsOutput ? nextMax : 0)
    if (inputLimit <= 0) return null
    // Proporção real Limit/Requested com folga de 80% sobre tudo o que vai na entrada
    const totalChars = contextChars + fixedChars
    const targetTotal = Math.floor(totalChars * Math.min(1, inputLimit / inputRequested) * 0.8)
    const excess = totalChars - targetTotal
    let next = contextChars - excess
    let historyCharsToDrop = 0
    if (next < MIN_CONTEXT_CHARS) {
      // As normas sozinhas não bastam: o resto sai das mensagens mais antigas da conversa
      next = Math.min(contextChars, MIN_CONTEXT_CHARS)
      historyCharsToDrop = excess - (contextChars - next)
      if (historyCharsToDrop > historyChars) return null
    }
    if (next >= contextChars && historyCharsToDrop === 0 && nextMax >= maxTokens) return null
    return {
      kind: nextMax < maxTokens ? "both" : "context",
      maxTokens: nextMax,
      contextChars: next < contextChars ? next : null,
      historyCharsToDrop,
    }
  }
  return null
}

function formatWait(sec: number | null): string {
  if (!sec) return "alguns instantes"
  if (sec < 60) return `cerca de ${sec} s`
  if (sec < 3600) return `cerca de ${Math.ceil(sec / 60)} min`
  return `cerca de ${Math.ceil(sec / 3600)} h`
}

/** Motivo real do 429 em português, para quando não há nova tentativa. */
export function describeGroqRateLimit(info: GroqRateLimitInfo): string {
  const wait = formatWait(info.retryAfterSec)
  switch (info.kind) {
    case "rpm":
      return `Erro 429 (Groq): muitas perguntas em pouco tempo (limite de requisições por minuto do plano). Aguarde ${wait} e tente de novo.`
    case "rpd":
      return "Erro 429 (Groq): a cota diária de requisições deste modelo acabou. Escolha outro modelo na aba API ou tente amanhã."
    case "tpd":
      return `Erro 429 (Groq): a cota diária de tokens deste modelo acabou. Escolha outro modelo na aba API ou tente de novo em ${wait}.`
    case "tpm":
    case "itpm":
      return `Erro 429 (Groq): o limite de tokens por minuto do modelo está ocupado pelas perguntas anteriores. Aguarde ${wait} e tente de novo.`
    case "otpm":
      return `Erro 429 (Groq): o limite de texto gerado por minuto do modelo está ocupado. Aguarde ${wait} e tente de novo.`
    default:
      return `Erro 429 (Groq): limite de uso do provedor atingido. Aguarde ${wait} e tente de novo.`
  }
}

/** Nota discreta na resposta quando a nova tentativa automática deu certo. */
export function autoAdjustNote(kind: AutoAdjustKind): string {
  const what =
    kind === "output"
      ? "o tamanho máximo da resposta foi reduzido"
      : kind === "context"
        ? "o texto das normas enviado à IA foi reduzido"
        : "o texto das normas enviado à IA e o tamanho máximo da resposta foram reduzidos"
  return `Para caber no limite gratuito do modelo no Groq, ${what} automaticamente.`
}

// ---------- Erro HTTP com status e detalhe (para o auto-ajuste) ----------

export class LlmHttpError extends Error {
  status: number
  detail: string
  constructor(message: string, status: number, detail: string) {
    super(message)
    this.name = "LlmHttpError"
    this.status = status
    this.detail = detail
  }
}

// ---------- Modelos de raciocínio no Groq (gpt-oss, qwen3) ----------

/** Até este teto, o Groq gratuito reduz o raciocínio interno para sobrar espaço para a resposta. */
export const GROQ_REASONING_CEILING = 1500

export interface GroqReasoningParams {
  reasoning_effort?: "low" | "none"
}

/**
 * Campos extras do /chat/completions do Groq para modelos que "pensam" antes de responder:
 * com teto baixo, gpt-oss vai com esforço "low" e qwen3 sem raciocínio ("none").
 * Modelos comuns (ex.: Llama 3.3) e tetos acima de 1.500 (Dev Tier) não recebem nada.
 */
export function getGroqReasoningParams(model: string, maxTokens: number): GroqReasoningParams {
  if (maxTokens > GROQ_REASONING_CEILING) return {}
  if (/gpt-oss/i.test(model)) return { reasoning_effort: "low" }
  if (/qwen3/i.test(model)) return { reasoning_effort: "none" }
  return {}
}

/** Resposta vazia depois de gastar o limite inteiro no raciocínio interno. */
export function reasoningExhaustedMessage(provider: string): string {
  return provider === "groq"
    ? "O modelo usou todo o limite de tokens no raciocínio interno antes de escrever a resposta. No plano gratuito do Groq, prefira modelos sem raciocínio (como Llama 3.3) ou aumente o limite de tokens se usar Dev Tier."
    : "O modelo usou todo o limite de tokens no raciocínio interno antes de escrever a resposta. Aumente o limite de tokens na aba API ou escolha um modelo sem raciocínio."
}
