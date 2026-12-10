// Decisões puras da sincronização com a nuvem (sem DOM, sem rede), testadas em sync-plan.test.ts.
// Estratégia (ADR-013): TODO envio baixa a cópia da nuvem e junta antes de gravar. Assim o que
// foi criado ou apagado em outro aparelho nunca é sobrescrito às cegas por este.
import { mergeUserData, sameUserData, type UserData } from "./user-data-store"

export interface SyncPlan {
  /** Resultado da junção: é o que deve ficar nos dois lados. */
  merged: UserData
  /** A junção trouxe novidade da nuvem: gravar neste navegador. */
  applyLocal: boolean
  /** A nuvem não existe ou está diferente da junção: enviar. */
  upload: boolean
}

export function planSync(local: UserData, remote: UserData | null, now: number = Date.now()): SyncPlan {
  if (!remote) return { merged: local, applyLocal: false, upload: true }
  const merged = mergeUserData(local, remote, now)
  return {
    merged,
    applyLocal: !sameUserData(merged, local),
    upload: !sameUserData(merged, remote),
  }
}

/** Intervalo mínimo entre buscas automáticas ao voltar para a aba. */
export const REFRESH_MIN_INTERVAL_MS = 5 * 60 * 1000

export type RefreshDecision = "sync" | "pending" | "skip"

/**
 * Ao voltar para a aba: só busca se já passou o intervalo E o acesso em memória ainda vale.
 * Com o acesso vencido, renovar exigiria a janela do Google sem clique (o navegador barra):
 * apenas sinaliza "pendente" e espera o usuário clicar em Reconectar.
 */
export function decideRefresh(input: {
  signedIn: boolean
  visible: boolean
  online: boolean
  busy: boolean
  tokenValid: boolean
  lastSyncAt: string | null
  now: number
}): RefreshDecision {
  if (!input.signedIn || !input.visible || !input.online || input.busy) return "skip"
  const last = input.lastSyncAt ? Date.parse(input.lastSyncAt) : 0
  if (Number.isFinite(last) && last > 0 && input.now - last < REFRESH_MIN_INTERVAL_MS) return "skip"
  return input.tokenValid ? "sync" : "pending"
}
