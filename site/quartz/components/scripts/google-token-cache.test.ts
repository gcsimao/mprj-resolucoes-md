import test, { describe } from "node:test"
import assert from "node:assert"
import { TOKEN_KEY, TOKEN_MARGIN_MS, buildCachedToken, isTokenUsable, parseCachedToken } from "./google-token-cache"
import { USER_DATA_KEY, parseUserData, serializeUserData, emptyUserData } from "./user-data-store"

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
