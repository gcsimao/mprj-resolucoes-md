import test, { describe } from "node:test"
import assert from "node:assert"
import {
  TOMBSTONE_TTL_MS,
  USER_DATA_KEY,
  activeItems,
  bookmarkId,
  cleanFolderName,
  createUserDataStore,
  emptyUserData,
  exportFileName,
  isEmptyUserData,
  mergeUserData,
  parseUserData,
  sameUserData,
  sanitizeUserData,
  serializeUserData,
  tombstoneItem,
  upsertItem,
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

  test("guarda o Modo estrito da IA só como booleano e nunca uma chave de API", () => {
    const d = sanitizeUserData({
      version: 1,
      preferences: { theme: "light", aiStrictMode: true, apiKey: "chave-sintetica-123" },
    })
    assert.ok(d)
    assert.strictEqual(d.preferences.aiStrictMode, true)
    assert.deepStrictEqual(Object.keys(d.preferences).sort(), ["aiStrictMode", "theme"])
    const off = sanitizeUserData({ version: 1, preferences: { aiStrictMode: false } })
    assert.strictEqual(off?.preferences.aiStrictMode, false)
    const junk = sanitizeUserData({ version: 1, preferences: { aiStrictMode: "sim" } })
    assert.strictEqual(junk?.preferences.aiStrictMode, undefined)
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
      bookmarks: [
        { id: "bm:cnmp/2019/res-1", slug: "cnmp/2019/res-1", normTitle: "Res. fictícia 1", colecao: "cnmp", folder: "Dossiê A" },
      ],
    })
    const back = parseUserData(serializeUserData(original))
    assert.ok(back && sameUserData(back, original))
  })
})

// ---------- FEAT-021: grifos, notas e exclusões (tombstones) ----------

const SLUG = "resolucoes/2026/res-exemplo"
const T1 = "2026-12-01T10:00:00.000Z"
const T2 = "2026-12-02T10:00:00.000Z"
const T3 = "2026-12-03T10:00:00.000Z"
const NOW = Date.parse("2026-12-10T12:00:00.000Z")

const grifo = (id: string, updatedAt: string, over: Record<string, unknown> = {}) => ({
  id,
  slug: SLUG,
  normTitle: "Norma Exemplo",
  quote: "trecho grifado",
  prefix: "antes ",
  suffix: " depois",
  color: "green",
  createdAt: T1,
  updatedAt,
  ...over,
})

