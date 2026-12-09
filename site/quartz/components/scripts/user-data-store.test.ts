import test, { describe } from "node:test"
import assert from "node:assert"
import {
  USER_DATA_KEY,
  createUserDataStore,
  emptyUserData,
  exportFileName,
  isEmptyUserData,
  mergeUserData,
  parseUserData,
  sameUserData,
  sanitizeUserData,
  serializeUserData,
  type StorageLike,
  type UserData,
  type UserDataSource,
} from "./user-data-store"

// Dados sintéticos: nenhuma chave real aparece nos testes.
const FAKE_KEY = "chave-ficticia-de-teste-000"

function fakeStorage(initial: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data = { ...initial }
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = v
    },
  }
}

function doc(over: Partial<UserData>): UserData {
  return { ...emptyUserData(), ...over }
}

describe("estado virgem", () => {
  test("nasce com updatedAt vazio e sem dados", () => {
    const d = emptyUserData()
    assert.strictEqual(d.version, 1)
    assert.strictEqual(d.updatedAt, "")
    assert.ok(isEmptyUserData(d))
  })

  test("store sem nada gravado devolve o estado virgem (sem carimbar data)", () => {
    const store = createUserDataStore(fakeStorage())
    assert.strictEqual(store.get().updatedAt, "")
  })
})

describe("sanitizeUserData", () => {
  test("aceita um documento v1 válido", () => {
    const d = sanitizeUserData({
      version: 1,
      updatedAt: "2026-12-01T10:00:00.000Z",
      preferences: { theme: "dark" },
      bookmarks: [{ id: "a", slug: "resolucoes/2020/res-1", updatedAt: "2026-12-01T09:00:00Z" }],
      highlights: [],
      notes: [],
    })
    assert.ok(d)
    assert.strictEqual(d.preferences.theme, "dark")
    assert.strictEqual(d.bookmarks.length, 1)
    assert.strictEqual(d.bookmarks[0].updatedAt, "2026-12-01T09:00:00.000Z")
  })

  test("recusa versão errada, lixo e tipos inválidos", () => {
    assert.strictEqual(sanitizeUserData({ version: 2 }), null)
    assert.strictEqual(sanitizeUserData({}), null)
    assert.strictEqual(sanitizeUserData(null), null)
    assert.strictEqual(sanitizeUserData("texto"), null)
    assert.strictEqual(sanitizeUserData([1, 2]), null)
    assert.strictEqual(parseUserData("{ isto não é json"), null)
  })

  test("descarta campos desconhecidos, inclusive chave de API em qualquer nível", () => {
    const d = sanitizeUserData({
      version: 1,
      updatedAt: "data inválida",
      apiKey: FAKE_KEY,
      mprj_ai_api_key: FAKE_KEY,
      preferences: { theme: "roxo", apiKey: FAKE_KEY, outra: 1 },
      notes: [{ id: "n1", text: "ok", api_key: FAKE_KEY, token: FAKE_KEY, nested: { apiKey: FAKE_KEY } }],
      bookmarks: "não é lista",
      highlights: [{ semId: true }, null, 7, { id: "  " }],
    })
    assert.ok(d)
    assert.strictEqual(d.updatedAt, "")
    assert.deepStrictEqual(d.preferences, {})
    assert.deepStrictEqual(d.notes, [{ id: "n1", text: "ok" }])
    assert.deepStrictEqual(d.bookmarks, [])
    assert.deepStrictEqual(d.highlights, [])
    assert.ok(!JSON.stringify(d).includes(FAKE_KEY))
  })

  test("ids repetidos numa lista viram um só item", () => {
    const d = sanitizeUserData({ version: 1, notes: [{ id: "x", text: "1" }, { id: "x", text: "2" }] })
    assert.deepStrictEqual(d?.notes, [{ id: "x", text: "2" }])
  })
})

describe("mergeUserData", () => {
  test("navegador novo (updatedAt vazio) não sobrescreve a nuvem, mesmo antiga", () => {
    const local = emptyUserData()
    const remote = doc({ updatedAt: "2020-01-01T00:00:00.000Z", preferences: { theme: "dark" } })
    const m = mergeUserData(local, remote)
    assert.strictEqual(m.preferences.theme, "dark")
    assert.strictEqual(m.updatedAt, remote.updatedAt)
    assert.ok(sameUserData(m, remote))
  })

  test("preferência do lado mais novo vence", () => {
    const older = doc({ updatedAt: "2026-01-01T00:00:00.000Z", preferences: { theme: "light" } })
    const newer = doc({ updatedAt: "2026-06-01T00:00:00.000Z", preferences: { theme: "dark" } })
    assert.strictEqual(mergeUserData(older, newer).preferences.theme, "dark")
    assert.strictEqual(mergeUserData(newer, older).preferences.theme, "dark")
  })

  test("o lado mais novo sem a preferência não apaga a do outro", () => {
    const local = doc({ updatedAt: "2026-06-01T00:00:00.000Z" })
    const remote = doc({ updatedAt: "2026-01-01T00:00:00.000Z", preferences: { theme: "dark" } })
    assert.strictEqual(mergeUserData(local, remote).preferences.theme, "dark")
  })

  test("listas: união por id, item mais novo vence, local não vazio é preservado", () => {
    const local = doc({
      updatedAt: "2026-01-01T00:00:00.000Z",
      notes: [
        { id: "só-local", text: "fica" },
        { id: "comum", text: "local novo", updatedAt: "2026-05-01T00:00:00.000Z" },
      ],
    })
    const remote = doc({
      updatedAt: "2026-06-01T00:00:00.000Z",
      notes: [
        { id: "só-nuvem", text: "entra" },
        { id: "comum", text: "nuvem velho", updatedAt: "2026-02-01T00:00:00.000Z" },
      ],
    })
    const m = mergeUserData(local, remote)
    const byId = Object.fromEntries(m.notes.map((n) => [n.id, n.text]))
    assert.deepStrictEqual(byId, { "só-local": "fica", "só-nuvem": "entra", comum: "local novo" })
  })

  test("nuvem vazia não apaga dados locais", () => {
    const local = doc({ updatedAt: "2026-01-01T00:00:00.000Z", bookmarks: [{ id: "b1" }] })
    const m = mergeUserData(local, emptyUserData())
    assert.strictEqual(m.bookmarks.length, 1)
    assert.ok(sameUserData(m, local))
  })
})

