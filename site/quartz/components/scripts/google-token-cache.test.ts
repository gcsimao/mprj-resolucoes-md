import test, { describe } from "node:test"
import assert from "node:assert"
import {
  REFRESH_KEY,
  TOKEN_KEY,
  TOKEN_MARGIN_MS,
  buildCachedToken,
  buildStoredRefresh,
  isTokenUsable,
  parseCachedToken,
  parseStoredRefresh,
} from "./google-token-cache"
import { USER_DATA_KEY, parseUserData, sanitizeUserData, serializeUserData, emptyUserData } from "./user-data-store"

// Dados sintéticos: nenhum token ou e-mail real
const NOW = Date.parse("2026-12-10T12:00:00.000Z")
const EMAIL = "pessoa.teste@example.com"
const FAKE = "ya29.token-sintetico-de-teste"

const raw = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ accessToken: FAKE, expiresAt: NOW + 3600_000, email: EMAIL, ...over })

describe("buildCachedToken", () => {
  test("usa expires_in em segundos", () => {
    assert.deepStrictEqual(buildCachedToken(FAKE, 1800, EMAIL, NOW), {
      accessToken: FAKE,
      expiresAt: NOW + 1800_000,
      email: EMAIL,
    })
  })
  test("aceita texto e cai para 1 h se vier inválido", () => {
    assert.strictEqual(buildCachedToken(FAKE, "3599", EMAIL, NOW).expiresAt, NOW + 3599_000)
    assert.strictEqual(buildCachedToken(FAKE, undefined, EMAIL, NOW).expiresAt, NOW + 3600_000)
    assert.strictEqual(buildCachedToken(FAKE, "abc", EMAIL, NOW).expiresAt, NOW + 3600_000)
    assert.strictEqual(buildCachedToken(FAKE, -5, EMAIL, NOW).expiresAt, NOW + 3600_000)
  })
})

describe("isTokenUsable", () => {
  test("margem de 60 s", () => {
    assert.strictEqual(isTokenUsable({ expiresAt: NOW + TOKEN_MARGIN_MS + 1 }, NOW), true)
    assert.strictEqual(isTokenUsable({ expiresAt: NOW + TOKEN_MARGIN_MS }, NOW), false)
    assert.strictEqual(isTokenUsable({ expiresAt: NOW - 1 }, NOW), false)
  })
})

describe("parseCachedToken", () => {
  test("token válido da mesma conta", () => {
    assert.deepStrictEqual(parseCachedToken(raw(), EMAIL, NOW), {
      accessToken: FAKE,
      expiresAt: NOW + 3600_000,
      email: EMAIL,
    })
  })
  test("e-mail compara sem maiúsculas e espaços", () => {
    assert.ok(parseCachedToken(raw(), " Pessoa.Teste@Example.com ", NOW))
  })
  test("outra conta, sem conta conectada ou sem registro: null", () => {
    assert.strictEqual(parseCachedToken(raw({ email: "outra@example.com" }), EMAIL, NOW), null)
    assert.strictEqual(parseCachedToken(raw(), undefined, NOW), null)
    assert.strictEqual(parseCachedToken(null, EMAIL, NOW), null)
  })
  test("vencido ou dentro da margem: null", () => {
    assert.strictEqual(parseCachedToken(raw({ expiresAt: NOW + 30_000 }), EMAIL, NOW), null)
    assert.strictEqual(parseCachedToken(raw({ expiresAt: NOW - 1000 }), EMAIL, NOW), null)
  })
  test("corrompido: null", () => {
    assert.strictEqual(parseCachedToken("{nao-e-json", EMAIL, NOW), null)
    assert.strictEqual(parseCachedToken("[]", EMAIL, NOW), null)
    assert.strictEqual(parseCachedToken('"texto"', EMAIL, NOW), null)
    assert.strictEqual(parseCachedToken(raw({ accessToken: "" }), EMAIL, NOW), null)
    assert.strictEqual(parseCachedToken(raw({ accessToken: 42 }), EMAIL, NOW), null)
    assert.strictEqual(parseCachedToken(raw({ expiresAt: "amanhã" }), EMAIL, NOW), null)
    assert.strictEqual(parseCachedToken(raw({ email: null }), EMAIL, NOW), null)
  })
})

describe("privacidade", () => {
  test("a chave do token é separada dos dados pessoais", () => {
    assert.notStrictEqual(TOKEN_KEY, USER_DATA_KEY)
  })
  test("token colado nos dados pessoais não sobrevive à leitura nem ao backup", () => {
    const withToken = { ...emptyUserData(), accessToken: FAKE, [TOKEN_KEY]: raw() }
    const parsed = parseUserData(JSON.stringify(withToken))
    assert.ok(parsed)
    const text = serializeUserData(parsed!)
    assert.ok(!text.includes(FAKE))
    assert.ok(!text.includes(TOKEN_KEY))
  })
})

// ---------- Renovação persistente (FEAT-035) ----------

