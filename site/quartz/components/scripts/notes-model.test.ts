import test, { describe } from "node:test"
import assert from "node:assert"
import { activeItems, bookmarkId, emptyUserData, sanitizeUserData, type UserData } from "./user-data-store"
import {
  ALL_FOLDERS,
  buildEntries,
  clearFolder,
  countPageEntries,
  filterBookmarks,
  filterEntries,
  findBookmark,
  fold,
  groupBookmarks,
  groupByNorm,
  listBookmarks,
  listFolders,
  moveBookmark,
  removeBookmark,
  renameFolder,
  setBookmark,
  sortEntries,
  validFolderFilter,
} from "./notes-model"

// Dados sintéticos: normas, trechos e anotações inventados.
const A = "resolucoes/2026/res-exemplo-a"
const B = "cnmp/2020/res-exemplo-b"
const LEI = "referencia-base/ref-lei-exemplo"
const T1 = "2026-12-01T10:00:00.000Z"
const T2 = "2026-12-02T10:00:00.000Z"
const T3 = "2026-12-03T10:00:00.000Z"
const T4 = "2026-12-04T10:00:00.000Z"

function base(): UserData {
  return {
    ...emptyUserData(),
    updatedAt: T3,
    highlights: [
      { id: "h1", slug: A, normTitle: "Resolução fictícia A", quote: "Art. 5º O órgão fará a comunicação.", prefix: "", suffix: "", color: "yellow", createdAt: T2, updatedAt: T2 },
      { id: "h2", slug: A, normTitle: "Resolução fictícia A", quote: "prazo de dez dias", prefix: "", suffix: "", color: "green", createdAt: T1, updatedAt: T1 },
      { id: "h3", slug: LEI, normTitle: "Lei Exemplo", quote: "são funções institucionais", prefix: "", suffix: "", color: "blue", articleId: "art-129", createdAt: T1, updatedAt: T1 },
      { id: "h4", slug: B, normTitle: "Resolução fictícia B", quote: "apagado", prefix: "", suffix: "", updatedAt: T2, deletedAt: T2 },
    ],
    notes: [
      { id: "n1", slug: A, normTitle: "Resolução fictícia A", highlightId: "h1", text: "Conferir a Comunicação interna", createdAt: T2, updatedAt: T3 },
      { id: "n2", slug: A, normTitle: "Resolução fictícia A", text: "Visão geral da norma", createdAt: T1, updatedAt: T1 },
      { id: "n3", slug: B, normTitle: "Resolução fictícia B", highlightId: "h-sumido", quote: "trecho antigo", text: "Nota órfã", createdAt: T1, updatedAt: T1 },
      { id: "n4", slug: A, updatedAt: T2, deletedAt: T2 },
    ],
  }
}

describe("buildEntries: um cartão por grifo e por nota sem grifo", () => {
  test("nota ligada a grifo vivo não vira cartão próprio (sem contagem em dobro)", () => {
    const entries = buildEntries(base())
    assert.deepStrictEqual(entries.map((e) => e.key).sort(), ["h1", "h2", "h3", "n2", "n3"])
    const h1 = entries.find((e) => e.key === "h1")!
    assert.strictEqual(h1.kind, "highlight")
    assert.strictEqual(h1.note, "Conferir a Comunicação interna")
    assert.strictEqual(h1.noteId, "n1")
    assert.strictEqual(h1.updatedAt, T3)
  })

  test("nota sobre a norma e nota de grifo que não existe mais viram cartões 'general'", () => {
    const entries = buildEntries(base())
    assert.strictEqual(entries.find((e) => e.key === "n2")!.kind, "general")
    const orfa = entries.find((e) => e.key === "n3")!
    assert.strictEqual(orfa.kind, "general")
    assert.strictEqual(orfa.quote, "trecho antigo")
  })

  test("rótulo do artigo: âncora da lei ou 'Art. X' no início do trecho; sem isso, nada", () => {
    const entries = buildEntries(base())
    assert.strictEqual(entries.find((e) => e.key === "h3")!.articleLabel, "art. 129")
    assert.strictEqual(entries.find((e) => e.key === "h1")!.articleLabel, "art. 5º")
    assert.strictEqual(entries.find((e) => e.key === "h2")!.articleLabel, undefined)
  })

  test("contador da página = cartões de 'Nesta página' (grifos + notas gerais, sem dobro)", () => {
    const data = base()
    assert.strictEqual(countPageEntries(data, A), 3) // h1 (com n1), h2 e n2
    assert.strictEqual(countPageEntries(data, B), 1) // só a nota órfã; o grifo apagado não conta
    assert.strictEqual(countPageEntries(data, "resolucoes/2026/sem-nada"), 0)
    assert.strictEqual(countPageEntries(data, ""), 0)
    const visiveis = filterEntries(buildEntries(data), { scope: "page", slug: A, query: "", color: "all" })
    assert.strictEqual(visiveis.length, countPageEntries(data, A))
  })
})