describe("store", () => {
  test("update grava na chave única, renova updatedAt e avisa como 'local'", () => {
    const storage = fakeStorage()
    const seen: UserDataSource[] = []
    const store = createUserDataStore(storage, (_d, s) => seen.push(s), () => "2026-12-09T12:00:00.000Z")
    store.update((d) => {
      d.preferences.theme = "dark"
    })
    const saved = JSON.parse(storage.data[USER_DATA_KEY])
    assert.strictEqual(saved.preferences.theme, "dark")
    assert.strictEqual(saved.updatedAt, "2026-12-09T12:00:00.000Z")
    assert.deepStrictEqual(seen, ["local"])
  })

  test("importação (touch) carimba o instante atual para prevalecer sobre a nuvem", () => {
    const store = createUserDataStore(fakeStorage(), () => {}, () => "2026-12-09T12:00:00.000Z")
    const backup = doc({ updatedAt: "2021-01-01T00:00:00.000Z", preferences: { theme: "dark" } })
    const applied = store.replace(backup, { source: "import", touch: true })
    assert.strictEqual(applied.updatedAt, "2026-12-09T12:00:00.000Z")
    const cloud = doc({ updatedAt: "2026-11-01T00:00:00.000Z", preferences: { theme: "light" } })
    assert.strictEqual(mergeUserData(store.get(), cloud).preferences.theme, "dark")
  })

  test("dados vindos da nuvem mantêm o carimbo original", () => {
    const seen: UserDataSource[] = []
    const store = createUserDataStore(fakeStorage(), (_d, s) => seen.push(s), () => "2026-12-09T12:00:00.000Z")
    const cloud = doc({ updatedAt: "2026-11-01T00:00:00.000Z", preferences: { theme: "dark" } })
    assert.strictEqual(store.replace(cloud, { source: "cloud" }).updatedAt, cloud.updatedAt)
    assert.deepStrictEqual(seen, ["cloud"])
  })

  test("conteúdo corrompido no storage vira estado virgem", () => {
    const store = createUserDataStore(fakeStorage({ [USER_DATA_KEY]: "{quebrado" }))
    assert.ok(isEmptyUserData(store.get()))
  })

  test("storage que falha não derruba nada", () => {
    const broken: StorageLike = {
      getItem: () => {
        throw new Error("bloqueado")
      },
      setItem: () => {
        throw new Error("bloqueado")
      },
    }
    const store = createUserDataStore(broken)
    store.update((d) => {
      d.preferences.theme = "dark"
    })
    assert.strictEqual(store.get().preferences.theme, "dark")
  })
})

describe("exportação", () => {
  test("nome do arquivo no formato mprj-wiki-dados-AAAA-MM-DD.json", () => {
    assert.strictEqual(exportFileName(new Date(2026, 11, 9)), "mprj-wiki-dados-2026-12-09.json")
    assert.strictEqual(exportFileName(new Date(2027, 0, 5)), "mprj-wiki-dados-2027-01-05.json")
  })

  test("o arquivo exportado nunca leva a chave de API, mesmo com storage 'contaminado'", () => {
    const storage = fakeStorage({
      mprj_ai_api_key: FAKE_KEY,
      [USER_DATA_KEY]: JSON.stringify({
        version: 1,
        updatedAt: "2026-12-01T00:00:00.000Z",
        preferences: { theme: "dark" },
        apiKey: FAKE_KEY,
        notes: [{ id: "n", text: "nota", apiKey: FAKE_KEY }],
      }),
    })
    const text = serializeUserData(createUserDataStore(storage).get())
    assert.ok(!text.includes(FAKE_KEY))
    assert.ok(!/api.?key/i.test(text))
    const back = parseUserData(text)
    assert.strictEqual(back?.preferences.theme, "dark")
    assert.deepStrictEqual(back?.notes, [{ id: "n", text: "nota" }])
  })

  test("exportar e importar de volta preserva os dados", () => {
    const original = doc({
      updatedAt: "2026-12-01T00:00:00.000Z",
      preferences: { theme: "dark" },
      bookmarks: [{ id: "b", slug: "cnmp/2019/res-1", tags: ["a", "b"] }],
    })
    const back = parseUserData(serializeUserData(original))
    assert.ok(back && sameUserData(back, original))
  })
})
