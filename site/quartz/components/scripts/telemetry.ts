// Telemetria anônima (FEAT-007): feedback 👍/👎 do Assistente IA e contagem de termos da busca Ctrl+K,
// enviados ao Web App do Google Apps Script que grava na planilha.
// Privacidade/LGPD: nenhum envio leva chave de API, IP, e-mail, login, userAgent ou id de sessão.
// Módulo puro: nada toca no DOM ao ser importado (testável em Node).

export const TELEMETRY_ENDPOINT =
  "https://script.google.com/macros/s/AKfycbxBQR7j7uyq3_K1vDkCLER_19VbHNqwt5Zh5tW9f3-SpXGRK8e0F0FvRD4uArZfaXnl/exec"

export const SEARCH_TELEMETRY_KEY = "mprj_search_telemetry_enabled"

const SEARCH_TERM_MIN = 2
const SEARCH_TERM_MAX = 60
export const REDACTED = "[REMOVIDO]"

interface PiiPattern {
  re: RegExp
  /** O 1º grupo é só a fronteira antes do dado (preservada ao substituir). */
  hasPrefix?: boolean
}

// Ordem importa no redactPII: os mais específicos antes; telefone por último (é o mais guloso).
const PII_PATTERNS: PiiPattern[] = [
  { re: /\b\d{7}-\d{2}\.\d{4}\.\d\.\d{2}\.\d{4}\b/ }, // numeração CNJ
  { re: /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/ }, // CNPJ
  { re: /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/ }, // CPF
  { re: /\b\d{4}\.\d{8}\b/ }, // MPRJ / MGP
  { re: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i }, // e-mail
  { re: /\b(?:AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{20,}|gsk_[0-9A-Za-z_-]{20,})\b/ }, // chaves de API
  // Telefone: a fronteira é um grupo (e não \b nem lookbehind) para que "(" e "+" entrem no trecho
  // removido; lookbehind quebraria o script inteiro em Safari anterior ao 16.4.
  {
    re: /(^|[^\dA-Za-z+(])((?:\+?55\s?)?(?:\(?\d{2}\)?\s?)?9?\d{4}-?\d{4})(?!\d)/,
    hasPrefix: true,
  },
]

/** true se o texto contém algum padrão de dado pessoal ou sensível. */
export function containsPII(text: string): boolean {
  return PII_PATTERNS.some(({ re }) => re.test(text))
}

/** Normaliza o termo da busca; devolve "" (descartar) se curto/longo demais ou com dado pessoal. */
export function sanitizeSearchTerm(raw: string): string {
  const spaced = (raw ?? "").trim().replace(/\s+/g, " ")
  if (spaced.length < SEARCH_TERM_MIN || spaced.length > SEARCH_TERM_MAX) return ""
  // Checa antes das minúsculas: o padrão de chave de API depende da caixa ("AIza…").
  if (containsPII(spaced)) return ""
  return spaced.toLowerCase()
}

/** Troca cada dado pessoal/sensível por [REMOVIDO], preservando o restante do texto. */
export function redactPII(text: string): string {
  let out = text ?? ""
  for (const { re, hasPrefix } of PII_PATTERNS) {
    const global = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g")
    out = hasPrefix
      ? out.replace(global, (_m, prefix: string) => `${prefix}${REDACTED}`)
      : out.replace(global, REDACTED)
  }
  return out
}

// ---------- Preferência (opt-out) ----------

/** Ativo por padrão; "0" = o usuário desligou na aba Conta e Dados. */
export function isSearchTelemetryEnabled(): boolean {
  try {
    if (typeof localStorage === "undefined") return true
    return localStorage.getItem(SEARCH_TELEMETRY_KEY) !== "0"
  } catch {
    return true // storage bloqueado: vale o padrão
  }
}

export function setSearchTelemetryEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage === "undefined") return
    localStorage.setItem(SEARCH_TELEMETRY_KEY, enabled ? "1" : "0")
  } catch {
    // storage bloqueado: a preferência vale só nesta página
  }
}

// ---------- Envio ----------

/** Fire-and-forget: text/plain + no-cors evita o preflight do Apps Script; falhas nunca sobem. */
export function sendTelemetry(payload: Record<string, unknown>): void {
  try {
    if (typeof fetch !== "function") return
    void fetch(TELEMETRY_ENDPOINT, {
      method: "POST",
      mode: "no-cors",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {})
  } catch {
    // sem rede ou fetch indisponível: a busca e o chat seguem normalmente
  }
}

// ---------- Busca Ctrl+K: debounce + envio imediato sem duplicidade ----------

export interface SearchTelemetryDeps {
  send: (payload: Record<string, unknown>) => void
  isEnabled: () => boolean
  setTimer: (fn: () => void, ms: number) => number
  clearTimer: (id: number) => void
  delayMs?: number
}

export interface SearchTelemetry {
  /** Chamado após os resultados serem calculados: agenda o envio (debounce). */
  schedule(rawTerm: string, zeroResults: boolean): void
  /** Envia já o último termo calculado (Enter ou clique num resultado), cancelando o debounce. */
  flush(): void
  /** Abrir/fechar a busca: cancela o timer e esquece o último termo enviado. */
  reset(): void
}

export function createSearchTelemetry(deps: SearchTelemetryDeps): SearchTelemetry {
  const delay = deps.delayMs ?? 1500
  let timer: number | undefined
  let pending: { term: string; zeroResults: boolean } | null = null
  let lastSentTerm = ""

  const cancel = () => {
    if (timer !== undefined) {
      deps.clearTimer(timer)
      timer = undefined
    }
  }

  const flush = () => {
    cancel()
    const item = pending
    pending = null
    if (!item || item.term === lastSentTerm || !deps.isEnabled()) return
    lastSentTerm = item.term
    deps.send({ type: "search", term: item.term, zeroResults: item.zeroResults })
  }

  return {
    schedule(rawTerm, zeroResults) {
      cancel()
      const term = sanitizeSearchTerm(rawTerm)
      pending = term && deps.isEnabled() ? { term, zeroResults } : null
      if (pending) timer = deps.setTimer(flush, delay)
    },
    flush,
    reset() {
      cancel()
      pending = null
      lastSentTerm = ""
    },
  }
}
