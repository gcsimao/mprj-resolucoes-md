// Contrato de window.__mprjAuth, compartilhado entre o cabeçalho (onde o motor roda) e a aba
// "Conta e Dados" das Configurações (outro pacote de script, que só consome o contrato).

export type AuthStatus = "signed-out" | "signed-in"

/**
 * Estado da cópia na nuvem:
 * idle = conectado, nada a enviar agora · syncing = enviando/baixando · synced = em dia ·
 * pending = precisa de um clique do usuário para renovar o acesso · offline = sem internet ·
 * error = falhou (ver lastError).
 */
export type SyncState = "signed-out" | "idle" | "syncing" | "synced" | "pending" | "offline" | "error"

export interface MprjAuthUser {
  name: string
  email?: string
  picture?: string
}

export interface MprjAuth {
  status: AuthStatus
  user: MprjAuthUser | null
  /** false quando não há Client ID configurado (login indisponível). */
  configured: boolean
  syncState: SyncState
  /** ISO-8601 da última sincronização concluída, ou null. */
  lastSyncAt: string | null
  /** Mensagem curta do último erro, para mostrar na interface. */
  lastError: string | null
  /** Carrega o script do Google em segundo plano (chamar quando o usuário demonstra intenção). */
  prepare(): void
  /** Abre o login do Google. Rejeita com "not-configured" se não houver Client ID. */
  signIn(): Promise<void>
  /** Desconecta e revoga o acesso em memória. Não apaga os dados deste navegador. */
  signOut(): Promise<void>
  /** Sincroniza agora (pode abrir a janela do Google: chamar só a partir de um clique). */
  syncNow(): Promise<void>
  /** Apaga o arquivo da pasta privada do Drive. Os dados deste navegador ficam. */
  deleteCloudCopy(): Promise<void>
  /** Avisa mudanças de sessão/sincronização; devolve a função para cancelar. */
  onChange(cb: (auth: MprjAuth) => void): () => void
}

declare global {
  interface Window {
    __mprjAuth?: MprjAuth
  }
}

export const AUTH_EVENT = "mprj:auth-change"

/** Texto curto do estado, usado no cabeçalho, no popover e nas Configurações. */
export function syncStateLabel(state: SyncState): string {
  switch (state) {
    case "syncing":
      return "Sincronizando…"
    case "synced":
      return "Sincronizado"
    case "pending":
      return "Sincronização pendente"
    case "offline":
      return "Sem internet"
    case "error":
      return "Falha na sincronização"
    case "idle":
      return "Conectado"
    default:
      return "Desconectado"
  }
}

/** "09/12/2026 14:35" no horário de Brasília. */
export function formatSyncTime(iso: string | null): string {
  if (!iso) return ""
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ""
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
    .format(new Date(t))
    .replace(",", "")
}

/** Iniciais para o avatar quando a foto falha (ex.: "Maria Souza" → "MS"). */
export function initialsOf(user: MprjAuthUser | null): string {
  const source = (user?.name || user?.email || "").trim()
  if (!source) return "?"
  const parts = source.split(/[\s@._-]+/).filter(Boolean)
  const first = parts[0]?.[0] ?? ""
  const last = parts.length > 1 ? (parts[parts.length - 1][0] ?? "") : ""
  return (first + last).toUpperCase() || "?"
}