describe("sanitizeUserData: grifos e notas", () => {
  test("grifo válido mantém só os campos permitidos", () => {
    const d = sanitizeUserData({
      version: 1,
      highlights: [grifo("h1", T1, { articleId: "art-5", intruso: "x", apiKey: FAKE_KEY, offset: 12 })],
    })
    assert.deepStrictEqual(d?.highlights, [
      {
        id: "h1",
        slug: SLUG,
        normTitle: "Norma Exemplo",
        quote: "trecho grifado",
        prefix: "antes ",
        suffix: " depois",
        color: "green",
        articleId: "art-5",
        createdAt: T1,
        updatedAt: T1,
      },
    ])
  })

  test("cor fora das 3 permitidas vira amarelo; grifo sem slug ou sem trecho é descartado", () => {
    const d = sanitizeUserData({
      version: 1,
      highlights: [
        grifo("roxo", T1, { color: "purple" }),
        grifo("sem-slug", T1, { slug: "" }),
        grifo("sem-trecho", T1, { quote: "   " }),
      ],
    })
    assert.deepStrictEqual(d?.highlights.map((h) => [h.id, h.color]), [["roxo", "yellow"]])
  })

  test("textos longos são cortados (trecho 4000, vizinhança 64)", () => {
    const d = sanitizeUserData({
      version: 1,
      highlights: [grifo("h", T1, { quote: "q".repeat(9000), prefix: "p".repeat(500), suffix: "s".repeat(500) })],
    })
    const h = d?.highlights[0]
    assert.strictEqual(String(h?.quote).length, 4000)
    assert.strictEqual(String(h?.prefix).length, 64)
    assert.strictEqual(String(h?.suffix).length, 64)
  })

  test("grifo apagado (tombstone) sobrevive mesmo sem trecho e sem cor", () => {
    const d = sanitizeUserData({
      version: 1,
      highlights: [{ id: "h1", slug: SLUG, createdAt: T1, updatedAt: T2, deletedAt: T2 }],
    })
    assert.deepStrictEqual(d?.highlights, [{ id: "h1", updatedAt: T2, deletedAt: T2, slug: SLUG, createdAt: T1 }])
  })

  test("tombstone é reduzido a identificação e datas (o conteúdo apagado não fica guardado)", () => {
    const d = sanitizeUserData({
      version: 1,
      highlights: [grifo("h1", T2, { deletedAt: T2 })],
      notes: [{ id: "n1", slug: SLUG, text: "segredo apagado", highlightId: "h1", updatedAt: T2, deletedAt: T2 }],
    })
    assert.strictEqual(d?.highlights[0].quote, undefined)
    assert.strictEqual(d?.notes[0].text, undefined)
    assert.ok(!JSON.stringify(d).includes("segredo apagado"))
    assert.strictEqual(d?.notes[0].deletedAt, T2)
  })

  test("deletedAt inválido não vira exclusão: o grifo continua vivo", () => {
    const d = sanitizeUserData({ version: 1, highlights: [grifo("h1", T1, { deletedAt: "ontem" })] })
    assert.strictEqual(d?.highlights.length, 1)
    assert.strictEqual(d?.highlights[0].deletedAt, undefined)
    assert.strictEqual(d?.highlights[0].quote, "trecho grifado")
  })

  test("tombstone sem updatedAt usa a data da exclusão", () => {
    const d = sanitizeUserData({ version: 1, highlights: [{ id: "h1", deletedAt: T2 }] })
    assert.deepStrictEqual(d?.highlights, [{ id: "h1", updatedAt: T2, deletedAt: T2 }])
  })

  test("nota: campos permitidos, HTML fica como texto puro, nota vazia é descartada", () => {
    const html = '<img src=x onerror="alert(1)"> <b>negrito</b>'
    const d = sanitizeUserData({
      version: 1,
      notes: [
        { id: "n1", slug: SLUG, normTitle: "Norma", highlightId: "h1", text: html, token: FAKE_KEY, extra: 1, updatedAt: T1 },
        { id: "vazia", slug: SLUG, text: "   " },
      ],
    })
    assert.deepStrictEqual(d?.notes, [
      { id: "n1", slug: SLUG, normTitle: "Norma", highlightId: "h1", text: html, updatedAt: T1 },
    ])
    assert.ok(!JSON.stringify(d).includes(FAKE_KEY))
  })

  test("id repetido na mesma lista: fica o de updatedAt mais novo, não o último da fila", () => {
    const d = sanitizeUserData({
      version: 1,
      highlights: [grifo("h", T3, { color: "blue" }), grifo("h", T1, { color: "green" })],
    })
    assert.deepStrictEqual(d?.highlights.map((h) => h.color), ["blue"])
  })

  test("tombstones não contam como dado: documento só com exclusões é 'vazio'", () => {
    const d = doc({ highlights: [{ id: "h", updatedAt: T1, deletedAt: T1 }] })
    assert.ok(isEmptyUserData(d))
    assert.strictEqual(activeItems(d.highlights).length, 0)
  })
})

