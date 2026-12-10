import test, { describe } from "node:test"
import assert from "node:assert"
import { REFRESH_MIN_INTERVAL_MS, decideRefresh, planSync } from "./sync-plan"
import { emptyUserData, type UserData } from "./user-data-store"

const NOW = Date.parse("2026-12-10T12:00:00.000Z")

function doc(over: Partial<UserData>): UserData {
  return { ...emptyUserData(), ...over }
}

const hl = (id: string, updatedAt: string, extra: Record<string, string> = {}) => ({
  id,
  slug: "resolucoes/2026/res-exemplo",
  normTitle: "Norma Exemplo",
  quote: `trecho ${id}`,
  prefix: "",
  suffix: "",
  color: "yellow",
  createdAt: updatedAt,
  updatedAt,
  ...extra,
})

describe("planSync (juntar antes de enviar)", () => {
  test("sem cópia na nuvem: envia o que há aqui, sem mexer no local", () => {
    const local = doc({ updatedAt: "2026-12-10T10:00:00.000Z", highlights: [hl("a", "2026-12-10T10:00:00.000Z")] })
    const plan = planSync(local, null, NOW)
    assert.deepStrictEqual([plan.applyLocal, plan.upload], [false, true])
    assert.strictEqual(plan.merged, local)
  })

  test("lados iguais: não grava em lugar nenhum", () => {
    const data = doc({ updatedAt: "2026-12-10T10:00:00.000Z", highlights: [hl("a", "2026-12-10T10:00:00.000Z")] })
    const plan = planSync(data, JSON.parse(JSON.stringify(data)), NOW)
    assert.deepStrictEqual([plan.applyLocal, plan.upload], [false, false])
  })

  test("nuvem tem grifo de outro aparelho: o envio NÃO o apaga (cenário do envio cego)", () => {
    const local = doc({ updatedAt: "2026-12-10T11:00:00.000Z", preferences: { theme: "dark" } })
    const remote = doc({ updatedAt: "2026-12-10T10:30:00.000Z", highlights: [hl("de-outro", "2026-12-10T10:30:00.000Z")] })
    const plan = planSync(local, remote, NOW)
    assert.deepStrictEqual([plan.applyLocal, plan.upload], [true, true])
    assert.deepStrictEqual(plan.merged.highlights.map((h) => h.id), ["de-outro"])
    assert.strictEqual(plan.merged.preferences.theme, "dark")
  })

  test("só a nuvem tem novidade: grava aqui e não reenvia", () => {
    const base = hl("a", "2026-12-10T09:00:00.000Z")
    const local = doc({ updatedAt: "2026-12-10T09:00:00.000Z", highlights: [base] })
    const remote = doc({
      updatedAt: "2026-12-10T10:00:00.000Z",
      highlights: [base, hl("b", "2026-12-10T10:00:00.000Z")],
    })
    const plan = planSync(local, remote, NOW)
    assert.deepStrictEqual([plan.applyLocal, plan.upload], [true, false])
  })

  test("apagado aqui, ainda vivo na nuvem: a exclusão sobe e o grifo não volta", () => {
    const local = doc({
      updatedAt: "2026-12-10T11:00:00.000Z",
      highlights: [{ id: "a", updatedAt: "2026-12-10T11:00:00.000Z", deletedAt: "2026-12-10T11:00:00.000Z" }],
    })
    const remote = doc({ updatedAt: "2026-12-10T09:00:00.000Z", highlights: [hl("a", "2026-12-10T09:00:00.000Z")] })
    const plan = planSync(local, remote, NOW)
    assert.deepStrictEqual([plan.applyLocal, plan.upload], [false, true])
    assert.strictEqual(plan.merged.highlights[0].deletedAt, "2026-12-10T11:00:00.000Z")
  })
})

describe("decideRefresh (voltar para a aba)", () => {
  const base = {
    signedIn: true,
    visible: true,
    online: true,
    busy: false,
    tokenValid: true,
    lastSyncAt: new Date(NOW - REFRESH_MIN_INTERVAL_MS - 1000).toISOString(),
    now: NOW,
  }

  test("passou do intervalo e o acesso ainda vale: sincroniza", () => {
    assert.strictEqual(decideRefresh(base), "sync")
  })

  test("acesso vencido: só marca pendente (não abre janela do Google sem clique)", () => {
    assert.strictEqual(decideRefresh({ ...base, tokenValid: false }), "pending")
  })

  test("sincronizou há pouco: não faz nada, com ou sem acesso válido", () => {
    const recent = new Date(NOW - 60 * 1000).toISOString()
    assert.strictEqual(decideRefresh({ ...base, lastSyncAt: recent }), "skip")
    assert.strictEqual(decideRefresh({ ...base, lastSyncAt: recent, tokenValid: false }), "skip")
  })

  test("desconectado, aba oculta, offline ou ocupado: não faz nada", () => {
    assert.strictEqual(decideRefresh({ ...base, signedIn: false }), "skip")
    assert.strictEqual(decideRefresh({ ...base, visible: false }), "skip")
    assert.strictEqual(decideRefresh({ ...base, online: false }), "skip")
    assert.strictEqual(decideRefresh({ ...base, busy: true }), "skip")
  })

  test("nunca sincronizou nesta conta: trata como intervalo vencido", () => {
    assert.strictEqual(decideRefresh({ ...base, lastSyncAt: null }), "sync")
  })
})
