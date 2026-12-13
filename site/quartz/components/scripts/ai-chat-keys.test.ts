import test, { describe } from "node:test"
import assert from "node:assert"
import {
  forgetApiKey,
  getSavedApiKey,
  getSavedMaxTokensRaw,
  getSavedModel,
  isApiKeyRemembered,
  migrateLegacyAiStorage,
  saveApiKey,
  saveModel,
} from "./ai-chat-keys"
import { memoryStores } from "./ai-chat-keys.test-helpers"
import { extractReasoning } from "./ai-chat-stream"

// Chaves sintéticas (formato parecido, valores falsos)
const GEMINI_KEY = "AIzaTESTE-chave-falsa-gemini-0000000000"
const GROQ_KEY = "gsk_TESTE_chave_falsa_groq_000000000"

describe("chave de API por provedor", () => {
  test("Gemini e Groq guardam chaves diferentes e alternar não sobrescreve", () => {
    const stores = memoryStores()
    saveApiKey("gemini", GEMINI_KEY, true, stores)
    saveApiKey("groq", GROQ_KEY, false, stores)
    assert.strictEqual(getSavedApiKey("gemini", stores), GEMINI_KEY)
    assert.strictEqual(getSavedApiKey("groq", stores), GROQ_KEY)
    assert.strictEqual(getSavedApiKey("openai", stores), "")
    // "Lembrar chave" é de cada provedor
    assert.strictEqual(isApiKeyRemembered("gemini", stores), true)
    assert.strictEqual(isApiKeyRemembered("groq", stores), false)
  })

  test("lembrar = só localStorage; não lembrar = só sessionStorage (a outra cópia some)", () => {
    const stores = memoryStores()
    saveApiKey("groq", GROQ_KEY, true, stores)
    assert.strictEqual(stores.local.data.get("mprj_ai_api_key_groq"), GROQ_KEY)
    assert.strictEqual(stores.session.data.has("mprj_ai_api_key_groq"), false)
    saveApiKey("groq", GROQ_KEY, false, stores)
    assert.strictEqual(stores.session.data.get("mprj_ai_api_key_groq"), GROQ_KEY)
    assert.strictEqual(stores.local.data.has("mprj_ai_api_key_groq"), false)
    assert.strictEqual(stores.local.data.has("mprj_ai_remember_key_groq"), false)
  })

  test("Esquecer chave apaga só o provedor ativo, nos dois armazenamentos", () => {
    const stores = memoryStores()
    saveApiKey("gemini", GEMINI_KEY, true, stores)
    saveApiKey("groq", GROQ_KEY, true, stores)
    stores.session.data.set("mprj_ai_api_key_groq", GROQ_KEY)
    forgetApiKey("groq", stores)
    assert.strictEqual(getSavedApiKey("groq", stores), "")
    assert.strictEqual(isApiKeyRemembered("groq", stores), false)
    assert.strictEqual(getSavedApiKey("gemini", stores), GEMINI_KEY)
    assert.strictEqual(isApiKeyRemembered("gemini", stores), true)
  })

  test("modelo escolhido fica por provedor", () => {
    const stores = memoryStores()
    saveModel("gemini", "gemini-2.5-flash", stores)
    saveModel("groq", "llama-3.3-70b-versatile", stores)
    assert.strictEqual(getSavedModel("gemini", stores), "gemini-2.5-flash")
    assert.strictEqual(getSavedModel("groq", stores), "llama-3.3-70b-versatile")
  })
})

describe("migração da chave antiga (única)", () => {
  test("chave lembrada vai para o provedor salvo e as antigas são apagadas", () => {
    const stores = memoryStores()
    stores.local.data.set("mprj_ai_provider", "groq")
    stores.local.data.set("mprj_ai_api_key", GROQ_KEY)
    stores.local.data.set("mprj_ai_remember_key", "1")
    stores.session.data.set("mprj_ai_api_key", GROQ_KEY)
    stores.local.data.set("mprj_ai_max_tokens", "4096")
    stores.local.data.set("mprj_ai_model_select", "llama-3.3-70b-versatile")
    assert.strictEqual(getSavedApiKey("groq", stores), GROQ_KEY)
    assert.strictEqual(isApiKeyRemembered("groq", stores), true)
    assert.strictEqual(stores.local.data.get("mprj_ai_api_key_groq"), GROQ_KEY)
    assert.strictEqual(getSavedMaxTokensRaw("groq", stores), "4096")
    assert.strictEqual(getSavedModel("groq", stores), "llama-3.3-70b-versatile")
    for (const k of ["mprj_ai_api_key", "mprj_ai_remember_key", "mprj_ai_max_tokens", "mprj_ai_model_select"]) {
      assert.strictEqual(stores.local.data.has(k), false, k)
    }
    assert.strictEqual(stores.session.data.has("mprj_ai_api_key"), false)
    assert.strictEqual(getSavedApiKey("gemini", stores), "", "os outros provedores não herdam a chave")
  })

  test("chave só da aba (sessionStorage) continua só na aba; sem provedor salvo vale Gemini", () => {
    const stores = memoryStores()
    stores.session.data.set("mprj_ai_api_key", GEMINI_KEY)
    migrateLegacyAiStorage(stores)
    assert.strictEqual(stores.session.data.get("mprj_ai_api_key_gemini"), GEMINI_KEY)
    assert.strictEqual(stores.local.data.has("mprj_ai_api_key_gemini"), false)
    assert.strictEqual(isApiKeyRemembered("gemini", stores), false)
  })

  test("não sobrescreve a chave nova que já existe para o provedor", () => {
    const stores = memoryStores()
    stores.local.data.set("mprj_ai_provider", "groq")
    stores.local.data.set("mprj_ai_api_key_groq", "gsk_NOVA_chave_falsa_000000000000")
    stores.local.data.set("mprj_ai_api_key", GROQ_KEY)
    migrateLegacyAiStorage(stores)
    assert.strictEqual(getSavedApiKey("groq", stores), "gsk_NOVA_chave_falsa_000000000000")
    assert.strictEqual(stores.local.data.has("mprj_ai_api_key"), false)
  })
})

describe("raciocínio interno na resposta (Groq/OpenAI)", () => {
  test("detecta reasoning e reasoning_content, no fluxo e na resposta completa", () => {
    assert.strictEqual(extractReasoning("openai", { choices: [{ delta: { reasoning: "pensando" } }] }), "pensando")
    assert.strictEqual(
      extractReasoning("openai", { choices: [{ message: { content: "", reasoning_content: "pensei" } }] }),
      "pensei",
    )
    assert.strictEqual(extractReasoning("openai", { choices: [{ delta: { content: "OK" } }] }), "")
    assert.strictEqual(extractReasoning("gemini", { candidates: [] }), "")
  })
})