const SEALED = "selado-sintetico-de-teste"
const rawRefresh = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ sealedRefresh: SEALED, email: EMAIL, ...over })

describe("buildStoredRefresh", () => {
  test("monta o registro da conta", () => {
    assert.deepStrictEqual(buildStoredRefresh(SEALED, EMAIL), { sealedRefresh: SEALED, email: EMAIL })
  })
  test("sem texto selado ou sem conta: nada a guardar", () => {
    assert.strictEqual(buildStoredRefresh(null, EMAIL), null)
    assert.strictEqual(buildStoredRefresh(undefined, EMAIL), null)
    assert.strictEqual(buildStoredRefresh("", EMAIL), null)
    assert.strictEqual(buildStoredRefresh("   ", EMAIL), null)
    assert.strictEqual(buildStoredRefresh(42, EMAIL), null)
    assert.strictEqual(buildStoredRefresh(SEALED, undefined), null)
    assert.strictEqual(buildStoredRefresh(SEALED, " "), null)
  })
})

describe("parseStoredRefresh", () => {
  test("registro válido da mesma conta (sem prazo)", () => {
    assert.deepStrictEqual(parseStoredRefresh(rawRefresh(), EMAIL), { sealedRefresh: SEALED, email: EMAIL })
  })
  test("e-mail compara sem maiúsculas e espaços", () => {
    assert.ok(parseStoredRefresh(rawRefresh(), " Pessoa.Teste@Example.com "))
  })
  test("outra conta, sem conta conectada ou sem registro: null (quem chama apaga)", () => {
    assert.strictEqual(parseStoredRefresh(rawRefresh({ email: "outra@example.com" }), EMAIL), null)
    assert.strictEqual(parseStoredRefresh(rawRefresh(), undefined), null)
    assert.strictEqual(parseStoredRefresh(null, EMAIL), null)
    assert.strictEqual(parseStoredRefresh("", EMAIL), null)
  })
  test("corrompido ou vazio: null", () => {
    assert.strictEqual(parseStoredRefresh("{nao-e-json", EMAIL), null)
    assert.strictEqual(parseStoredRefresh("[]", EMAIL), null)
    assert.strictEqual(parseStoredRefresh('"texto"', EMAIL), null)
    assert.strictEqual(parseStoredRefresh(rawRefresh({ sealedRefresh: "" }), EMAIL), null)
    assert.strictEqual(parseStoredRefresh(rawRefresh({ sealedRefresh: "  " }), EMAIL), null)
    assert.strictEqual(parseStoredRefresh(rawRefresh({ sealedRefresh: 42 }), EMAIL), null)
    assert.strictEqual(parseStoredRefresh(rawRefresh({ email: null }), EMAIL), null)
  })
})

describe("privacidade do sealedRefresh", () => {
  test("chave separada dos dados pessoais e do token", () => {
    assert.notStrictEqual(REFRESH_KEY, USER_DATA_KEY)
    assert.notStrictEqual(REFRESH_KEY, TOKEN_KEY)
  })
  test("sealedRefresh e accessToken colados nos dados não sobrevivem à leitura, ao backup nem ao envio", () => {
    const item = {
      id: "item-sintetico",
      slug: "resolucoes/2024/res-gpgj-0001-2024",
      updatedAt: "2026-12-10T12:00:00.000Z",
      sealedRefresh: SEALED,
      refresh: SEALED,
      refresh_token: SEALED,
      accessToken: FAKE,
    }
    const dirty = {
      ...emptyUserData(),
      updatedAt: "2026-12-10T12:00:00.000Z",
      sealedRefresh: SEALED,
      accessToken: FAKE,
      [REFRESH_KEY]: rawRefresh(),
      [TOKEN_KEY]: raw(),
      preferences: { sealedRefresh: SEALED, accessToken: FAKE, [REFRESH_KEY]: rawRefresh() },
      bookmarks: [item],
      highlights: [{ ...item, quote: "trecho sintético", color: "yellow" }],
      notes: [{ ...item, text: "nota sintética" }],
    }
    const clean = sanitizeUserData(dirty)
    const parsed = parseUserData(JSON.stringify(dirty))
    assert.ok(clean)
    assert.ok(parsed)
    // serializeUserData é o texto do backup exportado e do arquivo enviado ao Drive
    const texts = [
      JSON.stringify(clean),
      JSON.stringify(parsed),
      serializeUserData(dirty as never),
      serializeUserData(parsed!),
    ]
    for (const text of texts) {
      assert.ok(!text.includes(SEALED), "sealedRefresh vazou")
      assert.ok(!text.includes(FAKE), "accessToken vazou")
      assert.ok(!text.includes(REFRESH_KEY), "chave do refresh vazou")
      assert.ok(!text.includes(TOKEN_KEY), "chave do token vazou")
      assert.ok(!/sealed|refresh/i.test(text), "campo com cara de refresh vazou")
    }
  })
})