describe("filterEntries", () => {
  const all = () => buildEntries(base())
  const keys = (scope: "page" | "all", query: string, color: Parameters<typeof filterEntries>[1]["color"]) =>
    filterEntries(all(), { scope, slug: A, query, color })
      .map((e) => e.key)
      .sort()

  test("escopo: nesta página × todo o acervo", () => {
    assert.deepStrictEqual(keys("page", "", "all"), ["h1", "h2", "n2"])
    assert.deepStrictEqual(keys("all", "", "all"), ["h1", "h2", "h3", "n2", "n3"])
  })

  test("busca sem acento e sem maiúsculas, no trecho, na nota e no título", () => {
    assert.deepStrictEqual(keys("all", "COMUNICACAO", "all"), ["h1"])
    assert.deepStrictEqual(keys("all", "orfa", "all"), ["n3"])
    assert.deepStrictEqual(keys("all", "lei exemplo", "all"), ["h3"])
    assert.deepStrictEqual(keys("all", "nada disso existe", "all"), [])
    assert.strictEqual(fold("  Órgão   ÚNICO "), "orgao unico")
  })

  test("cor filtra só grifos daquela cor; 'só com nota' inclui notas gerais", () => {
    assert.deepStrictEqual(keys("all", "", "green"), ["h2"])
    assert.deepStrictEqual(keys("all", "", "blue"), ["h3"])
    assert.deepStrictEqual(keys("all", "", "noted"), ["h1", "n2", "n3"])
  })
})

describe("ordem e agrupamento", () => {
  test("nota geral primeiro; grifos na ordem do texto quando informada", () => {
    const page = filterEntries(buildEntries(base()), { scope: "page", slug: A, query: "", color: "all" })
    assert.deepStrictEqual(sortEntries(page).map((e) => e.key), ["n2", "h2", "h1"]) // por data de criação
    const order = new Map([["h1", 0], ["h2", 1]])
    assert.deepStrictEqual(sortEntries(page, order).map((e) => e.key), ["n2", "h1", "h2"])
    // grifo não localizado no texto vai para o fim
    assert.deepStrictEqual(sortEntries(page, new Map([["h2", 0]])).map((e) => e.key), ["n2", "h2", "h1"])
  })

  test("agrupa por norma, com a página atual no topo", () => {
    const groups = groupByNorm(buildEntries(base()), B)
    assert.deepStrictEqual(groups.map((g) => g.slug), [B, LEI, A])
    assert.strictEqual(groups[2].entries.length, 3)
  })

  test("em Todo o acervo (pin = false) a norma aberta não sobe: ordem alfabética estável", () => {
    const fixed = groupByNorm(buildEntries(base()), "", undefined, false).map((g) => g.slug)
    assert.deepStrictEqual(groupByNorm(buildEntries(base()), B, undefined, false).map((g) => g.slug), fixed)
    assert.deepStrictEqual(groupByNorm(buildEntries(base()), A, undefined, false).map((g) => g.slug), fixed)
  })
})