describe("mergeUserData: exclusões (deletedAt)", () => {
  const vivo = (t: string, over: Record<string, unknown> = {}) => grifo("h", t, over)
  const morto = (t: string) => ({ id: "h", slug: SLUG, updatedAt: t, deletedAt: t })

  test("apagado num aparelho não ressuscita ao sincronizar com o outro (nos dois sentidos)", () => {
    const a = doc({ updatedAt: T2, highlights: [morto(T2)] })
    const b = doc({ updatedAt: T1, highlights: [vivo(T1)] })
    assert.strictEqual(mergeUserData(a, b, NOW).highlights[0].deletedAt, T2)
    assert.strictEqual(mergeUserData(b, a, NOW).highlights[0].deletedAt, T2)
    assert.strictEqual(activeItems(mergeUserData(b, a, NOW).highlights).length, 0)
  })

  test("exclusão vence mesmo quando o documento do outro lado é o mais novo", () => {
    const a = doc({ updatedAt: T2, highlights: [morto(T2)] })
    const b = doc({ updatedAt: T3, preferences: { theme: "dark" }, highlights: [vivo(T1)] })
    assert.strictEqual(mergeUserData(a, b, NOW).highlights[0].deletedAt, T2)
  })

  test("edição mais nova que a exclusão vence (o item volta, de propósito)", () => {
    const a = doc({ updatedAt: T2, highlights: [morto(T2)] })
    const b = doc({ updatedAt: T3, highlights: [vivo(T3, { color: "blue" })] })
    const m = mergeUserData(a, b, NOW)
    assert.strictEqual(m.highlights[0].deletedAt, undefined)
    assert.strictEqual(m.highlights[0].color, "blue")
  })

  test("empate de data entre edição e exclusão: a exclusão vence, nos dois sentidos", () => {
    const a = doc({ updatedAt: T2, highlights: [morto(T2)] })
    const b = doc({ updatedAt: T2, highlights: [vivo(T2)] })
    assert.strictEqual(mergeUserData(a, b, NOW).highlights[0].deletedAt, T2)
    assert.strictEqual(mergeUserData(b, a, NOW).highlights[0].deletedAt, T2)
  })

  test("mesmo id vivo dos dois lados: vence o de maior updatedAt", () => {
    const a = doc({ updatedAt: T1, highlights: [vivo(T3, { color: "blue" })] })
    const b = doc({ updatedAt: T3, highlights: [vivo(T2, { color: "green" })] })
    assert.strictEqual(mergeUserData(a, b, NOW).highlights[0].color, "blue")
    assert.strictEqual(mergeUserData(b, a, NOW).highlights[0].color, "blue")
  })

  test("nota apagada também não ressuscita", () => {
    const a = doc({ updatedAt: T2, notes: [{ id: "n", updatedAt: T2, deletedAt: T2 }] })
    const b = doc({ updatedAt: T1, notes: [{ id: "n", slug: SLUG, text: "nota", updatedAt: T1 }] })
    assert.strictEqual(activeItems(mergeUserData(b, a, NOW).notes).length, 0)
  })

  test("nota editada depois que o grifo foi apagado em outro aparelho é apagada junto (sem órfã)", () => {
    const a = doc({ updatedAt: T2, highlights: [morto(T2)], notes: [{ id: "n", updatedAt: T2, deletedAt: T2 }] })
    const b = doc({
      updatedAt: T3,
      highlights: [vivo(T1)],
      notes: [{ id: "n", slug: SLUG, highlightId: "h", text: "editada depois", updatedAt: T3 }],
    })
    for (const m of [mergeUserData(a, b, NOW), mergeUserData(b, a, NOW)]) {
      assert.strictEqual(activeItems(m.highlights).length, 0)
      assert.strictEqual(activeItems(m.notes).length, 0)
      assert.strictEqual(m.notes[0].deletedAt, T3)
      assert.ok(!JSON.stringify(m).includes("editada depois"))
    }
    // Estável: juntar de novo não muda nada (sem laço de envio)
    const once = mergeUserData(a, b, NOW)
    assert.ok(sameUserData(mergeUserData(once, once, NOW), once))
  })

  test("exclusão com mais de 180 dias é expurgada; a recente fica", () => {
    const antiga = new Date(NOW - TOMBSTONE_TTL_MS - 1000).toISOString()
    const recente = new Date(NOW - TOMBSTONE_TTL_MS + 60000).toISOString()
    const a = doc({
      updatedAt: T2,
      highlights: [
        { id: "antiga", updatedAt: antiga, deletedAt: antiga },
        { id: "recente", updatedAt: recente, deletedAt: recente },
        grifo("vivo-antigo", antiga),
      ],
    })
    const m = mergeUserData(a, emptyUserData(), NOW)
    assert.deepStrictEqual(m.highlights.map((h) => h.id).sort(), ["recente", "vivo-antigo"])
  })

  test("importar backup antigo (junção): o que foi apagado depois continua apagado e o novo fica", () => {
    const atual = doc({ updatedAt: T3, highlights: [morto(T3), grifo("novo", T3)] })
    const backup = doc({ updatedAt: T1, highlights: [vivo(T1), grifo("so-backup", T1)] })
    const m = mergeUserData(atual, backup, NOW)
    assert.deepStrictEqual(activeItems(m.highlights).map((h) => h.id).sort(), ["novo", "so-backup"])
  })
})

