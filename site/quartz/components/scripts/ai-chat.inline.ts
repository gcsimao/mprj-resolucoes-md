import { bindMaxTokensField, createSettingsModal, getEffectiveStrictMode, readCustomMaxTokens } from "./ai-chat-settings"
import { bindCustomInstructions, type CustomInstructionsField } from "./ai-chat-custom-instructions"
import {
  forgetApiKey,
  getSavedApiKey,
  getSavedModel,
  getSavedModelCustom,
  isApiKeyRemembered,
  saveApiKey,
  saveModel,
  saveModelCustom,
} from "./ai-chat-keys"
import {
  LlmHttpError,
  autoAdjustNote,
  computeAdjustedGroqParams,
  contextBudgetFor,
  defaultMaxTokens,
  describeGroqRateLimit,
  geminiThinkingBudget,
  getGroqReasoningParams,
  parseGroqRateLimitError,
  reasoningExhaustedMessage,
  resolveTokenLimits,
  shrinkContextBudget,
  type AutoAdjustKind,
  type ContextBudget,
} from "./ai-chat-limits"
import { buildSystemPrompt, SECTION_NO_NORMS, SECTION_REF_TOPIC } from "./ai-chat-prompt"
import {
  type RefHit,
  type RefRole,
  asksForLaw,
  buildRefTerms,
  loadRefIndex,
  REF_ROLE_LIMITS,
  searchRefArticles,
  selectRefHits,
} from "./ai-chat-ref-search"
import { USER_DATA_EVENT, browserUserDataStore } from "./user-data-store"
import { setupAccountSettings } from "./account-settings"
import { FILTER_CHANGE_EVENT, getAcervoFilter } from "./acervo-filter-engine"
import { normalizeSlug } from "./acervo-filter"
import { loadSharedAiIndex } from "./ai-index-cache"
import { extractFinishReason, extractReasoning, readLlmStream, type FinishReason } from "./ai-chat-stream"
import {
  type AiIndexItem,
  type AiIndexPayload,
  type QueryExpansionInfo,
  getActOriginLabel,
  getPreparedIndex,
  resolveRelatedItem,
  searchIndex,
} from "./ai-chat-search"
import {
  buildFeedbackPayload,
  clearFeedbackLog,
  FeedbackRating,
  newMessageId,
  removeFeedbackFor,
  submitFeedback,
  TurnMeta,
} from "./ai-chat-feedback"
import {
  createChat,
  deleteAllChats,
  deleteChat,
  findChat,
  getActiveChat,
  loadStore,
  messageIdsOf,
  renameChat,
  saveStore,
  sortedChats,
  StoredChat,
  touchChat,
  CHATS_KEY,
} from "./ai-chat-store"
import { aiIcon } from "./ai-chat-icons"
import { bindResizeHandle, refreshPanelLayout, syncCompactClasses } from "./ai-chat-resize"
import { createVoiceInput } from "./ai-chat-voice"
import { createConversationList } from "./ai-chat-conversations"
import { checkUrl, escapeHtml, formatSafeMarkdown, type SafeLink } from "./ai-chat-markdown"
import {
  bindMessageActions,
  buildAssistantActions,
  buildEditBox,
  buildFeedbackForm,
  buildUserActions,
  copyToClipboard,
  flashCopyResult,
} from "./ai-chat-message-actions"
import {
  type AiRefDiploma,
  type RefCitation,
  articleLabel,
  describeHeading,
  detectReferenceDiplomas,
  extractArticle,
  extractFrom,
  extractRefCitations,
  fetchRefBlocks,
  fixRefLinksInMarkdown,
  focusText,
  formatOutline,
  pickRankedArticles,
  rankArticles,
  rankCitations,
  refDisplayName,
  refNameTokens,
  resolveRefSlug,
  stripReferenceNumbers,
} from "./ai-chat-referencia"

/** Trecho de norma trazido pela barra de leitura ("Perguntar à IA", FEAT-021). */
interface ChatQuote {
  text: string
  normTitle: string
  slug: string
  articleLabel?: string
  /** Âncora do artigo na página (só na Legislação Estruturante), ex.: "art-129". */
  articleId?: string
  /** Atalho usado: muda só os termos da busca no acervo. */
  kind?: "explain" | "related"
  /** Preenchido no envio: a norma de origem estava fora do filtro do acervo ativo. */
  outOfFilter?: boolean
}

const AI_QUOTE_EVENT = "mprj:ai-quote-ask"
const QUOTE_MAX_CHARS = 4000
const QUOTE_SHORTCUTS = {
  explain:
    "Explique este trecho em linguagem clara: o que ele determina, a quem se aplica e quais prazos, exceções ou requisitos traz.",
  related:
    "Quais outras normas do acervo se relacionam com este trecho (alteram, regulamentam, complementam ou tratam do mesmo assunto)? Explique em uma linha a relação de cada uma.",
} as const

/** Valida o que veio do evento ou do armazenamento: só texto simples e campos conhecidos. */
function cleanQuote(raw: unknown): ChatQuote | null {
  if (!raw || typeof raw !== "object") return null
  const r = raw as Record<string, unknown>
  const pick = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "")
  const text = pick(r.text ?? r.quote, QUOTE_MAX_CHARS)
  const slug = pick(r.slug, 300).replace(/^\/+|\/+$/g, "")
  if (!text || !slug) return null
  const quote: ChatQuote = { text, slug, normTitle: pick(r.normTitle, 300) || slug }
  const articleLabel = pick(r.articleLabel, 60)
  const articleId = pick(r.articleId, 80)
  if (articleLabel) quote.articleLabel = articleLabel
  if (/^(?:adct-)?art-\d+(?:-[a-z])?$/.test(articleId)) quote.articleId = articleId
  if (r.kind === "explain" || r.kind === "related") quote.kind = r.kind
  if (r.outOfFilter === true) quote.outOfFilter = true
  return quote
}

const quoteReference = (q: ChatQuote) => (q.articleLabel ? `${q.normTitle}, ${q.articleLabel}` : q.normTitle)

interface ChatMessage {
  role: "user" | "assistant" | "system"
  content: string
  /** Trecho citado junto com a pergunta (só em mensagens do usuário). */
  quote?: ChatQuote
  loading?: boolean
  sources?: { titulo: string; slug: string; status: string; tipo_ato?: string; colecao?: string }[]
  expansions?: QueryExpansionInfo[]
  /** Resultado do turno (ausente em históricos antigos = concluído). */
  status?: "done" | "error" | "aborted"
  /** O provedor encerrou antes do fim: "length" = limite de tamanho; "safety" = filtro do provedor. */
  truncated?: "length" | "safety"
  /** Groq: a nova tentativa automática após o 429 reduziu a resposta ("output"), o contexto ou ambos. */
  autoAdjusted?: AutoAdjustKind
  /** Metadados do turno para feedback (nunca contém a chave de API). */
  meta?: TurnMeta
  /** Id único da resposta, usado pelo feedback para não duplicar entradas no registro. */
  messageId?: string
  /** Avaliação atual (ausente = sem avaliação). Pode ser trocada ou desmarcada a qualquer momento. */
  feedback?: { rating: FeedbackRating; reason?: string; comment?: string }
}

const ABORTED_TEXT = "Resposta interrompida."

function makeAbortError(): Error {
  const err = new Error(ABORTED_TEXT)
  err.name = "AbortError"
  return err
}

interface ModelOption {
  id: string
  label: string
}

interface ProviderPreset {
  label: string
  models: ModelOption[]
  keyUrl?: string
  keyLinkText?: string
  steps?: string[]
  defaultBaseUrl?: string
}

const PROVIDERS: Record<string, ProviderPreset> = {
  gemini: {
    label: "Google Gemini",
    models: [],
    keyUrl: "https://aistudio.google.com/apikey",
    keyLinkText: "Como gerar sua chave gratuita no Google AI Studio",
    steps: [
      "Entre com sua conta Google no link acima.",
      'Clique em "Create API key" (Criar chave de API).',
      "Copie a chave gerada e cole no campo abaixo para carregar automaticamente os modelos da sua conta.",
    ],
  },
  openai: {
    label: "OpenAI (ChatGPT API)",
    models: [
      { id: "gpt-4o-mini", label: "gpt-4o-mini — Rápido e econômico" },
      { id: "gpt-4.1-mini", label: "gpt-4.1-mini — Equilibrado" },
      { id: "gpt-4.1", label: "gpt-4.1 — Máxima capacidade" },
    ],
    keyUrl: "https://platform.openai.com/api-keys",
    keyLinkText: "Como gerar sua chave na OpenAI Platform",
    steps: [
      "Acesse platform.openai.com com sua conta OpenAI.",
      'Clique em "Create new secret key" e dê um nome à chave.',
      "Copie a chave exibida e cole no campo abaixo.",
    ],
    defaultBaseUrl: "https://api.openai.com/v1",
  },
  groq: {
    label: "Groq",
    models: [
      { id: "llama-3.3-70b-versatile", label: "llama-3.3-70b-versatile — Llama 3.3 70B (Recomendado)" },
      { id: "openai/gpt-oss-20b", label: "openai/gpt-oss-20b — Leve e rápido" },
    ],
    keyUrl: "https://console.groq.com/keys",
    keyLinkText: "Como gerar sua chave gratuita no Groq Console",
    steps: [
      "Entre com Google ou GitHub no Groq Console.",
      'Clique em "Create API Key" e informe um nome.',
      "Copie a chave gerada e cole no campo abaixo.",
    ],
    defaultBaseUrl: "https://api.groq.com/openai/v1",
  },
  custom: {
    label: "OpenAI-Compatível / IA Local",
    models: [],
    steps: [
      "Informe a Base URL compatível com OpenAI (ex.: https://openrouter.ai/api/v1 ou http://localhost:11434/v1 para Ollama).",
      'Clique em "Carregar modelos da chave" ou digite manualmente o ID do modelo.',
      "Informe a API key (para Ollama local, pode deixar em branco ou digitar 'ollama').",
    ],
  },
}

/** Nome curto do provedor nas mensagens ("Chave do Groq removida"). */
const PROVIDER_SHORT_NAMES: Record<string, string> = {
  gemini: "Gemini",
  openai: "OpenAI",
  groq: "Groq",
  custom: "provedor OpenAI-Compatível / Local",
}

const STORAGE_KEYS = {
  provider: "mprj_ai_provider",
  baseUrl: "mprj_ai_base_url",
  history: "mprj_ai_chat_history_v1",
  isOpen: "mprj_ai_chat_open_v1",
  /** Aviso pendente no botão flutuante ("ready" | "error"), mantido entre navegações SPA. */
  bgStatus: "mprj_ai_bg_status_v1",
  includeRevoked: "mprj_ai_include_revoked",
  useCurrentPage: "mprj_ai_use_current_page",
  restrictFilter: "mprj_ai_restrict_filter",
  modelsCache: "mprj_ai_models_cache_v1",
}

function formatPublicationDateBr(raw?: string | null): string {
  const s = (raw || "").trim()
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s)
  if (m) return `${m[3]}/${m[2]}/${m[1]}`
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) return s
  return ""
}

function formatNormRelations(item: AiIndexItem): string {
  const parts: string[] = []
  if (item.altera?.length) parts.push(`Altera: ${item.altera.join(", ")}`)
  if (item.alterada_por?.length) parts.push(`Alterada por: ${item.alterada_por.join(", ")}`)
  if (item.revoga?.length) parts.push(`Revoga: ${item.revoga.join(", ")}`)
  if (item.revogada_por?.length) parts.push(`Revogada por: ${item.revogada_por.join(", ")}`)
  return parts.join(" | ")
}

function buildNormMetadataLines(item: AiIndexItem): string {
  const originLabel = getActOriginLabel(item)
  const pubDateBr = formatPublicationDateBr(item.data_publicacao)
  const relations = formatNormRelations(item)
  const clf = [item.area, item.tema, item.assunto].filter(Boolean).join(" › ") || "-"
  const lines = [
    `### [${originLabel}] ${item.titulo}`,
    `- Coleção / Tipo do ato: ${originLabel} (coleção: ${item.colecao})`,
    `- Link interno: [${item.titulo}](${item.slug}.html)`,
    `- Status de vigência: ${item.status}`,
  ]
  if (pubDateBr) lines.push(`- Data de publicação: ${pubDateBr}`)
  if (relations) lines.push(`- Relações normativas: ${relations}`)
  lines.push(`- Classificação (Área › Tema › Assunto): ${clf}`)
  lines.push(`- Ementa: ${item.ementa}`)
  return lines.join("\n")
}

function getShortCollectionBadge(item: { tipo_ato?: string; colecao?: string }): string {
  const tipo = (item.tipo_ato || "").toLowerCase()
  if (item.colecao === "cnmp") {
    return tipo.includes("conjunt") ? "CNMP · Conjunta" : "CNMP"
  }
  if (item.colecao === "conjuntas") return "MPRJ · Conjunta"
  if (item.colecao === "referencia") return "Legislação"
  return "MPRJ · GPGJ"
}

let cachedIndex: AiIndexPayload | null = null
let indexLoadPromise: Promise<AiIndexPayload> | null = null

function resolveSiteUrl(baseDir: string, relPath: string): string {
  const cleanRel = relPath.replace(/^\/+/, "")
  if (!baseDir || baseDir === ".") {
    return `./${cleanRel}`
  }
  return `${baseDir.replace(/\/+$/, "")}/${cleanRel}`
}