describe("favoritos", () => {
  const novo = () => emptyUserData()

  test("criar, achar e remover (o removido deixa só o registro de exclusão)", () => {
    const d = novo()
    assert.ok(setBookmark(d, { slug: A, normTitle: "  Resolução   fictícia A " }, T1))
    assert.strictEqual(d.bookmarks[0].id, bookmarkId(A))
    assert.strictEqual(findBookmark(d, A)?.normTitle, "Resolução fictícia A")
    assert.strictEqual(findBookmark(d, A)?.colecao, "resolucoes")
    assert.ok(removeBookmark(d, A, T2))
    assert.strictEqual(findBookmark(d, A), undefined)
    assert.strictEqual(d.bookmarks.length, 1)
    assert.strictEqual(d.bookmarks[0].deletedAt, T2)
    assert.strictEqual(removeBookmark(d, A, T3), false)
  })

  test("favoritar de novo reaproveita o mesmo id (nunca duplica a norma)", () => {
    const d = novo()
    setBookmark(d, { slug: A, normTitle: "A" }, T1)
    removeBookmark(d, A, T2)
    setBookmark(d, { slug: A, normTitle: "A" }, T3)
    setBookmark(d, { slug: A, normTitle: "A" }, T4)
    assert.strictEqual(d.bookmarks.length, 1)
    assert.strictEqual(activeItems(d.bookmarks).length, 1)
    assert.strictEqual(d.bookmarks[0].deletedAt, undefined)
  })

  test("página que não é norma nem lei não pode ser favoritada", () => {
    const d = novo()
    assert.strictEqual(setBookmark(d, { slug: "resolucoes/2026", normTitle: "Índice" }, T1), false)
    assert.strictEqual(setBookmark(d, { slug: "index", normTitle: "Home" }, T1), false)
    assert.strictEqual(d.bookmarks.length, 0)
  })

  test("mover de pasta, com nome igual a uma pasta existente (sem olhar maiúsculas)", () => {
    const d = novo()
    setBookmark(d, { slug: A, normTitle: "A", folder: "Infância" }, T1)
    setBookmark(d, { slug: B, normTitle: "B" }, T1)
    assert.ok(moveBookmark(d, B, "  infância ", T2))
    assert.strictEqual(findBookmark(d, B)?.folder, "Infância")
    assert.deepStrictEqual(listFolders(d), ["Infância"])
    assert.ok(moveBookmark(d, B, "", T3))
    assert.strictEqual(findBookmark(d, B)?.folder, "")
    assert.strictEqual(moveBookmark(d, LEI, "X", T3), false)
  })

  test("renomear pasta atualiza todos os favoritos dela; pasta vazia some", () => {
    const d = novo()
    setBookmark(d, { slug: A, normTitle: "A", folder: "Dossiê 1" }, T1)
    setBookmark(d, { slug: B, normTitle: "B", folder: "Dossiê 1" }, T1)
    setBookmark(d, { slug: LEI, normTitle: "Lei", folder: "Outra" }, T1)
    assert.strictEqual(renameFolder(d, "dossiê 1", "Dossiê Novo", T2), 2)
    assert.deepStrictEqual(listFolders(d), ["Dossiê Novo", "Outra"])
    assert.strictEqual(findBookmark(d, A)?.updatedAt, T2)
    assert.strictEqual(renameFolder(d, "Dossiê Novo", "   ", T3), 0)
    // renomear para o nome de outra pasta junta as duas
    assert.strictEqual(renameFolder(d, "Dossiê Novo", "outra", T3), 2)
    assert.deepStrictEqual(listFolders(d), ["Outra"])
  })

  test("excluir pasta não apaga favoritos: eles vão para 'Sem pasta'", () => {
    const d = novo()
    setBookmark(d, { slug: A, normTitle: "A", folder: "Dossiê" }, T1)
    setBookmark(d, { slug: B, normTitle: "B", folder: "Dossiê" }, T1)
    assert.strictEqual(clearFolder(d, "Dossiê", T2), 2)
    assert.strictEqual(listBookmarks(d).length, 2)
    assert.deepStrictEqual(listFolders(d), [])
    assert.ok(listBookmarks(d).every((b) => b.folder === ""))
  })

  test("o que as funções gravam passa pelo saneamento sem mudar", () => {
    const d = novo()
    setBookmark(d, { slug: A, normTitle: "A", folder: "Dossiê" }, T1)
    d.updatedAt = T1
    const clean = sanitizeUserData(JSON.parse(JSON.stringify(d)))!
    assert.deepStrictEqual(clean.bookmarks, d.bookmarks)
  })

  test("busca, filtro de pasta e agrupamento ('Sem pasta' por último)", () => {
    const d = novo()
    setBookmark(d, { slug: A, normTitle: "Resolução Zeta", folder: "Beta" }, T1)
    setBookmark(d, { slug: B, normTitle: "Resolução Ágata", folder: "Alfa" }, T1)
    setBookmark(d, { slug: LEI, normTitle: "Lei Exemplo" }, T1)
    const all = listBookmarks(d)
    assert.deepStrictEqual(groupBookmarks(all).map((g) => g.folder), ["Alfa", "Beta", ""])
    assert.deepStrictEqual(filterBookmarks(all, "agata", ALL_FOLDERS).map((b) => b.slug), [B])
    assert.deepStrictEqual(filterBookmarks(all, "", "beta").map((b) => b.slug), [A])
    assert.deepStrictEqual(filterBookmarks(all, "", "").map((b) => b.slug), [LEI])
    assert.deepStrictEqual(filterBookmarks(all, "alfa", ALL_FOLDERS).map((b) => b.slug), [B])
  })

  test("filtro de pasta nunca fica preso num nome que deixou de existir", () => {
    const d = novo()
    setBookmark(d, { slug: A, normTitle: "A", folder: "Dossiê" }, T1)
    assert.strictEqual(validFolderFilter(d, "dossiê"), "Dossiê")
    renameFolder(d, "Dossiê", "Novo nome", T2)
    assert.strictEqual(validFolderFilter(d, "Dossiê"), ALL_FOLDERS)
    assert.strictEqual(validFolderFilter(d, "Novo nome"), "Novo nome")
    assert.strictEqual(validFolderFilter(d, ""), ALL_FOLDERS) // não há ninguém "Sem pasta"
    clearFolder(d, "Novo nome", T3)
    assert.strictEqual(validFolderFilter(d, "Novo nome"), ALL_FOLDERS)
    assert.strictEqual(validFolderFilter(d, ""), "")
    assert.strictEqual(validFolderFilter(d, ALL_FOLDERS), ALL_FOLDERS)
  })
})