describe("itens de lista: upsertItem / tombstoneItem", () => {
  test("upsert carimba updatedAt e createdAt no item novo e preserva createdAt ao alterar", () => {
    const list = [] as ReturnType<typeof emptyUserData>["highlights"]
    upsertItem(list, { id: "h", slug: SLUG, quote: "q", color: "yellow" }, T1)
    assert.deepStrictEqual([list[0].createdAt, list[0].updatedAt], [T1, T1])
    upsertItem(list, { ...list[0], color: "blue" }, T2)
    assert.strictEqual(list.length, 1)
    assert.deepStrictEqual([list[0].createdAt, list[0].updatedAt, list[0].color], [T1, T2, "blue"])
  })

  test("tombstone mantém só id, slug e datas; repetir não muda nada", () => {
    const list = [{ id: "h", slug: SLUG, quote: "q", color: "yellow", createdAt: T1, updatedAt: T1 }]
    assert.strictEqual(tombstoneItem(list, "h", T2), true)
    assert.deepStrictEqual(list, [{ id: "h", updatedAt: T2, deletedAt: T2, slug: SLUG, createdAt: T1 }])
    assert.strictEqual(tombstoneItem(list, "h", T3), false)
    assert.strictEqual(tombstoneItem(list, "nao-existe", T3), false)
    assert.strictEqual(list[0].deletedAt, T2)
  })

  test("ciclo no store: criar, apagar e saneamento preservam o tombstone", () => {
    let clock = T1
    const store = createUserDataStore(fakeStorage(), () => {}, () => clock)
    store.update((d) => upsertItem(d.highlights, grifo("h", ""), clock))
    assert.strictEqual(activeItems(store.get().highlights).length, 1)
    clock = T2
    store.update((d) => tombstoneItem(d.highlights, "h", clock))
    const saved = store.get()
    assert.strictEqual(activeItems(saved.highlights).length, 0)
    assert.deepStrictEqual(saved.highlights, [{ id: "h", updatedAt: T2, deletedAt: T2, slug: SLUG, createdAt: T1 }])
  })

  test("recriar um item apagado (upsert) remove o deletedAt", () => {
    const list = [{ id: "h", slug: SLUG, updatedAt: T2, deletedAt: T2 }] as ReturnType<typeof emptyUserData>["highlights"]
    upsertItem(list, grifo("h", ""), T3)
    assert.strictEqual(list[0].deletedAt, undefined)
    assert.strictEqual(list[0].updatedAt, T3)
  })
})

// ---------- FEAT-022: favoritos (bookmarks) ----------