function normalizeGeminiModelId(raw: string): string {
  return (raw || "").trim().replace(/^models\//i, "")
}

/**
 * Links da resposta da IA: mesma allowlist de ai-chat-markdown.ts (`checkUrl`: só http(s):// ou caminho
 * interno da wiki, já sem entidades e caracteres de controle no esquema) + correção do slug da referencia-base/.
 */
function sanitizeHref(rawHref: string, baseDir: string): SafeLink | null {
  const checked = checkUrl(rawHref)
  if (!checked) return null
  if (checked.kind === "external") return { href: checked.href, external: true }
  // Mantém a âncora de artigo (ex.: referencia-base/ref-cf-1988.html#art-5); âncora estranha já saiu
  // Diploma da referencia-base/ inexistente (slug "quase certo" escrito pela IA): corrige ou tira o link
  const refs = cachedIndex?.referencias
  const finalSlug = refs && refs.length > 0 ? resolveRefSlug(checked.slug, refs) : checked.slug
  if (!finalSlug) return null
  const href = `${resolveSiteUrl(baseDir, `${finalSlug}.html`)}${checked.hash}`
  return { href, external: false, slug: finalSlug }
}

/** Markdown seguro da resposta (ai-chat-markdown.ts) com os links conferidos pelo índice da wiki. */
function renderMarkdown(rawText: string, baseDir: string): string {
  return formatSafeMarkdown(rawText, (url) => sanitizeHref(url, baseDir))
}

const CODE_COPY_IDLE = `${aiIcon("copy", 14)}<span class="ai-code-copy-label">Copiar</span>`
const CODE_COPY_FLASH_MS = 1800

/** Feedback do Copiar do bloco: ✓ "Copiado!" (ou o erro) por ~1,8 s e volta ao normal. */
function flashCodeCopy(btn: HTMLButtonElement, ok: boolean): void {
  const prev = Number(btn.dataset.flashTimer)
  if (prev) window.clearTimeout(prev)
  btn.classList.toggle("is-copied", ok)
  btn.classList.toggle("is-error", !ok)
  btn.innerHTML = ok
    ? `${aiIcon("check", 14)}<span class="ai-code-copy-label" role="status">Copiado!</span>`
    : `<span class="ai-code-copy-label" role="status">Não foi possível copiar</span>` // texto estático
  btn.dataset.flashTimer = String(
    window.setTimeout(() => {
      btn.classList.remove("is-copied", "is-error")
      btn.innerHTML = CODE_COPY_IDLE // SVG estático
      delete btn.dataset.flashTimer
    }, CODE_COPY_FLASH_MS),
  )
}

function extractApiErrorMessage(bodyText: string): string {
  const trimmed = (bodyText || "").trim()
  if (!trimmed) return "sem detalhes retornados pela API."
  try {
    const parsed = JSON.parse(trimmed)
    const msg =
      parsed?.error?.message ||
      parsed?.message ||
      parsed?.detail ||
      (Array.isArray(parsed) ? parsed[0]?.error?.message : "")
    if (msg && typeof msg === "string") {
      return msg.trim()
    }
  } catch {
    // Corpo não é JSON
  }
  return trimmed.slice(0, 260)
}

function mapApiError(status: number, bodyText: string): string {
  const detail = extractApiErrorMessage(bodyText)
  if (status === 401 || status === 403) {
    return `Erro ${status} (chave inválida ou sem permissão): ${detail}`
  }
  if (status === 404) {
    return `Erro 404 (modelo ou endpoint não encontrado): ${detail}`
  }
  if (status === 429) {
    return `Erro 429 (cota ou limite de requisições excedido): ${detail}`
  }
  return `Erro HTTP ${status}: ${detail}`
}

function parseGeminiVersionScore(id: string): number {
  const m = id.match(/^gemini-(\d+)(?:\.(\d+))?/i)
  if (!m) return 0
  return parseInt(m[1], 10) * 100 + parseInt(m[2] || "0", 10)
}

function pickBestDefaultModel(provider: string, models: ModelOption[]): string {
  if (models.length === 0) return ""
  if (provider === "gemini") {
    const flashCandidates = models.filter((m) => /flash/i.test(m.id))
    if (flashCandidates.length > 0) {
      // Prefere a versão mais recente de flash (estável antes de preview/exp, flash padrão antes de flash-lite)
      const ranked = [...flashCandidates].sort((a, b) => {
        const va = parseGeminiVersionScore(a.id)
        const vb = parseGeminiVersionScore(b.id)
        if (vb !== va) return vb - va
        const liteA = /lite/i.test(a.id) ? 1 : 0
        const liteB = /lite/i.test(b.id) ? 1 : 0
        if (liteA !== liteB) return liteA - liteB
        const expA = /(?:exp|preview|latest)/i.test(a.id) ? 1 : 0
        const expB = /(?:exp|preview|latest)/i.test(b.id) ? 1 : 0
        if (expA !== expB) return expA - expB
        return a.id.localeCompare(b.id)
      })
      return ranked[0].id
    }
  }
  return models[0].id
}

function getProviderBaseUrl(provider: string, customBaseUrl: string): string {
  if (provider === "openai") return "https://api.openai.com/v1"
  if (provider === "groq") return "https://api.groq.com/openai/v1"
  return (customBaseUrl || "").trim().replace(/\/+$/, "")
}

async function fetchModelsFromApi(
  provider: string,
  apiKey: string,
  customBaseUrl: string,
): Promise<ModelOption[]> {
  if (provider === "gemini") {
    if (!apiKey) {
      throw new Error("Cole sua chave do Google AI Studio antes de carregar os modelos.")
    }
    const url = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100"
    const resp = await fetch(url, {
      method: "GET",
      headers: {
        "x-goog-api-key": apiKey,
      },
    })
    if (!resp.ok) {
      throw new Error(mapApiError(resp.status, await resp.text()))
    }
    const data = await resp.json()
    const rawModels: any[] = Array.isArray(data?.models) ? data.models : []
    const excludedRe = /(?:audio|tts|image|imagen|embedding|embed|aqa|veo|robotics|computer-use|transcribe|speech|live|native-audio)/i

    const filtered: ModelOption[] = rawModels
      .filter((m) => {
        const methods: string[] = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : []
        if (!methods.includes("generateContent")) return false
        const id = normalizeGeminiModelId(String(m?.name || ""))
        if (!id.toLowerCase().startsWith("gemini-")) return false
        if (excludedRe.test(id)) return false
        return true
      })
      .map((m) => {
        const id = normalizeGeminiModelId(String(m.name))
        const displayName = typeof m.displayName === "string" ? m.displayName.trim() : ""
        return {
          id,
          label: displayName && displayName.toLowerCase() !== id.toLowerCase() ? `${displayName} (${id})` : id,
        }
      })

    // Ordena por versão decrescente (mais recentes primeiro) e flash antes de pro
    filtered.sort((a, b) => {
      const va = parseGeminiVersionScore(a.id)
      const vb = parseGeminiVersionScore(b.id)
      if (vb !== va) return vb - va
      const fa = /flash/i.test(a.id) ? 0 : 1
      const fb = /flash/i.test(b.id) ? 0 : 1
      if (fa !== fb) return fa - fb
      return a.id.localeCompare(b.id)
    })

    if (filtered.length === 0) {
      throw new Error("Nenhum modelo Gemini compatível com generateContent foi retornado para esta chave.")
    }
    return filtered
  }

  // OpenAI, Groq e OpenAI-Compatível (inclui Ollama /v1/models)
  const rootUrl = getProviderBaseUrl(provider, customBaseUrl)
  if (!rootUrl) {
    throw new Error("Informe a Base URL antes de carregar os modelos.")
  }
  if (!apiKey && provider !== "custom") {
    throw new Error(`Cole sua chave de API (${PROVIDERS[provider]?.label ?? provider}) antes de carregar os modelos.`)
  }

  const resp = await fetch(`${rootUrl}/models`, {
    method: "GET",
    headers: {
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
  })
  if (!resp.ok) {
    throw new Error(mapApiError(resp.status, await resp.text()))
  }
  const data = await resp.json()
  const rawList: any[] = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : []
  const excludedRe = /(?:embedding|embed|whisper|tts|dall-e|moderation|babbage|davinci|audio|realtime|transcribe|image|sora|guard|playai)/i

  const filtered: ModelOption[] = rawList
    .map((m) => String(m?.id || m?.name || "").trim())
    .filter((id) => id.length > 0 && !excludedRe.test(id))
    .map((id) => ({ id, label: id }))

  // Deduplica e ordena priorizando modelos de chat principais
  const seen = new Set<string>()
  const unique = filtered.filter((m) => {
    if (seen.has(m.id)) return false
    seen.add(m.id)
    return true
  })

  if (provider === "openai") {
    unique.sort((a, b) => {
      const chatA = /^(?:gpt-|o[1-9]|chatgpt-)/i.test(a.id) ? 0 : 1
      const chatB = /^(?:gpt-|o[1-9]|chatgpt-)/i.test(b.id) ? 0 : 1
      if (chatA !== chatB) return chatA - chatB
      return b.id.localeCompare(a.id)
    })
  } else {
    unique.sort((a, b) => a.id.localeCompare(b.id))
  }

  if (unique.length === 0) {
    throw new Error("Nenhum modelo de chat foi retornado pelo endpoint /models.")
  }
  return unique
}

const MODELS_CACHE_TTL_MS = 24 * 60 * 60 * 1000

function loadCachedModels(provider: string): ModelOption[] | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.modelsCache) || sessionStorage.getItem(STORAGE_KEYS.modelsCache)
    if (!raw) return null
    const all = JSON.parse(raw)
    const entry = all?.[provider]
    if (!entry) return null
    // Compatibilidade com formato antigo (array) e novo ({ updatedAt, models })
    if (Array.isArray(entry)) {
      return entry.length > 0 ? entry : null
    }
    if (Array.isArray(entry.models) && entry.models.length > 0) {
      if (typeof entry.updatedAt === "number" && Date.now() - entry.updatedAt > MODELS_CACHE_TTL_MS) {
        return null
      }
      return entry.models
    }
    return null
  } catch {
    return null
  }
}

function saveCachedModels(provider: string, models: ModelOption[]): void {
  const payloadEntry = { updatedAt: Date.now(), models }
  for (const store of [sessionStorage, localStorage]) {
    try {
      const raw = store.getItem(STORAGE_KEYS.modelsCache)
      const all = raw ? JSON.parse(raw) : {}
      all[provider] = payloadEntry
      store.setItem(STORAGE_KEYS.modelsCache, JSON.stringify(all))
    } catch {
      // Ignora cota de storage
    }
  }
}

function clearCachedModels(provider?: string): void {
  for (const store of [sessionStorage, localStorage]) {
    try {
      if (!provider) {
        store.removeItem(STORAGE_KEYS.modelsCache)
        continue
      }
      const raw = store.getItem(STORAGE_KEYS.modelsCache)
      if (!raw) continue
      const all = JSON.parse(raw)
      delete all[provider]
      store.setItem(STORAGE_KEYS.modelsCache, JSON.stringify(all))
    } catch {
      // Ignora
    }
  }
}

async function loadAiIndex(baseDir: string, statusEl: HTMLElement | null): Promise<AiIndexPayload> {
  if (cachedIndex) return cachedIndex
  if (!indexLoadPromise) {
    if (statusEl) statusEl.textContent = "Carregando índice..."
    const url = resolveSiteUrl(baseDir, "static/ai-index.json")
    // Cache compartilhado com o Filtro do Acervo do cabeçalho (FEAT-013)
    indexLoadPromise = loadSharedAiIndex<AiIndexPayload>(url)
      .then((data) => {
        cachedIndex = data
        if (statusEl) statusEl.textContent = `${data.total} normas indexadas`
        return data
      })
      .catch((err) => {
        indexLoadPromise = null
        if (statusEl) statusEl.textContent = "Erro ao carregar índice"
        throw err
      })
  }
  return indexLoadPromise
}

/** Texto integral da norma + links dela para artigos da referencia-base/ (apoio normativo sob demanda). */
async function fetchFullArticleText(
  baseDir: string,
  slug: string,
  maxChars = 4500,
  signal?: AbortSignal,
): Promise<{ text: string; citations: RefCitation[] }> {
  const candidates = [resolveSiteUrl(baseDir, `${slug}.html`), resolveSiteUrl(baseDir, slug)]
  for (const url of candidates) {
    try {
      const resp = await fetch(url, { signal })
      if (!resp.ok) continue
      const html = await resp.text()
      const doc = new DOMParser().parseFromString(html, "text/html")
      const article = doc.querySelector("article")
      if (!article) continue
      const citations = extractRefCitations(article.innerHTML)
      const text = (article.textContent || "").replace(/\s+/g, " ").trim()
      if (text.length > maxChars) {
        return { text: text.slice(0, maxChars).trimEnd() + "… [texto truncado]", citations }
      }
      return { text, citations }
    } catch (err) {
      if (signal?.aborted) throw makeAbortError()
      continue
    }
  }
  return { text: "", citations: [] }
}

/**
 * Limpa as mensagens de uma conversa salva: remove "carregando" e lixo, garante messageId nas respostas
 * e marca pergunta sem resposta (navegação durante o envio) como interrompida, para permitir "Tentar de novo".
 */
function sanitizeMessages(raw: any[]): ChatMessage[] {
  if (!Array.isArray(raw)) return []
  const clean: ChatMessage[] = raw.filter(
    (m: any) =>
      m &&
      !m.loading &&
      (m.role === "user" || m.role === "assistant") &&
      typeof m.content === "string" &&
      !m.content.includes("Pesquisando normas no acervo"),
  )
  for (const m of clean) {
    if (m.role === "assistant" && !m.messageId) m.messageId = newMessageId()
    if ("truncated" in m && m.truncated !== "length" && m.truncated !== "safety") delete m.truncated
    if ("autoAdjusted" in m && !["output", "context", "both"].includes(String(m.autoAdjusted))) delete m.autoAdjusted
    if ("quote" in m) {
      const quote = m.role === "user" ? cleanQuote(m.quote) : null
      if (quote) m.quote = quote
      else delete m.quote
    }
  }
  if (clean.length > 0 && clean[clean.length - 1].role === "user") {
    clean.push({ role: "assistant", content: ABORTED_TEXT, status: "aborted", messageId: newMessageId() })
  }
  return clean
}

function isNormativeSlug(rawSlug: string): boolean {
  const s = (rawSlug || "").replace(/^\/+|\/+$/g, "")
  if (
    !s ||
    s === "index" ||
    s === "indice" ||
    s === "404" ||
    s.startsWith("tags/") ||
    s.startsWith("areas/") ||
    s === "areas" ||
    s.endsWith("/index") ||
    s === "resolucoes" ||
    s === "conjuntas" ||
    s === "cnmp" ||
    s === "referencia-base" ||
    // Etapa 1 (FEAT-004): diplomas da Legislação Estruturante não entram no "Em tela" (texto longo, fora do ai-index)
    s.startsWith("referencia-base/") ||
    /^(?:resolucoes|conjuntas|cnmp)\/\d{4}$/.test(s)
  ) {
    return false
  }
  return true
}

function extractCurrentPageArticleText(maxChars = 14000): string {
  const article = document.querySelector("article")
  if (!article) return ""
  const text = (article.textContent || "").replace(/\s+/g, " ").trim()
  if (text.length > maxChars) {
    return text.slice(0, maxChars).trimEnd() + "… [texto truncado]"
  }
  return text
}

/** Erro HTTP com status e detalhe do provedor (o 429 do Groq é lido pelo auto-ajuste). */
function apiHttpError(status: number, bodyText: string): LlmHttpError {
  return new LlmHttpError(mapApiError(status, bodyText), status, extractApiErrorMessage(bodyText))
}

function emptyAnswerMessage(who: string, reason: FinishReason | null): string {
  if (reason === "length") return `${who} usou todo o limite de tamanho antes de escrever a resposta. Tente de novo ou escolha outro modelo.`
  if (reason === "safety") return `${who} bloqueou a resposta pelo filtro de segurança do provedor.`
  return `${who} retornou uma resposta vazia.`
}

