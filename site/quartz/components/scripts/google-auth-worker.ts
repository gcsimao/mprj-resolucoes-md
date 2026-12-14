// Cliente do micro-backend de login (Cloudflare Worker, FEAT-035). Puro: recebe o fetch por
// parâmetro, então roda em testes no Node. O Worker guarda o segredo do cliente OAuth e devolve o
// refresh_token do Google cifrado ("sealedRefresh"), que só ele sabe abrir.
// PRIVACIDADE: nada aqui registra em log, telemetria ou dados pessoais o que trafega.

/** Subconjunto do fetch usado aqui (facilita o teste com um fetch falso). */
export interface WorkerResponse {
  ok: boolean
  status: number
  json(): Promise<unknown>
}
export type WorkerFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; keepalive?: boolean },
) => Promise<WorkerResponse>

export interface ExchangeResult {
  accessToken: string
  expiresIn: number
  /** null quando o Google não emitiu refresh_token: vale só o acesso de ~1 h. */
  sealedRefresh: string | null
}

export type RefreshResult =
  | { kind: "ok"; accessToken: string; expiresIn: number; sealedRefresh?: string }
  /** O usuário revogou o acesso na conta Google (ou o texto selado não serve mais). */
  | { kind: "revoked" }
  /** Rede, 5xx ou resposta estranha: o texto selado continua valendo; tentar de novo depois. */
  | { kind: "transient" }

const endpoint = (base: string, path: string) => `${base.trim().replace(/\/+$/, "")}${path}`

function post(fetchFn: WorkerFetch, base: string, path: string, payload: unknown, keepalive = false) {
  return fetchFn(endpoint(base, path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    ...(keepalive ? { keepalive: true } : {}),
  })
}

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.length > 0

function readGrant(body: unknown): { accessToken: string; expiresIn: number; sealedRefresh: string | null } | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null
  const { accessToken, expiresIn, sealedRefresh } = body as Record<string, unknown>
  if (!nonEmpty(accessToken)) return null
  const seconds = Number(expiresIn)
  return {
    accessToken,
    expiresIn: Number.isFinite(seconds) && seconds > 0 ? seconds : 3600,
    sealedRefresh: nonEmpty(sealedRefresh) ? sealedRefresh : null,
  }
}

async function safeJson(res: WorkerResponse): Promise<unknown> {
  try {
    return await res.json()
  } catch {
    return null
  }
}

/**
 * Troca o código do pop-up do Google por tokens. Falha de rede sobe como TypeError (do fetch);
 * resposta ruim vira Error("exchange-<status>").
 */
export async function exchangeCode(fetchFn: WorkerFetch, base: string, code: string): Promise<ExchangeResult> {
  const res = await post(fetchFn, base, "/auth/exchange", { code })
  if (!res.ok) throw new Error(`exchange-${res.status}`)
  const grant = readGrant(await safeJson(res))
  if (!grant) throw new Error("exchange-bad-response")
  return grant
}

/** Renova o acesso sem janela. Nunca lança: o resultado diz o que fazer. */
export async function refreshAccess(fetchFn: WorkerFetch, base: string, sealedRefresh: string): Promise<RefreshResult> {
  let res: WorkerResponse
  try {
    res = await post(fetchFn, base, "/auth/refresh", { sealedRefresh })
  } catch {
    return { kind: "transient" }
  }
  if (res.status === 401) return { kind: "revoked" }
  if (res.status === 400) {
    const body = await safeJson(res)
    const error = body && typeof body === "object" ? (body as Record<string, unknown>).error : undefined
    return error === "invalid_grant" ? { kind: "revoked" } : { kind: "transient" }
  }
  if (!res.ok) return { kind: "transient" }
  const grant = readGrant(await safeJson(res))
  if (!grant) return { kind: "transient" }
  return {
    kind: "ok",
    accessToken: grant.accessToken,
    expiresIn: grant.expiresIn,
    ...(grant.sealedRefresh ? { sealedRefresh: grant.sealedRefresh } : {}),
  }
}

/** Revoga o refresh_token no Google (botão Sair). Melhor esforço: nunca lança nem bloqueia. */
export async function revokeRefresh(fetchFn: WorkerFetch, base: string, sealedRefresh: string): Promise<boolean> {
  try {
    const res = await post(fetchFn, base, "/auth/revoke", { sealedRefresh }, true)
    return res.ok
  } catch {
    return false
  }
}

/**
 * Uma chamada em voo por vez: quem chamar enquanto a anterior não terminou recebe a MESMA
 * Promise (várias sincronizações pedindo acesso ao mesmo tempo = um único pedido ao Worker).
 */
export function createSingleFlight<T>(fn: () => Promise<T>): () => Promise<T> {
  let inFlight: Promise<T> | null = null
  return () => {
    if (inFlight) return inFlight
    const current = fn().finally(() => {
      if (inFlight === current) inFlight = null
    })
    inFlight = current
    return current
  }
}