const BM_SLUG = "conjuntas/2024/conj-exemplo"
const favorito = (over: Record<string, unknown> = {}) => ({
  id: bookmarkId(BM_SLUG),
  slug: BM_SLUG,
  normTitle: "Resolução Conjunta fictícia nº 1/2024",
  createdAt: T1,
  updatedAt: T1,
  ...over,
})
const limpar = (bookmarks: unknown[]) =>
  sanitizeUserData({ version: 1, updatedAt: T1, preferences: {}, bookmarks, highlights: [], notes: [] })!.bookmarks

describe("sanitizeUserData: favoritos", () => {
  test("só passam os campos permitidos, com a coleção derivada do slug", () => {
    const [b] = limpar([favorito({ folder: "  Infância   e  Juventude ", apiKey: FAKE_KEY, extra: "x", colecao: "inventada" })])
    assert.deepStrictEqual(Object.keys(b).sort(), ["colecao", "createdAt", "folder", "id", "normTitle", "slug", "updatedAt"])
    assert.strictEqual(b.colecao, "conjuntas")
    assert.strictEqual(b.folder, "Infância e Juventude")
    assert.ok(!JSON.stringify(b).includes(FAKE_KEY))
  })

  test("limites: pasta até 80 e título até 300 caracteres", () => {
    const [b] = limpar([favorito({ folder: "p".repeat(200), normTitle: "t".repeat(500) })])
    assert.strictEqual(String(b.folder).length, 80)
    assert.strictEqual(String(b.normTitle).length, 300)
    assert.strictEqual(cleanFolderName("   "), "")
    assert.strictEqual(cleanFolderName(42), "")
  })

  test("o id é sempre refeito a partir do slug (registro antigo com outro id é normalizado)", () => {
    const [b] = limpar([favorito({ id: "id-antigo-qualquer" })])
    assert.strictEqual(b.id, "bm:" + BM_SLUG)
  })

  test("slug que não é de norma/lei é descartado (ativo ou apagado)", () => {
    assert.deepStrictEqual(limpar([favorito({ slug: "resolucoes/2024" })]), [])
    assert.deepStrictEqual(limpar([favorito({ slug: "index" })]), [])
    assert.deepStrictEqual(limpar([favorito({ slug: "tags/acervo/cnmp", deletedAt: T2 })]), [])
    assert.deepStrictEqual(limpar([{ id: "sem-slug", normTitle: "x" }]), [])
    assert.strictEqual(limpar([favorito({ slug: "referencia-base/ref-cf-1988" })]).length, 1)
  })

  test("tombstone sobrevive sem título e também tem o id normalizado", () => {
    const [t] = limpar([{ id: "id-de-outro-aparelho", slug: BM_SLUG, updatedAt: T2, deletedAt: T2 }])
    assert.deepStrictEqual(t, { id: "bm:" + BM_SLUG, slug: BM_SLUG, updatedAt: T2, deletedAt: T2 })
  })

  test("dois registros da mesma norma com ids diferentes viram um só (vence o mais novo)", () => {
    const out = limpar([favorito({ id: "a", folder: "Velha", updatedAt: T1 }), favorito({ id: "b", folder: "Nova", updatedAt: T2 })])
    assert.strictEqual(out.length, 1)
    assert.strictEqual(out[0].folder, "Nova")
  })

  test("tombstone com id antigo apaga o favorito ativo da mesma norma se for mais novo", () => {
    const out = limpar([favorito({ updatedAt: T1 }), { id: "id-antigo", slug: BM_SLUG, updatedAt: T2, deletedAt: T2 }])
    assert.strictEqual(out.length, 1)
    assert.strictEqual(out[0].deletedAt, T2)
  })
})