async function callLlmApi(params: {
  provider: string
  apiKey: string
  model: string
  baseUrl: string
  systemPrompt: string
  messages: { role: "user" | "assistant"; content: string }[]
  maxTokens?: number
  /** Gemini 2.5: orçamento de raciocínio já resolvido (null = sem thinkingConfig; ausente = calcula pelo teto). */
  thinkingBudget?: number | null
  signal?: AbortSignal
  /** Motivo do fim informado pelo provedor (ex.: "length" quando bateu no limite de tamanho). */
  onFinish?: (reason: FinishReason) => void
  /** Com callback, a resposta chega em streaming (SSE): `onDelta(texto acumulado)` a cada trecho. */
  onDelta?: (accumulated: string) => void
  /**
   * Testar conexão: resposta vazia por limite de tamanho ou só com raciocínio interno devolve ""
   * em vez de erro (HTTP 200 já prova que chave e modelo funcionam).
   */
  acceptEmptyAnswer?: boolean
}): Promise<string> {
  const { provider, apiKey, model, baseUrl, systemPrompt, messages, signal, onDelta } = params
  let lastFinish: FinishReason | null = null
  const userOnFinish = params.onFinish
  const onFinishWrapped = (r: FinishReason) => {
    lastFinish = r
    userOnFinish?.(r)
  }
  const streaming = typeof onDelta === "function"
  let sawReasoning = false
  const onReasoning = () => {
    sawReasoning = true
  }
  /** Resposta vazia: no teste de conexão vale como OK; no chat, explica o motivo. */
  const emptyAnswer = (who: string): string => {
    if (params.acceptEmptyAnswer && (sawReasoning || lastFinish === "length")) return ""
    if (sawReasoning && lastFinish !== "safety") throw new Error(reasoningExhaustedMessage(provider))
    throw new Error(emptyAnswerMessage(who, lastFinish))
  }
  // Folga ampla: minutas (ofícios, recomendações) passam fácil de 1.400 tokens. No Gemini o limite
  // inclui o "raciocínio" (thinking) dos modelos 2.5+, por isso vai mais alto que nos demais.
  // Groq gratuito: 900, dentro do limite de 1.000 tokens de saída por minuto (ai-chat-limits.ts).
  const maxTokens = params.maxTokens ?? defaultMaxTokens(provider)

  if (provider === "gemini") {
    const modelId = normalizeGeminiModelId(model)
    const thinkingBudget =
      params.thinkingBudget !== undefined ? params.thinkingBudget : geminiThinkingBudget(modelId, maxTokens)
    // A chave segue só no cabeçalho x-goog-api-key, nunca na URL (nem no modo streaming)
    const action = streaming ? "streamGenerateContent?alt=sse" : "generateContent"
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:${action}`
    const contents = messages.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }))
    const resp = await fetch(url, {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: maxTokens,
          // Gemini 2.5 Flash/Pro: teto para o raciocínio interno (no máximo metade do teto de saída),
          // que nunca pode devorar a resposta visível
          ...(thinkingBudget !== null ? { thinkingConfig: { thinkingBudget } } : {}),
        },
      }),
    })
    if (!resp.ok) {
      throw apiHttpError(resp.status, await resp.text())
    }
    if (streaming) {
      const text = await readLlmStream(resp, "gemini", onDelta!, onFinishWrapped)
      return text || emptyAnswer("A API do Gemini")
    }
    const data = await resp.json()
    const reason = extractFinishReason("gemini", data)
    if (reason) onFinishWrapped(reason)
    const parts = data?.candidates?.[0]?.content?.parts
    const text = Array.isArray(parts) ? parts.map((p: any) => p.text || "").join("") : ""
    return text || emptyAnswer("A API do Gemini")
  }

  const rootUrl = getProviderBaseUrl(provider, baseUrl)
  if (!rootUrl) {
    throw new Error("Informe a Base URL do provedor OpenAI-Compatível.")
  }

  // Groq + modelo de raciocínio (gpt-oss, qwen3) com teto baixo: menos raciocínio, mais resposta
  let reasoningParams = provider === "groq" ? getGroqReasoningParams(model, maxTokens) : {}
  let resp: Response
  for (;;) {
    resp = await fetch(`${rootUrl}/chat/completions`, {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: model.trim(),
        temperature: 0.2,
        max_tokens: maxTokens,
        ...reasoningParams,
        messages: [{ role: "system", content: systemPrompt }, ...messages],
        ...(streaming ? { stream: true } : {}),
      }),
    })
    // Modelo que recusa reasoning_effort (HTTP 400): repete 1 vez sem o campo
    if (resp.status === 400 && Object.keys(reasoningParams).length > 0) {
      console.debug("[Assistente IA] Groq recusou reasoning_effort; repetindo sem o campo.")
      reasoningParams = {}
      void resp.body?.cancel().catch(() => {})
      continue
    }
    break
  }
  if (!resp.ok) {
    throw apiHttpError(resp.status, await resp.text())
  }
  if (streaming) {
    // Provedor custom sem SSE responde em JSON: readLlmStream lê a resposta inteira
    const text = await readLlmStream(resp, "openai", onDelta!, onFinishWrapped, onReasoning)
    return text || emptyAnswer("A API")
  }
  const data = await resp.json()
  const reason = extractFinishReason("openai", data)
  if (reason) onFinishWrapped(reason)
  if (extractReasoning("openai", data)) onReasoning()
  const text = data?.choices?.[0]?.message?.content
  return text ? String(text) : emptyAnswer("A API")
}

function looksLikePlausibleApiKey(provider: string, key: string): boolean {
  const k = key.trim()
  if (provider === "gemini") return k.startsWith("AIza") && k.length >= 30
  if (provider === "openai") return k.startsWith("sk-") && k.length >= 25
  if (provider === "groq") return k.startsWith("gsk_") && k.length >= 25
  return false
}

// ---- Resposta em andamento (escopo do módulo: sobrevive à navegação SPA) ----
// Só Parar, Excluir conversa (a que está respondendo) e Excluir todas abortam a resposta.
/** Conversa da resposta em andamento (uma por vez, presa à conversa de origem). */
let busyChatId: string | null = null
/** Turno em andamento (Parar = abort). */
let currentAbort: AbortController | null = null
/**
 * Texto já recebido da resposta em andamento (streaming). Fica no módulo: trocar de página no meio
 * não interrompe nada, e a página nova mostra a bolha com o que chegou até ali. Só vai para o
 * localStorage quando o turno termina (concluído, interrompido ou com erro), nunca a cada trecho.
 */
const activeTurn = { chatId: null as string | null, partialText: "" }

/** Trecho à espera de uma pergunta (FEAT-021). Fica no módulo: sobrevive à navegação SPA. */
let pendingQuote: ChatQuote | null = null

/** Interface do chat montada na página atual (troca a cada `nav`). */
interface MountedChatUi {
  /** Grava a resposta na conversa certa (ainda com o turno marcado como em andamento). */
  deliverTurn(chatId: string, msg: ChatMessage): void
  /** Atualiza a tela depois que o turno saiu de "em andamento" (botão Enviar, botão flutuante). */
  afterTurn(): void
  /** Chegou trecho novo da resposta em andamento (o texto acumulado está em activeTurn). */
  streamUpdate(): void
}
let mountedUi: MountedChatUi | null = null

function readPendingFab(): "ready" | "error" | null {
  try {
    const v = sessionStorage.getItem(STORAGE_KEYS.bgStatus)
    return v === "ready" || v === "error" ? v : null
  } catch {
    return null
  }
}

function writePendingFab(v: "ready" | "error" | null) {
  try {
    if (v) sessionStorage.setItem(STORAGE_KEYS.bgStatus, v)
    else sessionStorage.removeItem(STORAGE_KEYS.bgStatus)
  } catch {
    // storage bloqueado: o aviso vale só nesta página
  }
}

/**
 * Ao recarregar as conversas no meio de uma resposta, a pergunta sem resposta volta marcada como
 * "interrompida" (sanitizeMessages). Se ela é a da resposta em andamento, vira "carregando" de novo.
 */
function reviveBusyChat(store: { chats: StoredChat<ChatMessage>[] }): void {
  if (!busyChatId) return
  const chat = store.chats.find((c) => c.id === busyChatId)
  const msgs = chat?.messages
  if (!msgs || msgs.length < 2) return
  const last = msgs[msgs.length - 1]
  if (last.role === "assistant" && last.status === "aborted" && last.content === ABORTED_TEXT && msgs[msgs.length - 2].role === "user") {
    msgs[msgs.length - 1] = { role: "assistant", content: "", loading: true }
  }
}

/** Troca o "carregando" pela resposta; se a conversa foi editada no meio (sem pergunta pendente), descarta. */
function placeTurnResult(msgs: ChatMessage[], msg: ChatMessage): boolean {
  const last = msgs[msgs.length - 1]
  if (last?.role === "assistant" && last.loading) {
    msgs[msgs.length - 1] = msg
    return true
  }
  if (last?.role === "user") {
    msgs.push(msg)
    return true
  }
  return false
}

/** Nenhuma interface montada (entre duas páginas): grava direto no repositório do navegador. */
function deliverTurnWithoutUi(chatId: string, msg: ChatMessage): void {
  const store = loadStore<ChatMessage>(sanitizeMessages, STORAGE_KEYS.history)
  reviveBusyChat(store)
  const chat = findChat(store, chatId)
  if (chat && placeTurnResult(chat.messages, msg)) {
    touchChat(chat)
    saveStore(store, chatId)
  }
  if (msg.status === "done") writePendingFab("ready")
  else if (msg.status === "error") writePendingFab("error")
}

/**
 * Parte opcional da montagem do painel (configurações, conta Google, ditado): um erro nela fica
 * registrado no console e não interrompe o resto. Sem isso, a montagem parava no meio e a página
 * ficava com os ouvintes da página anterior (o micromorph reaproveita os nós) e a faixa "Em tela"
 * escondida (BUG-008).
 */
function trySetup<T>(part: string, fn: () => T): T | null {
  try {
    return fn()
  } catch (err) {
    console.error(`[Assistente IA] Falha ao montar ${part}; o restante do painel segue funcionando.`, err)
    return null
  }
}

function initAiChat() {
  const root = document.getElementById("ai-chat-root")
  if (!root || root.dataset.aiBound === "1") return
  root.dataset.aiBound = "1"
  window.addCleanup(() => {
    delete root.dataset.aiBound
  })

  const baseDir = root.dataset.baseUrl || "."
  const currentSlug = (root.dataset.currentSlug || "").replace(/^\/+|\/+$/g, "")
  const currentTitle = (root.dataset.currentTitle || "").trim()
  const onNormativePage = isNormativeSlug(currentSlug)

  const fab = document.getElementById("ai-chat-fab") as HTMLButtonElement | null
  const backdrop = document.getElementById("ai-chat-backdrop") as HTMLElement | null
  const drawer = document.getElementById("ai-chat-drawer") as HTMLElement | null
  const closeBtn = document.getElementById("ai-chat-close") as HTMLButtonElement | null
  const toggleCfgBtn = document.getElementById("ai-chat-toggle-config") as HTMLButtonElement | null
  const newChatBtn = document.getElementById("ai-chat-new") as HTMLButtonElement | null
  const fullscreenBtn = document.getElementById("ai-chat-fullscreen") as HTMLButtonElement | null
  const convToggleBtn = document.getElementById("ai-chat-conv-toggle") as HTMLButtonElement | null
  const fsChip = document.getElementById("ai-fs-context-chip") as HTMLButtonElement | null
  const resizeHandle = document.getElementById("ai-resize-handle") as HTMLElement | null
  const convPanel = document.getElementById("ai-conv-panel") as HTMLElement | null
  const convList = document.getElementById("ai-conv-list") as HTMLElement | null
  const convFoot = document.getElementById("ai-conv-foot") as HTMLElement | null
  const convNewBtn = document.getElementById("ai-conv-new") as HTMLButtonElement | null
  const convScrim = document.getElementById("ai-conv-scrim") as HTMLElement | null
  const statusPill = document.getElementById("ai-chat-status-pill") as HTMLElement | null

  const settingsBackdrop = document.getElementById("ai-settings-modal") as HTMLElement | null
  const providerSel = document.getElementById("ai-provider") as HTMLSelectElement | null
  const baseUrlWrap = document.getElementById("ai-baseurl-wrap") as HTMLElement | null
  const baseUrlInput = document.getElementById("ai-base-url") as HTMLInputElement | null
  const modelSel = document.getElementById("ai-model-select") as HTMLSelectElement | null
  const loadModelsBtn = document.getElementById("ai-load-models-btn") as HTMLButtonElement | null
  const modelsHint = document.getElementById("ai-models-hint") as HTMLElement | null
  const modelCustomInput = document.getElementById("ai-model-custom") as HTMLInputElement | null
  const providerHelp = document.getElementById("ai-provider-help") as HTMLElement | null
  const apiKeyInput = document.getElementById("ai-api-key") as HTMLInputElement | null
  const keyVisBtn = document.getElementById("ai-key-visibility") as HTMLButtonElement | null
  const rememberChk = document.getElementById("ai-remember-key") as HTMLInputElement | null
  const testBtn = document.getElementById("ai-test-btn") as HTMLButtonElement | null
  const forgetBtn = document.getElementById("ai-forget-btn") as HTMLButtonElement | null
  const testResult = document.getElementById("ai-test-result") as HTMLElement | null

  const includeRevokedChk = document.getElementById("ai-include-revoked") as HTMLInputElement | null
  const currentCtxBar = document.getElementById("ai-current-context-bar") as HTMLElement | null
  const useCurrentPageChk = document.getElementById("ai-use-current-page") as HTMLInputElement | null
  const filterScopeRow = document.getElementById("ai-filter-scope") as HTMLElement | null
  const restrictFilterChk = document.getElementById("ai-restrict-filter") as HTMLInputElement | null
  const filterScopeChips = document.getElementById("ai-filter-scope-chips") as HTMLElement | null
  const currentOutBadge = document.getElementById("ai-current-out-of-filter") as HTMLElement | null
  const REVOKED_TITLE = includeRevokedChk?.closest("label")?.getAttribute("title") ?? ""
  const REVOKED_CONTROLLED_TITLE = "Controlado pelo filtro de Situação do acervo"
  /** Com filtro do acervo ativo e a opção marcada, a IA pesquisa só dentro do recorte. */
  const restrictToFilter = () => getAcervoFilter().isActive() && (restrictFilterChk ? restrictFilterChk.checked : true)
  /** Mostra/oculta a linha do recorte, os chips, o selo "fora do filtro" e trava o "Incluir revogadas". */
  const syncFilterScope = () => {
    const f = getAcervoFilter()
    const on = f.isActive()
    if (filterScopeRow) filterScopeRow.hidden = !on
    if (filterScopeChips) {
      filterScopeChips.replaceChildren(
        ...(on ? f.chips() : []).map((chip) => {
          const b = document.createElement("span")
          b.className = "ai-context-badge ai-filter-chip"
          b.textContent = chip.label
          return b
        }),
      )
    }
    const restricting = on && restrictToFilter()
    if (includeRevokedChk) {
      // Só a Situação do filtro decide quais situações entram; Ano/Acervo/Área não travam a caixa
      const controlled = restricting && f.hasStatusFilter()
      const label = includeRevokedChk.closest("label")
      const situacoes = f.getState().situacoes
      const effective = situacoes.includes("revogada") || situacoes.includes("exaurida")
      includeRevokedChk.disabled = controlled
      // travada: mostra o que vale de fato; livre: volta à escolha do usuário
      includeRevokedChk.checked = controlled ? effective : sessionStorage.getItem(STORAGE_KEYS.includeRevoked) === "1"
      label?.classList.toggle("is-disabled", controlled)
      if (controlled) label?.setAttribute("title", REVOKED_CONTROLLED_TITLE)
      else if (REVOKED_TITLE) label?.setAttribute("title", REVOKED_TITLE)
      else label?.removeAttribute("title")
    }
    if (currentOutBadge) currentOutBadge.hidden = !(restricting && onNormativePage && f.matchesSlug(currentSlug) === false)
    refreshIndexStatus()
  }
  /** Contador do topo: "2 no recorte (3.230 indexadas)" quando a IA está restrita ao filtro. */
  function refreshIndexStatus() {
    if (!indexStatusEl || !cachedIndex) return
    const f = getAcervoFilter()
    const inCut = restrictToFilter() ? f.matchingCount() : null
    if (restrictToFilter() && !f.isLoaded()) {
      // índice do filtro ainda não carregado (ex.: filtro aplicado sem abrir o painel): carrega e atualiza
      void f
        .ready()
        .then(() => {
          if (!disposed) refreshIndexStatus()
        })
        .catch(() => {})
    }
    if (inCut === null) {
      indexStatusEl.textContent = `${cachedIndex.total} normas indexadas`
      indexStatusEl.removeAttribute("title")
      return
    }
    indexStatusEl.textContent = `${inCut.toLocaleString("pt-BR")} no recorte (${cachedIndex.total.toLocaleString("pt-BR")} indexadas)`
    indexStatusEl.title = `Recorte do filtro do acervo: ${f.chipsText()}`
  }
  const currentPageTitleEl = document.getElementById("ai-current-page-title") as HTMLElement | null
  const indexStatusEl = document.getElementById("ai-index-status") as HTMLElement | null
  const messagesEl = document.getElementById("ai-chat-messages") as HTMLElement | null
  const form = document.getElementById("ai-chat-form") as HTMLFormElement | null
  const composerBox = document.getElementById("ai-composer-box") as HTMLElement | null
  const expandInputBtn = document.getElementById("ai-expand-input") as HTMLButtonElement | null
  const input = document.getElementById("ai-chat-input") as HTMLTextAreaElement | null
  const sendBtn = document.getElementById("ai-chat-send") as HTMLButtonElement | null
  const stopBtn = document.getElementById("ai-chat-stop") as HTMLButtonElement | null

  const quoteBlock = document.getElementById("ai-quote-block") as HTMLElement | null
  const quoteRefEl = document.getElementById("ai-quote-ref") as HTMLElement | null
  const quoteTextEl = document.getElementById("ai-quote-text") as HTMLElement | null
  const quoteMoreBtn = document.getElementById("ai-quote-more") as HTMLButtonElement | null
  const quoteDismissBtn = document.getElementById("ai-quote-dismiss") as HTMLButtonElement | null
  const quoteExplainBtn = document.getElementById("ai-quote-explain") as HTMLButtonElement | null
  const quoteRelatedBtn = document.getElementById("ai-quote-related") as HTMLButtonElement | null

  // Faixa "Em tela" antes de tudo: nada que falhe adiante na montagem pode deixá-la escondida (BUG-008)
  if (currentCtxBar) currentCtxBar.hidden = !onNormativePage
  if (currentPageTitleEl && onNormativePage) currentPageTitleEl.textContent = currentTitle || currentSlug
  if (useCurrentPageChk) {
    const savedUse = sessionStorage.getItem(STORAGE_KEYS.useCurrentPage)
    useCurrentPageChk.checked = savedUse === null ? true : savedUse === "1"
  }

  if (!fab || !drawer || !providerSel || !modelSel || !modelCustomInput || !apiKeyInput || !messagesEl || !form || !input || !sendBtn) {
    return
  }

  const on = <K extends keyof HTMLElementEventMap>(
    el: EventTarget | null,
    evt: K | string,
    fn: EventListenerOrEventListenerObject,
  ) => {
    if (!el) return
    el.addEventListener(evt, fn)
    window.addCleanup(() => el.removeEventListener(evt, fn))
  }

  // Conversas salvas neste navegador; `history` é sempre o array de mensagens da conversa ativa
  const store = loadStore<ChatMessage>(sanitizeMessages, STORAGE_KEYS.history)
  reviveBusyChat(store) // resposta iniciada em outra página ainda em andamento: mostra "carregando"
  let history: ChatMessage[] = getActiveChat(store).messages
  let keyDebounceTimer: number | null = null
  /** Esta instância foi desmontada por navegação SPA: não redesenha mais nada (a resposta segue no módulo). */
  let disposed = false
  /** Interface desta página (registrada em `mountedUi` no fim da montagem). */
  let uiRef: MountedChatUi | null = null
  let editingIndex: number | null = null
  let feedbackFormIndex: number | null = null
  window.addCleanup(() => {
    disposed = true
    // Não aborta a resposta em andamento: ela termina e é entregue à página que estiver montada
    if (mountedUi && mountedUi === uiRef) mountedUi = null
    if (keyDebounceTimer !== null) {
      window.clearTimeout(keyDebounceTimer)
      keyDebounceTimer = null
    }
  })

  // Instruções personalizadas: gravadas (e enviadas, se permitido) ao fechar a modal
  let customInstructionsField: CustomInstructionsField | null = null
  const settings = settingsBackdrop
    ? trySetup("as Configurações", () =>
        createSettingsModal(settingsBackdrop, on, () => customInstructionsField?.commit()),
      )
    : null

  // Ditado por voz (pt-BR): ao vivo pelo navegador ou gravação + transcrição pela API configurada
  const voiceBtn = document.getElementById("ai-voice-btn") as HTMLButtonElement | null
  const voice = voiceBtn
    ? trySetup("o ditado por voz", () =>
        createVoiceInput({
          input,
          button: voiceBtn,
          statusEl: document.getElementById("ai-voice-status"),
          on,
          getConfig: () => {
            const provider = providerSel.value
            return {
              provider,
              apiKey: apiKeyInput.value.trim() || getSavedApiKey(provider),
              model: getActiveModel(),
              baseUrl: getProviderBaseUrl(provider, baseUrlInput?.value.trim() || ""),
            }
          },
        }),
      )
    : null
  // Navegação SPA: desliga o microfone e libera as faixas de áudio
  window.addCleanup(() => voice?.dispose())
  // Limite manual de tokens na resposta (aba API); vazio = Automático
  const maxTokensField = settingsBackdrop
    ? trySetup("o limite de tokens", () =>
        bindMaxTokensField({
          input: document.getElementById("ai-max-tokens") as HTMLInputElement | null,
          autoBtn: document.getElementById("ai-max-tokens-auto") as HTMLButtonElement | null,
          hint: document.getElementById("ai-max-tokens-hint"),
          providerSel,
          on,
        }),
      )
    : null
  function openSettings(trigger?: HTMLElement | null, tab?: string | null) {
    maxTokensField?.refresh()
    customInstructionsField?.refresh()
    settings?.open(trigger ?? null, tab ?? null)
  }
  const customBlock = document.getElementById("ai-custom-block")
  if (customBlock) {
    customInstructionsField = trySetup("as instruções personalizadas", () =>
      bindCustomInstructions({
        root: customBlock,
        badge: document.getElementById("ai-custom-badge"),
        store: browserUserDataStore(),
        getStrict: () =>
          getEffectiveStrictMode(providerSel.value, Boolean(browserUserDataStore().get().preferences.aiStrictMode))
            .strict,
        isModalOpen: () => Boolean(settings?.isOpen()),
        openSettings: (trigger) => openSettings(trigger, "api"),
        on,
      }),
    )
  }
  if (settingsBackdrop) trySetup("a aba Conta e Dados", () => setupAccountSettings(settingsBackdrop, on))

  // ---------- Conversas ----------
  const activeChat = () => getActiveChat(store)

  /** Grava o repositório; apaga o feedback local das conversas descartadas pelo limite ou pela cota. */
  function persist(chat?: StoredChat<ChatMessage>, touch = false) {
    if (chat && touch) touchChat(chat)
    const dropped = saveStore(store, busyChatId ?? undefined)
    if (dropped.length > 0) removeFeedbackFor(messageIdsOf(dropped))
  }

  /** Troca o array de mensagens da conversa ativa (Editar / Tentar de novo cortam o histórico). */
  function setHistory(next: ChatMessage[]) {
    history = next
    activeChat().messages = next
  }

  function resetTransientUi() {
    editingIndex = null
    feedbackFormIndex = null
  }

  function renderAll() {
    renderMessages()
    convUi?.render()
    updateComposerState()
  }

  // ---------- Trecho citado pela barra de leitura (FEAT-021) ----------
  /** Desenha (ou esconde) o bloquinho acima da caixa de pergunta. Texto sempre por textContent. */
  function renderQuoteBlock() {
    if (disposed || !quoteBlock) return
    const quote = pendingQuote
    quoteBlock.hidden = !quote
    if (!quote) {
      if (quoteRefEl) quoteRefEl.textContent = ""
      if (quoteTextEl) {
        quoteTextEl.textContent = ""
        quoteTextEl.removeAttribute("title")
        quoteTextEl.classList.remove("is-open")
      }
      if (quoteMoreBtn) quoteMoreBtn.hidden = true
      return
    }
    if (quoteRefEl) {
      quoteRefEl.textContent = quoteReference(quote)
      quoteRefEl.title = quoteReference(quote)
    }
    if (quoteTextEl) {
      quoteTextEl.textContent = `“${quote.text}”`
      quoteTextEl.title = quote.text.slice(0, 1200)
      quoteTextEl.classList.remove("is-open")
    }
    if (quoteMoreBtn) {
      quoteMoreBtn.hidden = quote.text.length < 180
      quoteMoreBtn.textContent = "Ver mais"
      quoteMoreBtn.setAttribute("aria-expanded", "false")
    }
    // Com resposta em andamento, os atalhos esperam (o trecho fica guardado, nada é interrompido)
    const busy = busyChatId !== null
    for (const btn of [quoteExplainBtn, quoteRelatedBtn]) {
      if (!btn) continue
      btn.disabled = busy
      if (busy) btn.title = "Aguarde a resposta atual terminar (ou clique em Parar)"
      else btn.removeAttribute("title")
    }
  }

  function clearPendingQuote() {
    pendingQuote = null
    renderQuoteBlock()
  }

  /** Citação repetida na bolha da pergunta já enviada (texto do usuário/da página: só textContent). */
  function buildQuoteEcho(quote: ChatQuote): HTMLElement {
    const box = document.createElement("div")
    box.className = "ai-msg-quote"
    const ref = document.createElement("div")
    ref.className = "ai-msg-quote-ref"
    const name = document.createElement("span")
    name.textContent = quoteReference(quote)
    ref.appendChild(name)
    if (quote.outOfFilter) {
      const badge = document.createElement("span")
      badge.className = "ai-context-badge ai-context-badge--muted"
      badge.textContent = "Fora do filtro"
      badge.title = "A norma de origem está fora do filtro do acervo; entrou na conversa porque você citou o trecho."
      ref.appendChild(badge)
    }
    const text = document.createElement("p")
    text.className = "ai-msg-quote-text"
    text.textContent = `“${quote.text}”`
    text.title = quote.text.slice(0, 1200)
    box.append(ref, text)
    return box
  }

  function activateChat(id: string) {
    if (!findChat(store, id)) return
    store.activeChatId = id
    history = activeChat().messages
    resetTransientUi()
    persist()
    renderAll()
    autoResizeInput()
  }

  function startNewChat() {
    createChat(store) // se a ativa ainda está vazia, reaproveita (não cria outra vazia)
    history = activeChat().messages
    resetTransientUi()
    persist()
    renderAll()
    closeConvOverlay()
    input!.focus()
  }

  function removeChat(id: string) {
    if (busyChatId === id) currentAbort?.abort() // a resposta em andamento era desta conversa
    const removed = deleteChat(store, id)
    if (removed) removeFeedbackFor(messageIdsOf([removed])) // LGPD: o feedback local sai junto
    history = activeChat().messages
    resetTransientUi()
    persist()
    renderAll()
  }

  function removeAllChats() {
    currentAbort?.abort()
    deleteAllChats(store)
    clearFeedbackLog() // LGPD: perguntas/comentários do feedback local saem junto com as conversas
    history = activeChat().messages
    resetTransientUi()
    persist()
    renderAll()
  }

  /** Outra aba gravou as conversas enquanto esta respondia (juntar antes de gravar). */
  let otherTabChanged = false

  /**
   * Recarrega as conversas gravadas por outra aba. `keep` (a conversa que esta aba acabou de responder)
   * prevalece sobre a cópia gravada. A edição/formulário só fecha se a conversa ativa mudou de fato.
   */
  function reloadFromStorage(keep?: StoredChat<ChatMessage>) {
    const before = activeChat()
    const beforeLen = before.messages.length
    const fresh = loadStore<ChatMessage>(sanitizeMessages, STORAGE_KEYS.history)
    reviveBusyChat(fresh)
    if (keep) {
      const pos = fresh.chats.findIndex((c) => c.id === keep.id)
      if (pos >= 0) fresh.chats[pos] = keep // excluída na outra aba: respeita a exclusão
    }
    store.chats = fresh.chats
    if (!findChat(store, store.activeChatId)) store.activeChatId = fresh.activeChatId
    history = activeChat().messages
    if (activeChat().id !== before.id || history.length !== beforeLen) resetTransientUi()
  }

  // ---------- Modo tela cheia e lista de conversas ----------
  const FULLSCREEN_KEY = "mprj_ai_fullscreen_v1"
  const CONV_COLLAPSED_KEY = "mprj_ai_conv_collapsed"
  const htmlEl = document.documentElement
  const isFullscreen = () => htmlEl.classList.contains("ai-chat-fullscreen")
  /** Na tela cheia larga a lista é coluna fixa (recolhível); no painel lateral e em telas estreitas, gaveta. */
  const convIsColumn = () => isFullscreen() && window.innerWidth >= 900
  let convOverlayOpen = false

  function convVisible(): boolean {
    return convIsColumn() ? !drawer!.classList.contains("is-conv-collapsed") : convOverlayOpen
  }

  function syncConvToggle() {
    const visible = convVisible()
    convToggleBtn?.setAttribute("aria-expanded", String(visible))
    const label = visible ? "Ocultar conversas" : "Mostrar conversas"
    convToggleBtn?.setAttribute("aria-label", label)
    if (convToggleBtn) convToggleBtn.title = label
  }

  function setConvVisible(open: boolean) {
    if (convIsColumn()) {
      drawer!.classList.toggle("is-conv-collapsed", !open)
      try {
        localStorage.setItem(CONV_COLLAPSED_KEY, open ? "0" : "1")
      } catch {
        // ignora
      }
    } else {
      convOverlayOpen = open
      drawer!.classList.toggle("is-conv-open", open)
    }
    if (!open && convUi?.cancelTransient()) convUi.render()
    syncConvToggle()
    if (open && !convIsColumn() && !convIsDocked()) {
      convList?.querySelector<HTMLButtonElement>('.ai-conv-item.is-active .ai-conv-open, .ai-conv-open')?.focus()
    }
  }

  /** Painel largo (≥ 620px, via @container): a lista fica acoplada ao lado do chat, sem película. */
  const convIsDocked = () => convOverlayOpen && !!convPanel && getComputedStyle(convPanel).position !== "absolute"

  /** Fecha a gaveta sobreposta (a lista acoplada ao lado do chat continua aberta). */
  function closeConvOverlay() {
    if (convOverlayOpen && !convIsDocked()) setConvVisible(false)
  }

  function setFullscreen(enabled: boolean) {
    htmlEl.classList.toggle("ai-chat-fullscreen", enabled)
    requestAnimationFrame(() => autoResizeInput()) // largura da caixa muda com a tela cheia
    try {
      sessionStorage.setItem(FULLSCREEN_KEY, enabled ? "1" : "0")
    } catch {
      // ignora
    }
    convOverlayOpen = false
    drawer!.classList.remove("is-conv-open")
    drawer!.setAttribute("aria-modal", String(enabled))
    if (fullscreenBtn) {
      const label = enabled ? "Voltar para o painel lateral" : "Expandir para tela cheia"
      fullscreenBtn.innerHTML = aiIcon(enabled ? "minimize" : "maximize", 16) // SVG estático
      fullscreenBtn.title = label
      fullscreenBtn.setAttribute("aria-label", label)
      fullscreenBtn.setAttribute("aria-pressed", String(enabled))
    }
    if (fsChip) fsChip.hidden = !enabled
    syncConvToggle()
    // Ao voltar ao painel, as colunas da wiki se ajustam na hora à largura restaurada
    syncCompactClasses()
  }

  const convUi = convList
    ? createConversationList(convList, convFoot, on, {
        list: () => sortedChats(store),
        activeId: () => store.activeChatId,
        busyId: () => busyChatId,
        onOpen(id) {
          if (id !== store.activeChatId) activateChat(id)
          closeConvOverlay()
          input!.focus()
        },
        onRename(id, title) {
          renameChat(store, id, title)
          persist()
        },
        onDelete: (id) => removeChat(id),
        onDeleteAll: () => removeAllChats(),
      })
    : null

  function getActiveModel(): string {
    if (modelSel!.value === "__custom__" || modelSel!.hidden) {
      return modelCustomInput!.value.trim()
    }
    return modelSel!.value
  }

  function setModelsHint(text: string, state: "default" | "synced" | "error" = "default") {
    if (!modelsHint) return
    modelsHint.textContent = text
    modelsHint.classList.remove("is-synced", "is-error")
    if (state === "synced") modelsHint.classList.add("is-synced")
    if (state === "error") modelsHint.classList.add("is-error")
  }

  function updateStatusBadge() {
    const hasKey = apiKeyInput!.value.trim().length > 0 || providerSel!.value === "custom"
    const model = getActiveModel()
    if (statusPill) {
      if (hasKey && model) {
        statusPill.textContent = `${PROVIDERS[providerSel!.value]?.label ?? "API"} · ${model}`
        statusPill.classList.add("is-ready")
      } else {
        statusPill.textContent = "Configure sua chave"
        statusPill.classList.remove("is-ready")
      }
    }
  }

  function populateModelSelect(
    providerKey: string,
    models: ModelOption[],
    options: { preferredId?: string; isSynced?: boolean } = {},
  ) {
    const { preferredId, isSynced = false } = options
    modelSel!.innerHTML = ""

    if (models.length === 0 && providerKey === "custom") {
      modelSel!.hidden = true
      modelCustomInput!.hidden = false
      setModelsHint(
        'Informe a Base URL e clique em "Carregar modelos da chave" ou digite o modelo manualmente.',
        "default",
      )
      updateStatusBadge()
      return
    }

    modelSel!.hidden = false
    if (models.length === 0) {
      const placeholder = document.createElement("option")
      placeholder.value = ""
      placeholder.textContent = "— Cole sua chave e clique em Carregar modelos —"
      modelSel!.appendChild(placeholder)
    }
    for (const m of models) {
      const opt = document.createElement("option")
      opt.value = m.id
      opt.textContent = m.label
      modelSel!.appendChild(opt)
    }

    const customOpt = document.createElement("option")
    customOpt.value = "__custom__"
    customOpt.textContent = "Outro modelo (digitar manualmente)"
    modelSel!.appendChild(customOpt)

    if (preferredId && Array.from(modelSel!.options).some((o) => o.value === preferredId)) {
      modelSel!.value = preferredId
    } else if (models.length > 0) {
      modelSel!.value = pickBestDefaultModel(providerKey, models)
    } else {
      modelSel!.value = ""
    }

    saveModel(providerKey, modelSel!.value)
    modelCustomInput!.hidden = modelSel!.value !== "__custom__"

    if (isSynced) {
      setModelsHint(
        `✓ ${models.length} modelos carregados diretamente da sua conta (${PROVIDERS[providerKey]?.label ?? providerKey}).`,
        "synced",
      )
    } else {
      setModelsHint(
        'Cole sua chave e clique em "Carregar modelos da chave" para listar os modelos disponíveis na sua conta.',
        "default",
      )
    }
    updateStatusBadge()
  }

  /** Preenche chave, "Lembrar chave" e modelo digitado com o que está salvo para este provedor. */
  function loadProviderCredentials(providerKey: string) {
    apiKeyInput!.value = getSavedApiKey(providerKey)
    if (rememberChk) rememberChk.checked = isApiKeyRemembered(providerKey)
    modelCustomInput!.value = getSavedModelCustom(providerKey)
  }

  function renderProviderOptions(providerKey: string, preserveSaved = false) {
    const preset = PROVIDERS[providerKey] || PROVIDERS.gemini
    if (baseUrlWrap) baseUrlWrap.hidden = providerKey !== "custom"

    if (providerHelp) {
      const stepsHtml = (preset.steps || []).map((s) => `<li>${escapeHtml(s)}</li>`).join("")
      const linkHtml = preset.keyUrl
        ? `<a href="${escapeHtml(preset.keyUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(preset.keyLinkText || "Gerar chave de API")} ↗</a>`
        : `<strong>Configuração avançada (OpenAI-Compatível)</strong>`
      providerHelp.innerHTML = `${linkHtml}<details><summary>Passo a passo rápido (3 passos)</summary><ol>${stepsHtml}</ol></details>`
    }

    const cached = loadCachedModels(providerKey)
    const savedModel = preserveSaved ? getSavedModel(providerKey) : ""

    if (cached && cached.length > 0) {
      populateModelSelect(providerKey, cached, { preferredId: savedModel || undefined, isSynced: true })
    } else {
      populateModelSelect(providerKey, preset.models, { preferredId: savedModel || undefined, isSynced: false })
    }
  }

  async function syncModelsForCurrentProvider(silentIfMissingKey = false): Promise<ModelOption[] | null> {
    const provider = providerSel!.value
    const apiKey = apiKeyInput!.value.trim()
    const baseUrl = baseUrlInput?.value.trim() || ""

    if (silentIfMissingKey) {
      if (provider !== "custom" && !apiKey) return null
      if (provider === "custom" && !baseUrl) return null
    }

    if (loadModelsBtn) {
      loadModelsBtn.disabled = true
      loadModelsBtn.textContent = "Carregando..."
    }
    setModelsHint("Consultando modelos disponíveis na API...", "default")

    try {
      const fetched = await fetchModelsFromApi(provider, apiKey, baseUrl)
      saveCachedModels(provider, fetched)
      const currentChoice = modelSel!.value
      const keepCurrent =
        currentChoice !== "__custom__" && fetched.some((m) => m.id === currentChoice)
          ? currentChoice
          : pickBestDefaultModel(provider, fetched)
      populateModelSelect(provider, fetched, { preferredId: keepCurrent, isSynced: true })
      return fetched
    } catch (err: any) {
      setModelsHint(`Não foi possível listar modelos: ${err?.message || "erro de rede/CORS"}`, "error")
      return null
    } finally {
      if (loadModelsBtn) {
        loadModelsBtn.disabled = false
        loadModelsBtn.textContent = "Carregar modelos da chave"
      }
    }
  }

  function newMsgRow(role: ChatMessage["role"]): HTMLDivElement {
    const row = document.createElement("div")
    row.className = `ai-msg-row ai-msg-row-${role}`
    return row
  }

  /** Respostas com as fontes abertas pela pessoa (sobrevive aos redesenhos da lista nesta página). */
  const openSources = new Set<string>()

  /**
   * Fontes da resposta num bloco recolhido por padrão (<details>): o resumo mostra só a contagem e,
   * ao abrir, vêm os Termos expandidos e as Normas consultadas. Sem nada para mostrar, não desenha.
   */
  function renderSources(msg: ChatMessage, bubble: HTMLElement) {
    const sources = msg.sources ?? []
    const expansions = msg.expansions ?? []
    if (sources.length === 0 && expansions.length === 0) return

    const details = document.createElement("details")
    details.className = "ai-msg-sources-details"
    const key = msg.messageId
    if (key && openSources.has(key)) details.open = true
    details.addEventListener("toggle", () => {
      if (!key) return
      if (details.open) openSources.add(key)
      else openSources.delete(key)
    })

    const summary = document.createElement("summary")
    summary.className = "ai-msg-sources-summary"
    const label = document.createElement("span")
    label.textContent =
      sources.length === 0
        ? "Detalhes da busca"
        : sources.length === 1
          ? "Fontes (1 norma consultada)"
          : `Fontes (${sources.length} normas consultadas)`
    summary.appendChild(label)
    summary.insertAdjacentHTML(
      "beforeend",
      '<svg class="ai-msg-sources-chevron" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">' +
        '<path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    )
    details.appendChild(summary)

    const srcBox = document.createElement("div")
    srcBox.className = "ai-msg-sources"
    let expHtml = ""
    if (expansions.length > 0) {
      const expLine = expansions
        .map((e) => `${escapeHtml(e.trigger)} → ${escapeHtml(e.targets.join(", "))}`)
        .join(" · ")
      expHtml = `<div class="ai-msg-expansions"><span class="ai-expansions-label">Termos expandidos:</span> ${expLine}</div>`
    }
    const links = sources
      .map((s) => {
        const href = resolveSiteUrl(baseDir, `${s.slug}.html`)
        const badge = getShortCollectionBadge(s)
        return `<span class="ai-source-badge">${escapeHtml(badge)}</span> <a href="${escapeHtml(href)}" class="internal" data-slug="${escapeHtml(s.slug)}">${escapeHtml(s.titulo)}</a> (${escapeHtml(s.status)})`
      })
      .join(" · ")
    srcBox.innerHTML = sources.length > 0 ? `${expHtml}<strong>Normas consultadas:</strong>${links}` : expHtml
    details.appendChild(srcBox)
    bubble.appendChild(details)
  }

  /** Texto do usuário como no Markdown (parágrafos e quebras de linha), mas só por textContent. */
  function fillPlainText(bubble: HTMLElement, text: string) {
    bubble.textContent = ""
    for (const block of text.replace(/\r\n?/g, "\n").split(/\n\s*\n/)) {
      if (!block.trim()) continue
      const p = document.createElement("p")
      block.trim().split("\n").forEach((line, i) => {
        if (i > 0) p.appendChild(document.createElement("br"))
        p.appendChild(document.createTextNode(line))
      })
      bubble.appendChild(p)
    }
  }

  // ---- Streaming: bolha ao vivo com o texto parcial ----
  /** Texto parcial (markdown seguro) + cursor discreto no fim do último bloco. */
  function fillLiveBubble(bubble: HTMLElement, text: string) {
    bubble.innerHTML = renderMarkdown(text, baseDir)
    const cursor = document.createElement("span")
    cursor.className = "ai-stream-cursor"
    cursor.setAttribute("aria-hidden", "true")
    let target: Element = bubble
    const last = bubble.lastElementChild
    if (last) target = last.matches("ul, ol, blockquote") ? (last.lastElementChild ?? last) : last
    // Bloco cercado ainda aberto: o cursor fica no fim do texto do bloco
    if (target.matches(".ai-code-block")) target = target.querySelector("code") ?? bubble
    else if (target.matches("pre, table, hr, .ai-table-wrap")) target = bubble
    target.appendChild(cursor)
  }

  const STREAM_MIN_MS = 40
  let streamFrame = 0
  let streamTimer = 0
  let lastStreamPaint = 0
  /** Junta os trechos (no máximo um desenho por quadro e a cada ~40 ms) e desenha a bolha ao vivo. */
  function scheduleStreamPaint() {
    if (disposed || streamFrame || streamTimer) return
    const wait = STREAM_MIN_MS - (performance.now() - lastStreamPaint)
    const paint = () => {
      streamFrame = requestAnimationFrame(() => {
        streamFrame = 0
        paintStream()
      })
    }
    if (wait > 0) {
      streamTimer = window.setTimeout(() => {
        streamTimer = 0
        paint()
      }, wait)
    } else paint()
  }

  function paintStream() {
    if (disposed || drawer!.hidden) return // painel fechado: ao abrir, renderMessages desenha o parcial
    if (activeTurn.chatId === null || activeTurn.chatId !== store.activeChatId || !activeTurn.partialText) return
    const bubble = messagesEl!.querySelector<HTMLElement>(".ai-msg.is-live")
    if (!bubble) return
    lastStreamPaint = performance.now()
    // Só acompanha o fim se a pessoa já estava perto dele (rolou para cima para ler? não puxa de volta)
    const nearBottom = messagesEl!.scrollHeight - messagesEl!.scrollTop - messagesEl!.clientHeight < 80
    fillLiveBubble(bubble, activeTurn.partialText)
    if (nearBottom) messagesEl!.scrollTop = messagesEl!.scrollHeight
  }

  window.addCleanup(() => {
    if (streamFrame) cancelAnimationFrame(streamFrame)
    if (streamTimer) window.clearTimeout(streamTimer)
  })

  function renderMessages() {
    if (disposed) return
    messagesEl!.innerHTML = ""
    if (history.length === 0) {
      const welcome = document.createElement("div")
      welcome.className = "ai-msg ai-msg-system"
      welcome.innerHTML =
        "<p><strong>Olá!</strong> Faça uma pergunta em português sobre as Resoluções GPGJ, Resoluções Conjuntas do MPRJ e Atos do CNMP.</p>" +
        "<p>O assistente pesquisa localmente nos 3 acervos (priorizando normas vigentes e alteradas), verifica alterações/revogações posteriores e responde usando a chave de API configurada por você.</p>"
      messagesEl!.appendChild(welcome)
      return
    }

    const busy = currentAbort !== null
    history.forEach((msg, i) => {
      const row = newMsgRow(msg.role)

      if (msg.role === "user" && editingIndex === i) {
        row.classList.add("is-editing")
        row.appendChild(buildEditBox(msg.content, i))
        messagesEl!.appendChild(row)
        return
      }

      const bubble = document.createElement("div")
      bubble.className = `ai-msg ai-msg-${msg.role}`
      // Interrompida com texto já recebido: o texto fica legível e ganha um aviso no fim
      const partialAborted = msg.status === "aborted" && msg.content !== ABORTED_TEXT
      if (msg.status === "error") bubble.classList.add("is-error")
      if (msg.status === "aborted") bubble.classList.add(partialAborted ? "is-partial" : "is-aborted")
      if (msg.loading) {
        // Bolha da resposta em andamento: atualizada ao vivo por streamUpdate()
        bubble.classList.add("is-live")
        bubble.setAttribute("aria-busy", "true")
        const streamingHere =
          i === history.length - 1 && activeTurn.chatId !== null && activeTurn.chatId === store.activeChatId
        if (streamingHere && activeTurn.partialText) fillLiveBubble(bubble, activeTurn.partialText)
        else
          bubble.innerHTML =
            '<span class="ai-loading-indicator">' +
            '<span class="ai-spinner" aria-hidden="true"></span>' +
            "<span>Pesquisando normas e consultando a IA</span>" +
            '<span class="ai-loading-dots" aria-hidden="true"><span></span><span></span><span></span></span>' +
            "</span>"
      } else {
        // Pergunta do usuário: texto puro (textContent); só a resposta da IA passa pelo Markdown seguro
        if (msg.role === "user") fillPlainText(bubble, msg.content)
        else bubble.innerHTML = renderMarkdown(msg.content, baseDir)
        if (msg.role === "user" && msg.quote) bubble.prepend(buildQuoteEcho(msg.quote))
        if (partialAborted) {
          const note = document.createElement("p")
          note.className = "ai-msg-partial-note"
          note.textContent = "Resposta interrompida: o texto acima ficou incompleto."
          bubble.appendChild(note)
        }
        if (msg.role === "assistant" && msg.truncated && !partialAborted) {
          const note = document.createElement("p")
          note.className = "ai-msg-partial-note"
          note.textContent =
            msg.truncated === "safety"
              ? "Resposta cortada pelo filtro de segurança do provedor: o texto acima pode estar incompleto."
              : "A resposta atingiu o limite de tamanho do modelo: o texto acima ficou incompleto. Peça para continuar ou tente de novo."
          bubble.appendChild(note)
        }
        if (msg.role === "assistant" && msg.autoAdjusted && !partialAborted) {
          const note = document.createElement("p")
          note.className = "ai-msg-partial-note"
          note.textContent = autoAdjustNote(msg.autoAdjusted)
          bubble.appendChild(note)
        }
      }
      renderSources(msg, bubble)
      row.appendChild(bubble)

      if (msg.role === "user") {
        row.appendChild(buildUserActions(i, busy))
      } else if (msg.role === "assistant") {
        const canRetry = i > 0 && history[i - 1].role === "user"
        const formOpen = feedbackFormIndex === i
        const bar = buildAssistantActions(msg, i, busy, canRetry, formOpen)
        if (bar) row.appendChild(bar)
        if (formOpen) {
          row.appendChild(buildFeedbackForm(i))
        }
      }
      messagesEl!.appendChild(row)
    })

    if (editingIndex !== null) {
      const ta = messagesEl!.querySelector<HTMLTextAreaElement>(".ai-edit-textarea")
      if (ta) {
        ta.focus()
        ta.setSelectionRange(ta.value.length, ta.value.length)
      }
      return
    }
    if (feedbackFormIndex !== null) {
      messagesEl!.querySelector<HTMLElement>(".ai-feedback-form")?.scrollIntoView({ block: "nearest" })
      return
    }
    messagesEl!.scrollTop = messagesEl!.scrollHeight
  }

  // ---- Caixa de pergunta: cresce sozinha até ~6 linhas; "Expandir" só aparece quando o texto passa disso ----
  const COMPOSER_MAX_PX = 150
  const chatMain = drawer.querySelector<HTMLElement>(".ai-chat-main")
  const isComposerExpanded = () => Boolean(composerBox?.classList.contains("is-expanded"))

  function autoResizeInput() {
    if (!input) return
    if (isComposerExpanded()) {
      input.style.height = "" // no modo expandido a altura vem do CSS (~70% da área do chat)
      if (expandInputBtn) expandInputBtn.hidden = false
      return
    }
    input.style.height = "auto"
    const contentPx = input.scrollHeight
    input.style.height = `${Math.min(contentPx, COMPOSER_MAX_PX)}px`
    if (expandInputBtn) expandInputBtn.hidden = contentPx < COMPOSER_MAX_PX
  }

  function setComposerExpanded(expanded: boolean) {
    composerBox?.classList.toggle("is-expanded", expanded)
    chatMain?.classList.toggle("is-composer-expanded", expanded)
    if (expandInputBtn) {
      const label = expanded ? "Recolher caixa de texto" : "Expandir caixa de texto"
      expandInputBtn.setAttribute("aria-pressed", String(expanded))
      expandInputBtn.title = label
      expandInputBtn.setAttribute("aria-label", label)
      expandInputBtn.innerHTML = aiIcon(expanded ? "minimize" : "maximize", 15) // SVG estático
    }
    autoResizeInput()
  }

  /**
   * Durante o envio, "Enviar" dá lugar a "Parar" na conversa que está respondendo.
   * Nas outras conversas, Enviar fica desabilitado (uma resposta por vez) e o title explica o porquê.
   */
  function updateComposerState() {
    const busyHere = busyChatId !== null && busyChatId === store.activeChatId
    const busyElsewhere = busyChatId !== null && !busyHere
    sendBtn!.hidden = busyHere
    sendBtn!.disabled = busyChatId !== null
    if (busyElsewhere) {
      const other = findChat(store, busyChatId!)
      sendBtn!.title = `Aguarde a resposta na conversa “${other?.title ?? ""}” (ou clique em Parar lá)`
    } else {
      sendBtn!.removeAttribute("title")
    }
    if (stopBtn) {
      stopBtn.hidden = !busyHere
      stopBtn.classList.toggle("is-loading", busyHere)
    }
    form!.setAttribute("aria-busy", String(busyHere))
    voice?.setBusy(busyChatId !== null) // microfone desabilitado enquanto a IA responde
    renderQuoteBlock() // atalhos do trecho citado acompanham o estado "respondendo"
  }

  // ---- Indicador no botão flutuante (resposta em andamento / pronta / com erro com o painel fechado) ----
  type FabStatus = "idle" | "loading" | "ready" | "error"
  const fabIdleLabel = fab.getAttribute("aria-label") || "Abrir Assistente IA"
  const fabIdleTitle = fab.getAttribute("title") || ""
  const FAB_LABELS: Record<Exclude<FabStatus, "idle">, string> = {
    loading: "Assistente IA está respondendo...",
    ready: "Resposta pronta — clique para abrir o Assistente IA",
    error: "Erro ao responder — clique para tentar novamente",
  }
  /** Recalcula o estado do botão: gerando > aviso pendente > normal. Com o painel aberto, sempre normal. */
  function syncFabStatus() {
    const closed = drawer!.hidden
    const status: FabStatus = !closed ? "idle" : busyChatId !== null ? "loading" : readPendingFab() ?? "idle"
    fab!.dataset.bgStatus = status
    const label = status === "idle" ? fabIdleLabel : FAB_LABELS[status]
    fab!.setAttribute("aria-label", label)
    fab!.title = status === "idle" ? fabIdleTitle : label
  }

  function setDrawerOpen(open: boolean) {
    drawer!.hidden = !open
    if (backdrop) backdrop.hidden = !open
    document.documentElement.classList.toggle("ai-chat-open", open)
    fab!.setAttribute("aria-expanded", String(open))
    sessionStorage.setItem(STORAGE_KEYS.isOpen, open ? "1" : "0")
    if (open) writePendingFab(null) // abriu o painel: o aviso foi visto
    syncFabStatus()
    if (open) paintStream() // resposta em streaming com o painel fechado: mostra o que já chegou
    if (!open) {
      voice?.cancel() // painel fechado: microfone desligado
      if (isFullscreen()) setFullscreen(false)
      if (convOverlayOpen) setConvVisible(false)
    }
    syncCompactClasses()
    // Tela pequena (gaveta por cima da página): um painel por vez
    if (open && window.innerWidth < 1024) document.dispatchEvent(new CustomEvent("mprj:notes-close", { detail: {} }))
    if (open) {
      // Com o painel escondido a rolagem não tem efeito: ao mostrar, vai para a última mensagem
      if (editingIndex === null && feedbackFormIndex === null) {
        messagesEl!.scrollTop = messagesEl!.scrollHeight
        // de novo no próximo quadro: barras do painel (ex.: "Em tela") ainda podem mudar a altura
        requestAnimationFrame(() => {
          if (!disposed) messagesEl!.scrollTop = messagesEl!.scrollHeight
        })
      }
      void loadAiIndex(baseDir, indexStatusEl)
        .then(() => {
          if (!disposed) refreshIndexStatus()
        })
        .catch(() => {})
      refreshIndexStatus()
      // Se já existe chave salva mas os modelos ainda não estão no cache, sincroniza automaticamente
      if (!loadCachedModels(providerSel!.value) && getSavedApiKey(providerSel!.value)) {
        void syncModelsForCurrentProvider(true)
      }
    }
  }

  // Reidrata preferências salvas
  const savedProvider = localStorage.getItem(STORAGE_KEYS.provider) || "gemini"
  providerSel.value = PROVIDERS[savedProvider] ? savedProvider : "gemini"
  if (baseUrlInput) baseUrlInput.value = localStorage.getItem(STORAGE_KEYS.baseUrl) || ""
  loadProviderCredentials(providerSel.value)
  if (includeRevokedChk) {
    includeRevokedChk.checked = sessionStorage.getItem(STORAGE_KEYS.includeRevoked) === "1"
  }
  if (restrictFilterChk) {
    const savedRestrict = sessionStorage.getItem(STORAGE_KEYS.restrictFilter)
    restrictFilterChk.checked = savedRestrict === null ? true : savedRestrict === "1"
  }
  syncFilterScope()

  renderProviderOptions(providerSel.value, true)
  try {
    drawer.classList.toggle("is-conv-collapsed", localStorage.getItem(CONV_COLLAPSED_KEY) === "1")
  } catch {
    // ignora
  }
  renderAll()
  autoResizeInput()

  // A classe do <html> sobrevive à navegação SPA; aqui só alinhamos o painel recém-desenhado a ela
  setDrawerOpen(sessionStorage.getItem(STORAGE_KEYS.isOpen) === "1")
  setFullscreen(!drawer.hidden && sessionStorage.getItem(FULLSCREEN_KEY) === "1")
  bindResizeHandle(resizeHandle, on)
  refreshPanelLayout()

  // Eventos de UI (registrados via window.addCleanup)
  on(fab, "click", () => setDrawerOpen(drawer.hidden))
  on(closeBtn, "click", () => setDrawerOpen(false))
  on(backdrop, "click", () => setDrawerOpen(false))
  // Esc em camadas: modal ⚙ (trata antes, na captura) → edição/formulário 👎/renomear (param a propagação)
  // → confirmação na lista → gaveta de conversas → tela cheia → fechar o painel
  on(document, "keydown", (e: Event) => {
    const ke = e as KeyboardEvent
    if (ke.key !== "Escape" || drawer.hidden || settings?.isOpen()) return
    // Esc digitado em outro componente da página (ex.: busca Ctrl+K) é dele, não do painel
    const t = ke.target
    if (t instanceof Element && !drawer.contains(t) && t !== document.body && t !== document.documentElement) return
    // Ditado em andamento: Esc só desliga o microfone (o painel continua aberto)
    if (voice?.isActive()) {
      voice.cancel()
      return
    }
    // Caixa de pergunta expandida com foco: Esc só recolhe a caixa
    if (t === input && isComposerExpanded()) {
      setComposerExpanded(false)
      return
    }
    if (convUi?.cancelTransient()) {
      convUi.render()
      return
    }
    if (convOverlayOpen) {
      setConvVisible(false)
      convToggleBtn?.focus()
      return
    }
    if (isFullscreen()) {
      setFullscreen(false)
      fullscreenBtn?.focus()
      return
    }
    setDrawerOpen(false)
  })
  // Tela cheia é modal: Tab circula só dentro do painel (a página por trás fica escondida)
  on(window, "keydown", (e: Event) => {
    const ke = e as KeyboardEvent
    if (ke.key !== "Tab" || !isFullscreen() || drawer.hidden || settings?.isOpen()) return
    const items = Array.from(
      drawer.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => el.offsetParent !== null)
    if (items.length === 0) return
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement
    if (ke.shiftKey && (active === first || !drawer.contains(active))) {
      ke.preventDefault()
      last.focus()
    } else if (!ke.shiftKey && (active === last || !drawer.contains(active))) {
      ke.preventDefault()
      first.focus()
    }
  })
  on(convToggleBtn, "click", () => setConvVisible(!convVisible()))
  on(convScrim, "click", () => setConvVisible(false))
  on(newChatBtn, "click", () => startNewChat())
  on(convNewBtn, "click", () => startNewChat())
  on(fullscreenBtn, "click", () => setFullscreen(!isFullscreen()))
  on(fsChip, "click", () => setFullscreen(false))
  // Link de norma dentro de uma resposta, na tela cheia: volta ao painel antes da navegação SPA seguir
  on(messagesEl, "click", (e: Event) => {
    if (!isFullscreen()) return
    const link = (e.target as HTMLElement | null)?.closest("a.internal")
    if (link) setFullscreen(false)
  })
  on(window, "resize", () => {
    syncConvToggle()
    autoResizeInput()
  })
  // Outra aba mexeu nas conversas: recarrega (se esta aba não estiver respondendo)
  on(window, "storage", (e: Event) => {
    const se = e as StorageEvent
    if (se.key !== CHATS_KEY) return
    // Respondendo: não troca o repositório no meio; junta tudo ao terminar (finally do runTurn)
    if (currentAbort) {
      otherTabChanged = true
      return
    }
    reloadFromStorage()
    renderAll()
  })
  on(toggleCfgBtn, "click", () => openSettings(toggleCfgBtn))
  on(statusPill, "click", () => openSettings(statusPill))
  // Botão de Configurações do cabeçalho global (FEAT-013): mesma modal, foco volta a quem abriu
  on(document as unknown as EventTarget, "mprj:open-settings", (e: Event) => {
    const detail = (e as CustomEvent<{ trigger?: HTMLElement | null; tab?: string | null }>).detail
    openSettings(detail?.trigger ?? null, detail?.tab ?? null)
  })
  on(stopBtn, "click", () => {
    currentAbort?.abort()
  })
  // Meu Acervo (FEAT-022) aberto em tela pequena: este painel fecha (sem interromper a resposta)
  on(document as unknown as EventTarget, "mprj:ai-chat-close", () => {
    if (!drawer.hidden) setDrawerOpen(false)
  })

  // Barra de leitura (FEAT-021): "Perguntar à IA" sobre um trecho. Abre o painel na conversa ativa
  // (nunca cria nem apaga conversa) e NÃO interrompe uma resposta em andamento: só guarda o trecho.
  on(document as unknown as EventTarget, AI_QUOTE_EVENT, (e: Event) => {
    const quote = cleanQuote((e as CustomEvent<unknown>).detail)
    if (!quote) return
    pendingQuote = quote
    renderQuoteBlock()
    setDrawerOpen(true)
    quoteBlock?.scrollIntoView({ block: "nearest" })
    input.focus({ preventScroll: true })
  })
  on(quoteDismissBtn, "click", () => {
    clearPendingQuote()
    input.focus({ preventScroll: true })
  })
  on(quoteMoreBtn, "click", () => {
    if (!quoteTextEl || !quoteMoreBtn) return
    const open = !quoteTextEl.classList.contains("is-open")
    quoteTextEl.classList.toggle("is-open", open)
    quoteMoreBtn.textContent = open ? "Ver menos" : "Ver mais"
    quoteMoreBtn.setAttribute("aria-expanded", String(open))
  })
  /** Atalho de 1 clique: envia a instrução pronta junto com o trecho citado. */
  const sendQuoteShortcut = (kind: "explain" | "related", trigger: HTMLButtonElement | null) => {
    if (currentAbort || !pendingQuote) return
    if (!ensureConfigured(trigger)) return
    const quote: ChatQuote = { ...pendingQuote, kind }
    pendingQuote = null
    history.push({ role: "user", content: QUOTE_SHORTCUTS[kind], quote })
    void runTurn()
  }
  on(quoteExplainBtn, "click", () => sendQuoteShortcut("explain", quoteExplainBtn))
  on(quoteRelatedBtn, "click", () => sendQuoteShortcut("related", quoteRelatedBtn))

  // Modo estrito (somente acervo) × Consultora Jurídica: preferência em preferences.aiStrictMode (Meus Dados)
  const strictChk = document.getElementById("ai-strict-mode") as HTMLInputElement | null
  const strictRow = document.getElementById("ai-strict-row") as HTMLElement | null
  const strictBadge = document.getElementById("ai-strict-badge") as HTMLElement | null
  const strictUserStore = browserUserDataStore()
  const syncStrictUi = () => {
    const mode = getEffectiveStrictMode(providerSel.value, Boolean(strictUserStore.get().preferences.aiStrictMode))
    if (strictChk) {
      strictChk.checked = mode.strict
      strictChk.disabled = mode.locked
    }
    if (strictRow) {
      strictRow.classList.toggle("is-disabled", mode.locked)
      if (mode.locked) strictRow.title = "Este motor roda no próprio navegador e só responde no modo estrito"
      else strictRow.removeAttribute("title")
    }
    if (strictBadge) strictBadge.hidden = !mode.strict
  }
  syncStrictUi()
  on(strictChk, "change", () => {
    const value = Boolean(strictChk?.checked)
    // Grava false explícito: senão a cópia da nuvem com true voltaria na próxima sincronização
    strictUserStore.update((draft) => {
      draft.preferences.aiStrictMode = value
    })
    syncStrictUi()
  })
  // Preferência trocada em outra aba ou vinda da nuvem (Meus Dados)
  document.addEventListener(USER_DATA_EVENT, syncStrictUi)
  window.addCleanup(() => document.removeEventListener(USER_DATA_EVENT, syncStrictUi))

  on(providerSel, "change", () => {
    // Os dados do provedor anterior já estão salvos (cada campo grava ao digitar); traz os do novo
    if (keyDebounceTimer !== null) window.clearTimeout(keyDebounceTimer)
    keyDebounceTimer = null
    localStorage.setItem(STORAGE_KEYS.provider, providerSel.value)
    loadProviderCredentials(providerSel.value)
    if (testResult) testResult.hidden = true
    renderProviderOptions(providerSel.value, true)
    updateStatusBadge()
    syncStrictUi()
    if (looksLikePlausibleApiKey(providerSel.value, apiKeyInput.value)) {
      void syncModelsForCurrentProvider(true)
    }
  })

  on(modelSel, "change", () => {
    saveModel(providerSel.value, modelSel.value)
    modelCustomInput.hidden = modelSel.value !== "__custom__"
    updateStatusBadge()
  })

  on(modelCustomInput, "input", () => {
    saveModelCustom(providerSel.value, modelCustomInput.value)
    updateStatusBadge()
  })

  on(baseUrlInput, "input", () => {
    if (baseUrlInput) localStorage.setItem(STORAGE_KEYS.baseUrl, baseUrlInput.value.trim())
  })

  on(loadModelsBtn, "click", () => {
    void syncModelsForCurrentProvider(false)
  })

  on(apiKeyInput, "input", () => {
    const val = apiKeyInput.value.trim()
    saveApiKey(providerSel.value, val, Boolean(rememberChk?.checked))
    updateStatusBadge()

    if (keyDebounceTimer !== null) window.clearTimeout(keyDebounceTimer)
    if (looksLikePlausibleApiKey(providerSel.value, val)) {
      keyDebounceTimer = window.setTimeout(() => {
        void syncModelsForCurrentProvider(true)
      }, 650)
    }
  })

  on(rememberChk, "change", () => {
    saveApiKey(providerSel.value, apiKeyInput.value.trim(), Boolean(rememberChk?.checked))
  })

  on(includeRevokedChk, "change", () => {
    sessionStorage.setItem(STORAGE_KEYS.includeRevoked, includeRevokedChk?.checked ? "1" : "0")
  })

  on(useCurrentPageChk, "change", () => {
    sessionStorage.setItem(STORAGE_KEYS.useCurrentPage, useCurrentPageChk?.checked ? "1" : "0")
  })

  on(restrictFilterChk, "change", () => {
    sessionStorage.setItem(STORAGE_KEYS.restrictFilter, restrictFilterChk?.checked ? "1" : "0")
    syncFilterScope()
  })

  const onAcervoFilterChange = () => syncFilterScope()
  document.addEventListener(FILTER_CHANGE_EVENT, onAcervoFilterChange)
  window.addCleanup(() => document.removeEventListener(FILTER_CHANGE_EVENT, onAcervoFilterChange))

  on(input, "input", () => {
    autoResizeInput()
  })

  on(expandInputBtn, "click", () => {
    setComposerExpanded(!isComposerExpanded())
    input.focus()
  })
  // A largura da caixa muda com o painel (arraste, tela cheia, janela): recalcula linhas e o botão Expandir
  if (composerBox && "ResizeObserver" in window) {
    let lastWidth = 0
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect.width ?? 0)
      if (w === lastWidth) return
      lastWidth = w
      autoResizeInput()
    })
    ro.observe(composerBox)
    window.addCleanup(() => ro.disconnect())
  }

  on(keyVisBtn, "click", () => {
    const isNowMasked = apiKeyInput.classList.toggle("ai-key-masked")
    if (keyVisBtn) {
      keyVisBtn.textContent = isNowMasked ? "Mostrar" : "Ocultar"
      keyVisBtn.setAttribute("aria-pressed", String(!isNowMasked))
    }
  })

  on(forgetBtn, "click", () => {
    // Só a chave do provedor selecionado; as dos outros provedores ficam intactas
    const provider = providerSel.value
    forgetApiKey(provider)
    clearCachedModels(provider)
    clearFeedbackLog()
    apiKeyInput.value = ""
    if (rememberChk) rememberChk.checked = false
    renderProviderOptions(provider, true)
    if (testResult) {
      testResult.hidden = false
      testResult.className = "ai-test-result ok"
      testResult.textContent = `Chave do ${PROVIDER_SHORT_NAMES[provider] ?? provider} removida deste navegador. As chaves dos outros provedores continuam salvas.`
    }
    updateStatusBadge()
  })

  on(testBtn, "click", async () => {
    const provider = providerSel.value
    const apiKey = apiKeyInput.value.trim()
    const baseUrl = baseUrlInput?.value.trim() || ""

    if (!apiKey && provider !== "custom") {
      if (testResult) {
        testResult.hidden = false
        testResult.className = "ai-test-result err"
        testResult.textContent = "Cole sua chave de API antes de testar."
      }
      return
    }

    if (testBtn) testBtn.disabled = true
    if (testResult) {
      testResult.hidden = false
      testResult.className = "ai-test-result"
      testResult.textContent = "Sincronizando modelos da chave e testando conexão..."
    }

    try {
      // Sincroniza modelos automaticamente se ainda não foram carregados da conta
      if (!loadCachedModels(provider)) {
        await syncModelsForCurrentProvider(true)
      }

      const model = getActiveModel()
      if (!model) {
        throw new Error("Selecione ou digite um modelo válido antes de testar.")
      }

      // 256 (não 16): modelos de raciocínio gastam tokens "pensando" antes de escrever o "OK".
      // No Groq, callLlmApi ainda reduz o raciocínio (reasoning_effort) com esse teto baixo.
      const reply = await callLlmApi({
        provider,
        apiKey,
        model,
        baseUrl,
        systemPrompt: "Responda apenas: OK",
        messages: [{ role: "user", content: "Teste de conexão." }],
        maxTokens: 256,
        acceptEmptyAnswer: true,
      })

      if (testResult) {
        testResult.className = "ai-test-result ok"
        const label = `${PROVIDERS[provider]?.label ?? provider} · ${model}`
        testResult.textContent = reply
          ? `Conexão validada com sucesso (${label})!`
          : `Conexão OK (modelo de raciocínio): a chave e o modelo responderam (${label}). O teste curto não chegou a escrever o texto, o que é normal nesses modelos.`
      }
      saveApiKey(provider, apiKey, Boolean(rememberChk?.checked))
      updateStatusBadge()
    } catch (err: any) {
      if (testResult) {
        testResult.className = "ai-test-result err"
        testResult.textContent = err?.message || "Falha de conexão ou bloqueio de CORS."
      }
    } finally {
      if (testBtn) testBtn.disabled = false
    }
  })

  on(input, "keydown", (e: Event) => {
    const ke = e as KeyboardEvent
    if (ke.key === "Enter" && !ke.shiftKey && !ke.isComposing) {
      ke.preventDefault()
      if (currentAbort) return // já há uma resposta em andamento
      form.requestSubmit()
    }
  })

  /** Confere chave e modelo; se faltar algo, abre a modal de Configurações com o aviso. */
  function ensureConfigured(trigger: HTMLElement | null): boolean {
    const provider = providerSel!.value
    const apiKey = apiKeyInput!.value.trim()
    if ((!apiKey && provider !== "custom") || !getActiveModel()) {
      if (testResult) {
        testResult.hidden = false
        testResult.className = "ai-test-result err"
        testResult.textContent = "Configure sua chave de API e modelo antes de perguntar."
      }
      openSettings(trigger)
      return false
    }
    return true
  }

  function cleanTurnsForContext(msgs: ChatMessage[]): { role: "user" | "assistant"; content: string }[] {
    // Histórico anterior ao turno atual (sem a pergunta atual e sem o "carregando"), só pares concluídos
    const prior = msgs.slice(0, -2)
    const pairs: { role: "user" | "assistant"; content: string }[] = []
    for (let i = 0; i < prior.length - 1; i++) {
      const u = prior[i]
      const a = prior[i + 1]
      if (u.role === "user" && a.role === "assistant" && !a.loading && (a.status ?? "done") === "done") {
        // Pergunta anterior feita sobre um trecho citado: o trecho segue junto, para a conversa continuar nele
        const asked = u.quote
          ? `${u.content}\n\nTrecho citado pelo usuário (${quoteReference(u.quote)}):\n“${u.quote.text.slice(0, 1500)}”`
          : u.content
        pairs.push({ role: "user", content: asked }, { role: "assistant", content: a.content })
        i++
      }
    }
    return pairs.slice(-4)
  }

  /**
   * Executa um turno completo para a última pergunta do histórico (que deve ser do usuário).
   * Usado pelo envio normal, por "Tentar de novo" e por "Salvar e reenviar".
   */
  async function runTurn() {
    // A resposta fica presa à conversa de origem: trocar de conversa no meio não mistura nada
    const chat = activeChat()
    const msgs = chat.messages
    const last = msgs[msgs.length - 1]
    if (!last || last.role !== "user" || currentAbort) return
    const question = last.content

    const provider = providerSel!.value
    const apiKey = apiKeyInput!.value.trim()
    const model = getActiveModel()
    const baseUrl = baseUrlInput?.value.trim() || ""
    const strictMode = getEffectiveStrictMode(
      provider,
      Boolean(browserUserDataStore().get().preferences.aiStrictMode),
    ).strict
    // Teto de saída (automático ou o da aba API) e perfil de contexto: enxuto no Groq gratuito
    const limits = resolveTokenLimits(provider, model, readCustomMaxTokens(provider))
    const baseBudget = contextBudgetFor(limits.contextProfile)

    // Caminhos absolutos e estado da página capturados agora: a navegação SPA no meio do turno muda a pasta
    const turnBase = new URL(`${baseDir.replace(/\/+$/, "") || "."}/`, window.location.href).href.replace(/\/+$/, "")
    let includeRevoked = Boolean(includeRevokedChk?.checked)
    let useCurrentPage = onNormativePage && Boolean(useCurrentPageChk?.checked)
    // FEAT-021: trecho citado pelo usuário; a norma de origem entra no contexto por escolha expressa dele
    const quoted = last.quote ?? null
    const quoteSlug = quoted ? normalizeSlug(quoted.slug) : ""
    const quoteIsThisPage = Boolean(quoted) && quoteSlug === normalizeSlug(currentSlug)
    const pageTextAtStart =
      useCurrentPage || quoteIsThisPage ? extractCurrentPageArticleText(baseBudget.currentPage) : ""

    const abort = new AbortController()
    const signal = abort.signal
    currentAbort = abort
    busyChatId = chat.id
    activeTurn.chatId = chat.id
    activeTurn.partialText = ""
    writePendingFab(null)
    syncFabStatus()
    resetTransientUi()
    persist(chat, true) // guarda a pergunta já (se navegar no meio, ela volta como "interrompida")
    const loadingMsg: ChatMessage = { role: "assistant", content: "", loading: true }
    msgs.push(loadingMsg)
    renderAll()
    // Resposta final do turno; é entregue (no finally) à interface montada na página atual
    let finalMsg: ChatMessage | null = null
    /** Normas consultadas e termos expandidos (prontos antes da resposta; valem também para o parcial). */
    let turnExtras: Pick<ChatMessage, "sources" | "expansions"> = {}
    const finish = (msg: ChatMessage) => {
      finalMsg = { ...msg, messageId: newMessageId() }
    }

    const meta: TurnMeta = {
      question,
      expansions: [],
      retrievedSlugs: { primary: [], related: [] },
      provider,
      model,
      pageSlug: currentSlug,
    }

    try {
      const idx = await loadAiIndex(turnBase, indexStatusEl)
      if (signal.aborted) throw makeAbortError()

      // FEAT-014: recorte do Filtro Global do Acervo, capturado uma vez para o turno inteiro
      const acervoFilter = getAcervoFilter()
      if (acervoFilter.isActive() && restrictToFilter()) {
        try {
          await acervoFilter.ready()
        } catch {
          // índice do filtro indisponível: o turno segue sem recorte
        }
      }
      if (signal.aborted) throw makeAbortError()
      const allowedSlugs = restrictToFilter() ? acervoFilter.getMatchingSlugs() : null
      const inScope = (slug: string) => !allowedSlugs || allowedSlugs.has(normalizeSlug(slug))
      const scopeText = allowedSlugs ? acervoFilter.chipsText() : ""
      if (allowedSlugs && acervoFilter.hasStatusFilter()) includeRevoked = true
      if (allowedSlugs && useCurrentPage && acervoFilter.matchesSlug(currentSlug) === false) useCurrentPage = false
      const referencias = (idx.referencias ?? []).filter((r) => inScope(r.slug))

      const byId = new Map<string, AiIndexItem>()
      const gpgjByNum = new Map<string, AiIndexItem>()
      const bySlug = new Map<string, AiIndexItem>()
      for (const it of idx.items) {
        bySlug.set(it.slug, it)
        const stem = it.id || it.slug.split("/").pop() || it.slug
        byId.set(stem, it)
        if (it.colecao === "gpgj" && it.numero && !gpgjByNum.has(it.numero)) gpgjByNum.set(it.numero, it)
      }

      // Norma de origem do trecho citado: resolução (idx.items) ou diploma da Legislação Estruturante
      // (idx.referencias, lista inteira: vale mesmo se o filtro do acervo excluir a Referência Base).
      const quotedItem = quoted ? bySlug.get(quoted.slug) || bySlug.get(quoteSlug) || null : null
      const quotedRef =
        quoted && !quotedItem ? (idx.referencias ?? []).find((r) => normalizeSlug(r.slug) === quoteSlug) || null : null
      const quotedOutOfFilter = Boolean(allowedSlugs) && Boolean(quotedItem || quotedRef) && !inScope(quoteSlug)
      if (quoted) {
        if (quotedOutOfFilter) quoted.outOfFilter = true
        else delete quoted.outOfFilter
      }
      let quotedText = ""
      if (quotedItem) {
        quotedText = quoteIsThisPage
          ? pageTextAtStart
          : (await fetchFullArticleText(turnBase, quotedItem.slug, baseBudget.currentPage, signal)).text
        if (signal.aborted) throw makeAbortError()
      }

      const currentItem = quotedItem ?? (useCurrentPage ? bySlug.get(currentSlug) || null : null)
      // Diploma da referencia-base/ citado (CF, LC 106/2003…): os números de artigo/lei não buscam resoluções
      const refRequests = detectReferenceDiplomas(question, referencias)
      // Trecho citado de uma lei: o diploma entra recortado pelo artigo (nunca a lei inteira)
      if (quotedRef && quoted?.articleId) {
        const already = refRequests.find((r) => r.ref.id === quotedRef.id)
        if (already) {
          if (!already.articles.includes(quoted.articleId)) already.articles.unshift(quoted.articleId)
        } else {
          refRequests.unshift({ ref: quotedRef, articles: [quoted.articleId], heading: null })
        }
      }
      const hasExplicitRefs = refRequests.length > 0
      const baseQuery = hasExplicitRefs ? stripReferenceNumbers(question) || question : question
      // Com trecho citado, a busca usa as palavras do trecho ("normas relacionadas" = só o trecho)
      const searchQuery = !quoted
        ? baseQuery
        : quoted.kind === "related"
          ? quoted.text.slice(0, 600)
          : `${baseQuery} ${quoted.text.slice(0, 300)}`
      // "resuma esta norma" com a norma em tela não vira lista cronológica; "normas deste filtro" sim
      const qNormTurn = normalizeTurnText(question)
      const refersToPage = Boolean(currentItem) && /\b(esta|este|desta|deste|nesta|neste|essa|esse|dessa|desse)\b/.test(qNormTurn) && !/\b(filtro|recorte)\b/.test(qNormTurn)
      const search = searchIndex(
        idx,
        searchQuery,
        includeRevoked,
        useCurrentPage || quotedItem ? 5 : 8,
        allowedSlugs,
        { allowChrono: !hasExplicitRefs && !refersToPage, allowScopeFallback: !hasExplicitRefs },
      )
      const { primary, related, expansions } = search
      if (expansions.length > 0) {
        console.debug("[AI Search] Termos expandidos:", expansions)
      }

      // Remove duplicata se a norma em tela já apareceu na busca
      const filteredPrimary = currentItem ? primary.filter((it) => it.slug !== currentItem.slug) : primary

      // Inclui modificadoras/revogadoras da norma aberta em tela também (sem misturar coleções!)
      const extraRelated: AiIndexItem[] = []
      const seenRel = new Set<string>([
        ...(currentItem ? [currentItem.slug] : []),
        ...filteredPrimary.map((i) => i.slug),
        ...related.map((i) => i.slug),
      ])
      if (currentItem) {
        for (const relRef of [...(currentItem.alterada_por || []), ...(currentItem.revogada_por || [])]) {
          const rIt = resolveRelatedItem(relRef, currentItem.colecao, byId, gpgjByNum)
          if (rIt && inScope(rIt.slug) && !seenRel.has(rIt.slug)) {
            seenRel.add(rIt.slug)
            extraRelated.push(rIt)
          }
        }
      }
      const allRelated = [...extraRelated, ...related].slice(0, 6)

      // Legislação Estruturante citada na pergunta (CF, LC 106/2003, LGPD…): entra com prioridade no contexto
      const refById = new Map(referencias.map((r) => [r.id, r] as const))
      if (quotedRef) refById.set(quotedRef.id, quotedRef) // pode estar fora do filtro: entra mesmo assim

      // Busca temática por artigo na referencia-base/ (índice baixado só na 1ª pergunta que precisa dele)
      const prepared = getPreparedIndex(idx)
      let refTopicRole: RefRole = "none"
      let refTopicHits: RefHit[] = []
      if (referencias.length > 0 && !hasExplicitRefs && !quoted && !refersToPage && search.mode === "lexical") {
        try {
          const refIndex = await loadRefIndex(resolveSiteUrl(turnBase, "static/ai-ref-index.json"))
          if (signal.aborted) throw makeAbortError()
          const terms = buildRefTerms(question, { prepared })
          const hits = searchRefArticles(refIndex, terms, {
            allowedIds: new Set(referencias.map((r) => r.id)),
            ...REF_ROLE_LIMITS.lead,
          })
          const picked = selectRefHits(hits, {
            lawQuestion: asksForLaw(question),
            literalCount: terms.filter((t) => t.literal).length,
            resolutionCount: filteredPrimary.length,
            resolutionTopScore: search.topScore,
          })
          refTopicRole = picked.role
          refTopicHits = picked.hits.filter((h) => refById.has(h.id))
        } catch (err) {
          if (signal.aborted) throw makeAbortError()
          console.debug("[Assistente IA] Índice de artigos da referência indisponível:", err)
        }
      }

      meta.expansions = expansions.map((ex) => ({ trigger: ex.trigger, targets: [...ex.targets] }))
      meta.retrievedSlugs = {
        primary: [
          ...(currentItem ? [currentItem.slug] : []),
          ...refRequests.map((r) => r.ref.slug),
          ...refTopicHits.map((h) => `${refById.get(h.id)!.slug}#${h.anchor}`),
          ...filteredPrimary.map((it) => it.slug),
        ],
        related: allRelated.map((it) => it.slug),
      }

      // Nada recuperado: o modo estrito para aqui; a Consultora segue para a IA, avisando no contexto
      const nothingFound =
        !currentItem && filteredPrimary.length === 0 && !hasExplicitRefs && !quoted && refTopicHits.length === 0
      if (nothingFound && strictMode) {
        finish({
          role: "assistant",
          content: allowedSlugs
            ? `Não encontrei normas correspondentes a esses termos **dentro do filtro do acervo ativo** (${scopeText}). Tente reformular a busca, ajustar o filtro do acervo ou desmarcar **Restringir IA ao filtro do acervo**.`
            : "Não encontrei normas diretamente correspondentes a esses termos no índice atual. Tente reformular a busca ou marcar **Incluir revogadas/exauridas**.",
          status: "done",
          meta,
        })
        return
      }

      // Orçamentos em ai-chat-limits.ts: amplo (14.000 nas top 2 + 4.500 nas demais, teto 54.000)
      // ou enxuto no Groq gratuito (~11.500 no total)
      // Com diploma citado na pergunta, as resoluções viram complemento (texto mais curto)
      const TOP_PRIMARY_FULL_COUNT = hasExplicitRefs || refTopicRole === "lead" ? 0 : 2
      const MID_PRIMARY_FULL_COUNT = 5

      const topFullTargets = filteredPrimary.slice(0, MID_PRIMARY_FULL_COUNT)
      const fullTexts = await Promise.all(
        topFullTargets.map((item, idxTarget) =>
          fetchFullArticleText(
            turnBase,
            item.slug,
            idxTarget < TOP_PRIMARY_FULL_COUNT ? baseBudget.topPrimary : baseBudget.midPrimary,
            signal,
          ),
        ),
      )
      if (signal.aborted) throw makeAbortError()

      // Trechos da referencia-base/: artigo pedido, Título/Capítulo casado ou, na falta, sumário + início
      const REF_FIRST_MAX_CHARS = baseBudget.refFirst
      const REF_OTHER_MAX_CHARS = baseBudget.refOther
      const refBlockFor = async (ref: AiRefDiploma, articles: string[], heading: typeof refRequests[number]["heading"], maxChars: number) => {
        const url = resolveSiteUrl(turnBase, `${ref.slug}.html`)
        const name = refDisplayName(ref)
        const lines = [
          `### [${name}](${ref.slug}.html)`,
          `- Origem: Legislação Estruturante (referencia-base/) · ${ref.tipo_ato}${ref.esfera ? ` · esfera ${ref.esfera}` : ""} · texto compilado oficial`,
        ]
        if (ref.ementa) lines.push(`- Ementa: ${ref.ementa}`)
        let blocks: Awaited<ReturnType<typeof fetchRefBlocks>> = []
        try {
          blocks = await fetchRefBlocks(url, signal)
        } catch (err) {
          if (signal.aborted) throw makeAbortError()
        }
        if (articles.length > 0) {
          const per = Math.max(1500, Math.floor(maxChars / articles.length))
          for (const anchor of articles) {
            const txt = blocks.length ? extractArticle(blocks, anchor, per) : ""
            const label = articleLabel(anchor)
            lines.push(
              txt
                ? `- Texto do ${label} (link: [${label}](${ref.slug}.html#${anchor})): ${txt}`
                : `- ${label}: dispositivo não localizado no texto disponível deste diploma.`,
            )
          }
        } else {
          // Sem artigo pedido: os artigos que casam com a pergunta (não mais o texto a partir do Art. 1º)
          const terms = buildRefTerms(question, { prepared, exclude: refNameTokens(ref) })
          const ranked = blocks.length ? rankArticles(blocks, terms, heading) : []
          if (ranked.length > 0) {
            const outline = formatOutline(ref, 1200)
            if (outline) lines.push(`- Sumário estrutural (para orientar a resposta):\n${outline}`)
            const used = lines.join("\n").length
            const room = Math.max(1500, maxChars - used)
            const chosen = pickRankedArticles(ranked, room, { maxArticles: 8, terms })
            lines.push(
              "- Artigos deste diploma mais pertinentes à pergunta (escolhidos pelo assunto; o texto completo está no link do diploma):",
            )
            for (const art of chosen) {
              const label = articleLabel(art.anchor)
              lines.push(`  - [${label}](${ref.slug}.html#${art.anchor})${art.sec ? ` — ${art.sec}` : ""}:\n${art.text}`)
            }
          } else {
            const outline = formatOutline(ref, heading ? 1500 : 3000)
            if (outline) lines.push(`- Sumário estrutural (para orientar a resposta):
${outline}`)
            const used = lines.join("\n").length
            const room = Math.max(1500, maxChars - used)
            const txt = blocks.length ? extractFrom(blocks, heading ? heading[2] : null, room) : ""
            if (txt) {
              const from = heading ? `a partir de ${describeHeading(heading)}` : "do início do texto"
              const anchor = heading ? heading[2] : ""
              const link = anchor ? ` (link: [${articleLabel(anchor)}](${ref.slug}.html#${anchor}))` : ""
              lines.push(`- Trecho ${from}${link}:\n${txt}`)
            }
          }
        }
        return lines.join("\n")
      }
      const explicitRefTexts = await Promise.all(
        refRequests.map((r, i) => refBlockFor(r.ref, r.articles, r.heading, i === 0 ? REF_FIRST_MAX_CHARS : REF_OTHER_MAX_CHARS)),
      )
      if (signal.aborted) throw makeAbortError()

      // Apoio normativo sob demanda: sem diploma na pergunta, busca só os #art-X citados pelas resoluções do Top 5
      const SUPPORT_ARTICLE_MAX_CHARS = baseBudget.supportArticle
      const supportCitations = hasExplicitRefs
        ? []
        : rankCitations(fullTexts.map((f) => f.citations), 3).filter((c) => refById.has(c.id))
      const supportTexts = await Promise.all(
        supportCitations.map(async (c) => {
          const ref = refById.get(c.id)!
          try {
            const blocks = await fetchRefBlocks(resolveSiteUrl(turnBase, `${ref.slug}.html`), signal)
            const txt = extractArticle(blocks, c.anchor, SUPPORT_ARTICLE_MAX_CHARS)
            if (!txt) return ""
            const label = `${articleLabel(c.anchor)} — ${refDisplayName(ref)}`
            return `- [${label}](${ref.slug}.html#${c.anchor}): ${txt}`
          } catch {
            if (signal.aborted) throw makeAbortError()
            return ""
          }
        }),
      )
      if (signal.aborted) throw makeAbortError()
      const supportLines = supportTexts.filter(Boolean)

      // Artigos achados pelo assunto (busca temática): texto vigente, focado nos incisos que casam
      const REF_TOPIC_ARTICLE_MAX = refTopicRole === "lead" ? baseBudget.refTopicLead : baseBudget.refTopicSupport
      const topicTerms = refTopicHits.length > 0 ? buildRefTerms(question, { prepared }) : []
      const refTopicTexts = await Promise.all(
        refTopicHits.map(async (h) => {
          const ref = refById.get(h.id)!
          try {
            const blocks = await fetchRefBlocks(resolveSiteUrl(turnBase, `${ref.slug}.html`), signal)
            const full = extractArticle(blocks, h.anchor, Number.MAX_SAFE_INTEGER, { vigenteOnly: true })
            const txt = full ? focusText(full, topicTerms, REF_TOPIC_ARTICLE_MAX) : ""
            if (!txt) return ""
            const label = `${articleLabel(h.anchor)} — ${refDisplayName(ref)}`
            return `- [${label}](${ref.slug}.html#${h.anchor})${h.sec ? ` (${h.sec})` : ""}:\n${txt}`
          } catch {
            if (signal.aborted) throw makeAbortError()
            return ""
          }
        }),
      )
      if (signal.aborted) throw makeAbortError()
      const refTopicLines = refTopicTexts.filter(Boolean)
      if (refTopicLines.length === 0) refTopicRole = "none"

      /** Monta o bloco de normas no orçamento `b`; `shrunk` = nova tentativa do Groq com contexto reduzido. */
      const assembleContext = (b: ContextBudget, shrunk: boolean): string[] => {
        const contextBlocks: string[] = []
        let totalContextChars = 0
        const CURRENT_PAGE_MAX_CHARS = b.currentPage
        const RELATED_EXCERTO_MAX_CHARS = b.relatedExcerpt
        const MAX_TOTAL_CONTEXT_CHARS = b.total
        // Encolhido: os blocos da Legislação Estruturante (buscados no orçamento inicial) são recortados também
        const fit = (text: string, max: number) =>
          shrunk && text.length > max ? text.slice(0, max).trimEnd() + "… [texto truncado pelo limite de contexto]" : text
        const explicitRefBlocks = explicitRefTexts.map((t, i) => fit(t, i === 0 ? b.refFirst : b.refOther))
        const refTopicBlocks = refTopicLines.map((t) => fit(t, refTopicRole === "lead" ? b.refTopicLead : b.refTopicSupport))
        const pushContextBlock = (block: string) => {
          contextBlocks.push(block)
          totalContextChars += block.length + 2
        }

        // 0. Recorte e critério da pesquisa: totais exatos e ordenação, para "qual a última" e "quantas existem"
        const scopeLines: string[] = []
        if (allowedSlugs) {
          const normsInCut = idx.items.filter((it) => allowedSlugs.has(normalizeSlug(it.slug))).length
          const refsInCut = referencias.length
          scopeLines.push(`- Filtro do acervo ativo: ${scopeText}`)
          scopeLines.push(
            `- Total exato no recorte: ${normsInCut} ${normsInCut === 1 ? "norma" : "normas"}` +
              (refsInCut ? ` + ${refsInCut} ${refsInCut === 1 ? "diploma" : "diplomas"} da Legislação Estruturante` : ""),
          )
        }
        for (const c of search.criteria) scopeLines.push(`- Critério lido da pergunta: ${c}`)
        if (search.mode === "chrono") {
          const sentido = search.order === "desc" ? "da mais recente para a mais antiga" : "da mais antiga para a mais recente"
          scopeLines.push(
            `- Pergunta cronológica/panorâmica: ${search.eligibleTotal} ${search.eligibleTotal === 1 ? "norma atende" : "normas atendem"} aos critérios; ` +
              `abaixo vão as ${filteredPrimary.length} primeiras, ordenadas por data de publicação (depois ano e número), ${sentido}.`,
          )
        } else if (search.mode === "scope") {
          scopeLines.push(
            `- A busca por palavras não achou o termo nas ementas/excertos; por isso seguem TODAS as ${search.eligibleTotal} normas elegíveis do recorte ` +
              "(mais recentes primeiro): leia o texto de cada uma para dizer se alguma trata do assunto.",
          )
        }
        if (quoted && quotedOutOfFilter) {
          scopeLines.push(
            `- Exceção ao filtro: a norma de origem do trecho citado (${quoted.normTitle}) está FORA do recorte e entrou no contexto por escolha expressa do usuário; as demais normas respeitam o filtro.`,
          )
        }
        if (scopeLines.length > 0) pushContextBlock(`## RECORTE E CRITÉRIO DA PESQUISA\n${scopeLines.join("\n")}`)

        // 0b. Trecho citado pelo usuário (barra de leitura): é o foco da pergunta
        if (quoted) {
          const originLink = quoted.articleId ? `${quoteSlug}.html#${quoted.articleId}` : `${quoteSlug}.html`
          pushContextBlock(
            `## TRECHO CITADO PELO USUÁRIO (FOCO DA PERGUNTA)\n` +
              `- Norma de origem: [${quoteReference(quoted)}](${originLink})\n` +
              `- Trecho selecionado pelo usuário: “${quoted.text}”`,
          )
        }

        // 1. Injeta a norma aberta na tela com prioridade máxima (lida direto do DOM atual)
        if (quotedItem) {
          pushContextBlock(
            `## NORMA DE ORIGEM DO TRECHO CITADO (PRIORIDADE MÁXIMA)\n` +
              `${buildNormMetadataLines(quotedItem)}\n` +
              `- Texto integral da norma: ${quotedText.slice(0, CURRENT_PAGE_MAX_CHARS + 40) || quotedItem.excerto}`,
          )
        } else if (useCurrentPage) {
          const liveText = pageTextAtStart.slice(0, CURRENT_PAGE_MAX_CHARS + 40)
          if (currentItem) {
            pushContextBlock(
              `## NORMA ATUALMENTE ABERTA NA TELA PELO USUÁRIO (PRIORIDADE MÁXIMA)\n` +
                `${buildNormMetadataLines(currentItem)}\n` +
                `- Texto integral da página aberta: ${liveText || currentItem.excerto}`,
            )
          } else if (liveText) {
            pushContextBlock(
              `## PÁGINA ATUALMENTE ABERTA NA TELA PELO USUÁRIO\n` +
                `### ${currentTitle || currentSlug}\n` +
                `- Link interno: [${currentTitle || currentSlug}](${currentSlug}.html)\n` +
                `- Texto: ${liveText}`,
            )
          }
        }

        // 1b. Legislação de referência citada na pergunta (prioridade sobre as resoluções)
        if (explicitRefBlocks.length > 0) {
          pushContextBlock(
            "## LEGISLAÇÃO DE REFERÊNCIA CITADA NA PERGUNTA (texto oficial da referencia-base/ — use como base principal da resposta)\n\n" +
              explicitRefBlocks.join("\n\n"),
          )
          if (filteredPrimary.length > 0) {
            pushContextBlock("## RESOLUÇÕES DO MPRJ/CNMP RECUPERADAS (complemento: use apenas se pertinentes à pergunta)")
          }
        } else if (refTopicRole === "lead") {
          pushContextBlock(
            `## ${SECTION_REF_TOPIC} (artigos da referencia-base/ achados pelo assunto da pergunta — base principal quando pertinentes)\n\n` +
              refTopicBlocks.join("\n\n"),
          )
          if (filteredPrimary.length > 0) {
            pushContextBlock("## RESOLUÇÕES DO MPRJ/CNMP RECUPERADAS (complemento: use apenas se pertinentes à pergunta)")
          }
        } else if (nothingFound) {
          pushContextBlock(
            `## ${SECTION_NO_NORMS}\n` +
              `- A busca no acervo (resoluções do MPRJ/CNMP e Legislação Estruturante) não encontrou norma específica para esta pergunta` +
              (allowedSlugs ? ` dentro do filtro do acervo ativo (${scopeText}).` : ".") +
              " Responda com o conhecimento jurídico geral, conforme as regras.",
          )
        }

        // 2. Injeta as normas recuperadas pela busca (orçamento escalonado com teto global seguro)
        const topicSupportLines = refTopicRole === "support" ? refTopicBlocks : []
        const supportChars = [...supportLines, ...topicSupportLines].reduce((n, l) => n + l.length + 1, 0)
        const relatedReserve =
          (allRelated.length > 0 ? b.relatedReserve : 0) + (supportChars ? Math.min(supportChars + 120, b.supportReserveCap) : 0)
        for (let i = 0; i < filteredPrimary.length; i++) {
          const item = filteredPrimary[i]
          const metaHeader = buildNormMetadataLines(item)
          const budgetCeiling =
            i < TOP_PRIMARY_FULL_COUNT
              ? MAX_TOTAL_CONTEXT_CHARS - Math.min(2000, Math.floor(MAX_TOTAL_CONTEXT_CHARS * 0.15))
              : MAX_TOTAL_CONTEXT_CHARS - relatedReserve
          let availableForBody = budgetCeiling - totalContextChars - metaHeader.length - 16
          // Orçamento encolhido: a norma nº 1 da busca nunca some (fica ao menos um trecho curto)
          if (shrunk && i === 0) availableForBody = Math.max(availableForBody, 600)

          if (availableForBody <= 0) {
            if (totalContextChars + metaHeader.length < budgetCeiling) {
              pushContextBlock(metaHeader)
            }
            continue
          }

          let bodyTxt = i < fullTexts.length && fullTexts[i].text ? fullTexts[i].text : item.excerto
          if (bodyTxt.length > availableForBody) {
            bodyTxt = bodyTxt.slice(0, availableForBody).trimEnd() + "… [texto truncado pelo limite de contexto]"
          }
          pushContextBlock(`${metaHeader}\n- Texto: ${bodyTxt}`)
        }

        // 2b. Apoio normativo: artigos de leis/CF citados pelas resoluções recuperadas
        if (supportLines.length > 0 && totalContextChars < MAX_TOTAL_CONTEXT_CHARS - 600) {
          pushContextBlock(
            "\n## Dispositivos legais citados pelas resoluções acima (apoio normativo da referencia-base/):",
          )
          for (const line of supportLines) {
            if (totalContextChars + line.length > MAX_TOTAL_CONTEXT_CHARS - 300) break
            pushContextBlock(line)
          }
        }

        // 2c. Apoio normativo pelo assunto (busca temática), quando as resoluções já responderam bem
        if (topicSupportLines.length > 0 && totalContextChars < MAX_TOTAL_CONTEXT_CHARS - 600) {
          pushContextBlock(`\n## ${SECTION_REF_TOPIC} (apoio normativo complementar da referencia-base/):`)
          for (const line of topicSupportLines) {
            if (totalContextChars + line.length > MAX_TOTAL_CONTEXT_CHARS - 300) break
            pushContextBlock(line)
          }
        }

        // 3. Injeta normas relacionadas (metadados completos + ementa + excerto curto quando couber)
        if (allRelated.length > 0 && totalContextChars < MAX_TOTAL_CONTEXT_CHARS - 300) {
          pushContextBlock("\n## Normas relacionadas (modificadoras, revogadoras e normas-mãe alteradas):")
          for (const rel of allRelated) {
            const originLabel = getActOriginLabel(rel)
            const pubDateBr = formatPublicationDateBr(rel.data_publicacao)
            const pubPart = pubDateBr ? ` | Publicação: ${pubDateBr}` : ""
            const relations = formatNormRelations(rel)
            const relPart = relations ? ` | ${relations}` : ""
            const baseLine = `- [${originLabel}] [${rel.titulo}](${rel.slug}.html) — Status: ${rel.status}${pubPart}${relPart} — Ementa: ${rel.ementa}`
            let line = baseLine
            if (
              rel.excerto &&
              totalContextChars + baseLine.length + RELATED_EXCERTO_MAX_CHARS + 20 < MAX_TOTAL_CONTEXT_CHARS
            ) {
              const shortExcerpt =
                rel.excerto.length > RELATED_EXCERTO_MAX_CHARS
                  ? rel.excerto.slice(0, RELATED_EXCERTO_MAX_CHARS).trimEnd() + "…"
                  : rel.excerto
              line = `${baseLine} — Excerto: ${shortExcerpt}`
            }
            if (totalContextChars + line.length > MAX_TOTAL_CONTEXT_CHARS) break
            pushContextBlock(line)
          }
        }
        return contextBlocks
      }

      const systemPrompt = buildSystemPrompt({
        strict: strictMode,
        restricted: Boolean(allowedSlugs),
        scopeText,
        quoted: Boolean(quoted),
        quotedOutOfFilter,
        scopeSection: scopeLinesForPrompt(allowedSlugs, search.mode),
        refTopicRole,
        noNormsFound: nothingFound,
        customInstructions: browserUserDataStore().get().preferences.aiCustomInstructions,
      })

      let priorTurns = cleanTurnsForContext(msgs)
      const questionPart =
        `Pergunta do usuário:\n${question}` +
        (quoted ? `\n\nTrecho citado pelo usuário (${quoteReference(quoted)}):\n“${quoted.text}”` : "") +
        `\n\n---\nNORMAS RECUPERADAS DO ACERVO:\n\n`
      const buildMessages = (contextText: string) => [
        ...priorTurns,
        { role: "user" as const, content: questionPart + contextText },
      ]
      let budget = baseBudget
      let contextText = assembleContext(budget, false).join("\n\n")

      // Fontes calculadas antes da resposta: uma resposta interrompida no meio também as mostra
      const sourcesRaw = [
        ...(currentItem ? [currentItem] : []),
        ...filteredPrimary.slice(0, currentItem ? 3 : 5),
        ...allRelated.slice(0, 3),
      ]
      const refSourceIds = [
        ...(quotedRef ? [quotedRef.id] : []),
        ...refRequests.map((r) => r.ref.id),
        ...refTopicHits.map((h) => h.id),
        ...supportCitations.map((c) => c.id),
      ]
      const refSources = [...new Set(refSourceIds)].map((id) => {
        const ref = refById.get(id)!
        return { titulo: refDisplayName(ref), slug: ref.slug, status: "vigente", tipo_ato: ref.tipo_ato, colecao: "referencia" }
      })
      const sources = [
        ...refSources.slice(0, hasExplicitRefs || quotedRef || refTopicRole === "lead" ? 3 : 2),
        ...sourcesRaw.map((it) => ({
          titulo: it.titulo,
          slug: it.slug,
          status: it.status,
          tipo_ato: getActOriginLabel(it),
          colecao: it.colecao,
        })),
      ]
      turnExtras = { sources, ...(expansions.length > 0 ? { expansions } : {}) }

      // Streaming: cada trecho atualiza o texto do turno (módulo) e a bolha da página montada agora
      let truncated: ChatMessage["truncated"]
      let maxTokens = limits.maxTokens
      let autoAdjusted: AutoAdjustKind | undefined
      let answer = ""
      // Groq: um 429/413 de tamanho (OTPM, ITPM ou TPM) ganha 1 única nova tentativa com teto/contexto reduzido
      for (let attempt = 0; ; attempt++) {
        try {
          answer = await callLlmApi({
            onFinish: (reason) => {
              truncated = reason === "length" || reason === "safety" ? reason : undefined
            },
            provider,
            apiKey,
            model,
            baseUrl,
            systemPrompt,
            messages: buildMessages(contextText),
            maxTokens,
            thinkingBudget: limits.thinkingBudget,
            signal,
            onDelta: (text) => {
              if (activeTurn.chatId !== chat.id || signal.aborted) return
              activeTurn.partialText = text
              mountedUi?.streamUpdate()
            },
          })
          break
        } catch (err) {
          if (signal.aborted || provider !== "groq" || !(err instanceof LlmHttpError) || (err.status !== 429 && err.status !== 413)) throw err
          const info = parseGroqRateLimitError(err.detail)
          if (!info) throw err
          const historyChars = priorTurns.reduce((n, m) => n + m.content.length, 0)
          const fixedChars = systemPrompt.length + questionPart.length + historyChars
          const adj =
            attempt === 0
              ? computeAdjustedGroqParams({ info, maxTokens, contextChars: contextText.length, fixedChars, historyChars })
              : null
          if (!adj) throw new Error(describeGroqRateLimit(info))
          console.debug(`[Assistente IA] Groq ${err.status}: nova tentativa com limites reduzidos`, info, adj)
          maxTokens = adj.maxTokens
          if (adj.contextChars !== null) {
            budget = shrinkContextBudget(budget, adj.contextChars)
            contextText = assembleContext(budget, true).join("\n\n")
          }
          // Normas sozinhas não bastaram: tira pares pergunta/resposta mais antigos da conversa
          let toDrop = adj.historyCharsToDrop
          while (toDrop > 0 && priorTurns.length >= 2) {
            toDrop -= priorTurns[0].content.length + priorTurns[1].content.length
            priorTurns = priorTurns.slice(2)
          }
          autoAdjusted = adj.kind
          activeTurn.partialText = ""
        }
      }

      finish({
        role: "assistant",
        content: fixRefLinksInMarkdown(answer, idx.referencias ?? []),
        ...turnExtras,
        ...(truncated ? { truncated } : {}),
        ...(autoAdjusted ? { autoAdjusted } : {}),
        status: "done",
        meta,
      })
    } catch (err: any) {
      const aborted = signal.aborted || err?.name === "AbortError"
      // Texto já recebido não se perde: Parar guarda o parcial; erro no meio guarda o parcial + o erro
      const partial = activeTurn.chatId === chat.id ? activeTurn.partialText.trim() : ""
      const errorLine = `**Erro ao consultar a API:** ${err?.message || "Erro desconhecido."}`
      finish(aborted
        ? partial
          ? { role: "assistant", content: partial, ...turnExtras, status: "aborted", meta }
          : { role: "assistant", content: ABORTED_TEXT, status: "aborted", meta }
        : {
            role: "assistant",
            content: partial ? `${partial}\n\n${errorLine}` : errorLine,
            ...(partial ? turnExtras : {}),
            status: "error",
            meta,
          },
      )
    } finally {
      if (activeTurn.chatId === chat.id) {
        activeTurn.chatId = null
        activeTurn.partialText = ""
      }
      const result: ChatMessage = finalMsg ?? { role: "assistant", content: ABORTED_TEXT, status: "aborted", messageId: newMessageId() }
      // 1º grava na conversa certa (na página que estiver montada agora, que pode não ser esta)
      const ui = mountedUi
      if (ui) ui.deliverTurn(chat.id, result)
      else deliverTurnWithoutUi(chat.id, result)
      if (currentAbort === abort) currentAbort = null
      if (busyChatId === chat.id) busyChatId = null
      // 2º atualiza a tela montada (Enviar de volta, botão flutuante)
      mountedUi?.afterTurn()
    }
  }

  // Esta página passa a receber as respostas em andamento (inclusive as iniciadas em outra página)
  const ui: MountedChatUi = {
    deliverTurn(chatId, msg) {
      if (otherTabChanged) reloadFromStorage(findChat(store, chatId)) // junta o que a outra aba gravou
      otherTabChanged = false
      const chat = findChat(store, chatId)
      if (chat && placeTurnResult(chat.messages, msg)) {
        if (chat.id === store.activeChatId) history = chat.messages
        persist(chat, true)
      }
      // Painel fechado (ou aberto em outra conversa): avisa no botão flutuante. Parar não gera aviso.
      const notice = msg.status === "done" ? "ready" : msg.status === "error" ? "error" : null
      if (notice && (drawer!.hidden || store.activeChatId !== chatId)) writePendingFab(notice)
    },
    afterTurn() {
      if (disposed) return
      syncFabStatus()
      renderAll()
    },
    streamUpdate() {
      scheduleStreamPaint()
    },
  }
  uiRef = ui
  mountedUi = ui

  on(form, "submit", (e: Event) => {
    e.preventDefault()
    voice?.cancel() // desliga o microfone; o texto já ditado continua na caixa e segue no envio
    if (currentAbort) return
    const question = input.value.trim()
    if (!question) return
    if (!ensureConfigured(sendBtn)) return

    input.value = ""
    setComposerExpanded(false) // volta ao tamanho inicial e esconde o Expandir
    // Trecho citado pela barra de leitura (se houver) segue junto com a pergunta digitada
    const quote = pendingQuote
    pendingQuote = null
    history.push({ role: "user", content: question, ...(quote ? { quote } : {}) })
    void runTurn()
  })

  /**
   * Aplica a nova avaliação. A marca 👍/👎 fica na própria mensagem (persist), não no envio.
   * Envia só quando o estado muda, salvo `force` (formulário do 👎: sempre reenvia; o Code.gs faz
   * upsert pelo mesmo messageId, então não duplica linha).
   */
  function applyFeedback(msg: ChatMessage, next: ChatMessage["feedback"] | null, force = false) {
    const prev = msg.feedback ?? null
    const same =
      (prev?.rating ?? null) === (next?.rating ?? null) &&
      (prev?.reason ?? "") === (next?.reason ?? "") &&
      (prev?.comment ?? "") === (next?.comment ?? "")
    if (next) msg.feedback = next
    else delete msg.feedback
    msg.messageId ??= newMessageId() // respostas antigas (sem id) ganham um na primeira avaliação
    persist()
    renderMessages()
    if (same && !force) return
    submitFeedback(
      buildFeedbackPayload(msg.messageId, msg.meta, next?.rating ?? null, next?.reason, next?.comment),
    )
  }

  // Ações por mensagem (delegação única em #ai-chat-messages: sem listeners duplicados a cada render)
  // Botão Copiar dos blocos cercados (delegação: sobrevive aos redesenhos do streaming e ao SPA)
  on(messagesEl, "click", (e: Event) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(".ai-code-copy")
    if (!btn || !messagesEl!.contains(btn)) return
    const codeEl = btn.closest(".ai-code-block")?.querySelector("code")
    void copyToClipboard(codeEl?.textContent ?? "").then((ok) => flashCodeCopy(btn, ok))
  })

  bindMessageActions(messagesEl, on, {
    onEdit(index) {
      if (currentAbort || history[index]?.role !== "user") return
      editingIndex = index
      feedbackFormIndex = null
      renderMessages()
    },
    onEditCancel() {
      editingIndex = null
      renderMessages()
      input.focus()
    },
    onEditSave(index, text) {
      const question = text.trim()
      if (!question || currentAbort || history[index]?.role !== "user") return
      if (!ensureConfigured(sendBtn)) return
      // Corta a conversa a partir desta pergunta e reenvia com o texto editado
      const quote = history[index].quote // a pergunta editada continua sobre o mesmo trecho citado
      setHistory([...history.slice(0, index), { role: "user", content: question, ...(quote ? { quote } : {}) }])
      editingIndex = null
      void runTurn()
    },
    onRetry(index) {
      if (currentAbort || index < 1 || history[index - 1]?.role !== "user") return
      if (!ensureConfigured(sendBtn)) return
      setHistory(history.slice(0, index)) // mantém a pergunta, descarta a resposta e o que veio depois
      void runTurn()
    },
    async onCopy(index, button) {
      const msg = history[index]
      if (!msg) return
      flashCopyResult(button, await copyToClipboard(msg.content))
    },
    onRate(index, clicked) {
      const msg = history[index]
      if (!msg || msg.role !== "assistant") return
      const current = msg.feedback?.rating ?? null
      editingIndex = null
      if (clicked === "down") {
        if (current === "down") {
          // 👎 já marcado: desmarca
          feedbackFormIndex = null
          applyFeedback(msg, null)
        } else {
          // Sem avaliação ou 👍: abre o formulário de motivo (o 👎 só vale ao enviar; Cancelar mantém o anterior)
          feedbackFormIndex = feedbackFormIndex === index ? null : index
          renderMessages()
        }
        return
      }
      // 👍: fecha o formulário de 👎 (se aberto) e alterna entre marcado e desmarcado
      // (com o formulário aberto o 👍 aparece desmarcado, então o clique marca, nunca desmarca)
      const formWasOpen = feedbackFormIndex === index
      if (formWasOpen) feedbackFormIndex = null
      applyFeedback(msg, current === "up" && !formWasOpen ? null : { rating: "up" })
    },
    onFeedbackSubmit(index, reason, comment) {
      const msg = history[index]
      if (!msg || msg.role !== "assistant") return
      feedbackFormIndex = null
      applyFeedback(msg, { rating: "down", reason, comment: comment.trim().slice(0, 1000) }, true)
    },
    onFeedbackCancel() {
      feedbackFormIndex = null
      renderMessages()
    },
  })
}

document.addEventListener("nav", initAiChat)

function normalizeTurnText(str: string): string {
  return (str || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
}

function scopeLinesForPrompt(allowedSlugs: Set<string> | null, mode: "lexical" | "chrono" | "scope"): boolean {
  return Boolean(allowedSlugs) || mode !== "lexical"
}
