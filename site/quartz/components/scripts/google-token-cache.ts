// Cache do access_token do Google por ~1 h, compartilhado entre recargas (F5) e abas.
// Puro (sem window): google-sync.ts lê/grava a chave e usa estas funções para validar.
// PRIVACIDADE: a chave TOKEN_KEY é separada e NUNCA entra em mprj_user_data_v1, no backup .json
// nem no arquivo enviado ao Drive (o user-data-store só lê USER_DATA_KEY e descarta campos extras).

export const TOKEN_KEY = "mprj_google_token_v1"
/** Margem de segurança: o token é dado como vencido 60 s antes do prazo do Google. */
export const TOKEN_MARGIN_MS = 60_000

export interface CachedToken {
  accessToken: string
  /** Prazo real do Google (ms desde 1970), sem a margem. */
  expiresAt: number
  email: string
}

/** Monta o registro a partir da resposta do GIS (expires_in em segundos; padrão 1 h). */
export function buildCachedToken(
  accessToken: string,
  expiresIn: number | string | undefined,
  email: string,
  now: number,
): CachedToken {
  const seconds = Number(expiresIn)
  const valid = Number.isFinite(seconds) && seconds > 0 ? seconds : 3600
  return { accessToken, expiresAt: now + valid * 1000, email }
}

/** O token ainda serve agora (com a margem de 60 s)? */
export function isTokenUsable(t: Pick<CachedToken, "expiresAt">, now: number): boolean {
  return t.expiresAt - TOKEN_MARGIN_MS > now
}

/**
 * Lê o texto guardado e devolve o token só se estiver íntegro, ainda válido e for da conta
 * conectada (comparação de e-mail sem diferenciar maiúsculas). Qualquer outro caso: null
 * (quem chama apaga a chave).
 */
export function parseCachedToken(raw: string | null, email: string | undefined, now: number): CachedToken | null {
  if (!raw || !email) return null
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (!data || typeof data !== "object") return null
  const { accessToken, expiresAt, email: owner } = data as Record<string, unknown>
  if (typeof accessToken !== "string" || !accessToken) return null
  if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return null
  if (typeof owner !== "string" || owner.trim().toLowerCase() !== email.trim().toLowerCase()) return null
  const token: CachedToken = { accessToken, expiresAt, email: owner }
  return isTokenUsable(token, now) ? token : null
}