describe("mergeUserData: favoritos entre aparelhos", () => {
  const NOW = Date.parse(T3) + 1000

  test("a mesma norma favoritada nos dois aparelhos não duplica", () => {
    const a = doc({ updatedAt: T1, bookmarks: limpar([favorito({ folder: "A", updatedAt: T1 })]) })
    const b = doc({ updatedAt: T2, bookmarks: limpar([favorito({ folder: "B", updatedAt: T2 })]) })
    const m = mergeUserData(a, b, NOW)
    assert.strictEqual(m.bookmarks.length, 1)
    assert.strictEqual(m.bookmarks[0].folder, "B")
    assert.strictEqual(mergeUserData(b, a, NOW).bookmarks[0].folder, "B")
  })

  test("favorito removido num aparelho não ressuscita ao juntar com a cópia antiga do outro", () => {
    const removido = doc({ updatedAt: T2, bookmarks: limpar([{ id: bookmarkId(BM_SLUG), slug: BM_SLUG, updatedAt: T2, deletedAt: T2 }]) })
    const antigo = doc({ updatedAt: T1, bookmarks: limpar([favorito({ updatedAt: T1 })]) })
    for (const m of [mergeUserData(removido, antigo, NOW), mergeUserData(antigo, removido, NOW)]) {
      assert.strictEqual(m.bookmarks.length, 1)
      assert.strictEqual(activeItems(m.bookmarks).length, 0)
    }
  })

  test("favoritar de novo depois de remover vence a exclusão antiga", () => {
    const removido = doc({ updatedAt: T2, bookmarks: limpar([{ id: bookmarkId(BM_SLUG), slug: BM_SLUG, updatedAt: T2, deletedAt: T2 }]) })
    const refeito = doc({ updatedAt: T3, bookmarks: limpar([favorito({ updatedAt: T3 })]) })
    assert.strictEqual(activeItems(mergeUserData(removido, refeito, NOW).bookmarks).length, 1)
  })
})

describe("preferences.aiCustomInstructions", () => {
  const prefs = (v: unknown) => sanitizeUserData({ version: 1, preferences: { aiCustomInstructions: v } })?.preferences

  test("até 600 caracteres é preservado (quebras de linha internas também)", () => {
    const text = "Responda em tópicos.\nDestaque prazos."
    assert.strictEqual(prefs(`  ${text}  `)?.aiCustomInstructions, text)
    assert.strictEqual(prefs("x".repeat(600))?.aiCustomInstructions, "x".repeat(600))
  })

  test("acima de 600 é truncado; \\r\\n vira \\n", () => {
    assert.strictEqual(prefs("y".repeat(700))?.aiCustomInstructions, "y".repeat(600))
    assert.strictEqual(prefs("a\r\nb")?.aiCustomInstructions, "a\nb")
  })

  test("vazio fica como \"\" explícito; não-string é descartado", () => {
    assert.strictEqual(prefs("   ")?.aiCustomInstructions, "")
    assert.strictEqual(prefs(42)?.aiCustomInstructions, undefined)
    assert.strictEqual(prefs(null)?.aiCustomInstructions, undefined)
  })

  test("\"\" sozinho não conta como dado do usuário", () => {
    assert.strictEqual(isEmptyUserData(doc({ preferences: { aiCustomInstructions: "" } })), true)
    assert.strictEqual(isEmptyUserData(doc({ preferences: { aiCustomInstructions: "texto" } })), false)
  })

  test("limpar no aparelho (mais novo) vence o texto antigo da nuvem", () => {
    const local = doc({ updatedAt: "2026-12-13T12:00:00.000Z", preferences: { aiCustomInstructions: "" } })
    const remote = doc({ updatedAt: "2026-12-10T12:00:00.000Z", preferences: { aiCustomInstructions: "antigo" } })
    assert.strictEqual(mergeUserData(local, remote).preferences.aiCustomInstructions, "")
  })

  test("backup exportado/importado preserva a instrução", () => {
    const d = doc({ updatedAt: "2026-12-13T12:00:00.000Z", preferences: { aiCustomInstructions: "Linguagem simples" } })
    assert.strictEqual(parseUserData(serializeUserData(d))?.preferences.aiCustomInstructions, "Linguagem simples")
  })
})
