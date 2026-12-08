import test, { describe } from "node:test"
import assert from "node:assert"
import {
  EMPTY_FILTER,
  IndexPayload,
  PAGE_SIZE,
  applyFilter,
  buildEntries,
  countActive,
  entryHref,
  listAnos,
  listAreas,
  listTemas,
  sanitizeState,
  toggleSituacao,
  withArea,
} from "./acervo-filter"

// Dados 100% sintéticos (não são normas reais)
const payload: IndexPayload = {
  items: [
    { slug: "resolucoes/2024/res-0001", colecao: "gpgj", status: "vigente", area: "Área A", tema: "Tema A1", ano: 2024, data_publicacao: "2024-05-10", titulo: "Res. Teste 1", ementa: "Ementa um" },
    { slug: "resolucoes/2025/res-0002", colecao: "gpgj", status: "alterada", area: "Área A", tema: "Tema A2", ano: 2025, data_publicacao: "2025-01-02", titulo: "Res. Teste 2", ementa: "Ementa dois" },
    { slug: "conjuntas/2023/conj-0003", colecao: "conjuntas", status: "revogada", area: "Área B", tema: "Tema B1", ano: 2023, data_publicacao: "2023-07-01", titulo: "Conj. Teste 3" },
    { slug: "cnmp/2025/cnmp-res-0004-2025", colecao: "cnmp", status: "exaurida", area: "", tema: "", ano: 2025, data_publicacao: "2025-03-03", titulo: "CNMP Teste 4" },
    { slug: "x/ignorado", colecao: "outra", status: "vigente", titulo: "Coleção desconhecida" },
  ],
  referencias: [{ slug: "referencia-base/ref-lei-teste", titulo: "Lei de Teste", ano: 2000, ementa: "Lei fictícia" }],
}

const entries = buildEntries(payload)

describe("acervo-filter", () => {
  test("normaliza itens + referências e ignora coleção desconhecida", () => {
    assert.strictEqual(entries.length, 5)
    const ref = entries.find((e) => e.acervo === "referencia")!
    assert.strictEqual(ref.status, null)
  })

  test("ordena do mais recente ao mais antigo", () => {
    assert.deepStrictEqual(
      entries.map((e) => e.slug),
      [
        "cnmp/2025/cnmp-res-0004-2025",
        "resolucoes/2025/res-0002",
        "resolucoes/2024/res-0001",
        "conjuntas/2023/conj-0003",
        "referencia-base/ref-lei-teste",
      ],
    )
  })

  test("listas de Área, Tema (cascata) e Ano", () => {
    assert.deepStrictEqual(listAreas(entries), ["Área A", "Área B"])
    assert.deepStrictEqual(listTemas(entries, "Área A"), ["Tema A1", "Tema A2"])
    assert.deepStrictEqual(listTemas(entries, ""), ["Tema A1", "Tema A2", "Tema B1"])
    assert.deepStrictEqual(listAnos(entries), [2025, 2024, 2023, 2000])
  })

  test("trocar de Área zera Tema que não pertence a ela", () => {
    const s1 = { ...EMPTY_FILTER, area: "Área A", tema: "Tema A2" }
    assert.strictEqual(withArea(s1, entries, "Área B").tema, "")
    assert.strictEqual(withArea(s1, entries, "Área A").tema, "Tema A2")
  })

  test("filtros combinados", () => {
    const vigAlt = { ...EMPTY_FILTER, situacoes: ["vigente", "alterada"] as const }
    const r1 = applyFilter(entries, { ...vigAlt, situacoes: [...vigAlt.situacoes] })
    assert.deepStrictEqual(r1.map((e) => e.slug), ["resolucoes/2025/res-0002", "resolucoes/2024/res-0001"])
    const r2 = applyFilter(entries, { ...EMPTY_FILTER, acervo: "gpgj", ano: "2024" })
    assert.deepStrictEqual(r2.map((e) => e.slug), ["resolucoes/2024/res-0001"])
    const r3 = applyFilter(entries, { ...EMPTY_FILTER, acervo: "referencia" })
    assert.strictEqual(r3.length, 1)
  })

  test("Referências saem quando há filtro de situação/área/tema", () => {
    const r = applyFilter(entries, { ...EMPTY_FILTER, situacoes: ["vigente"] })
    assert.ok(r.every((e) => e.acervo !== "referencia"))
    const r2 = applyFilter(entries, { ...EMPTY_FILTER, acervo: "referencia", area: "Área A" })
    assert.strictEqual(r2.length, 0)
  })

  test("marcar as 4 situações equivale a Todas", () => {
    let s = { ...EMPTY_FILTER }
    for (const x of ["vigente", "alterada", "exaurida", "revogada"] as const) s = toggleSituacao(s, x)
    assert.deepStrictEqual(s.situacoes, [])
    assert.deepStrictEqual(toggleSituacao(toggleSituacao(s, "vigente"), "vigente").situacoes, [])
  })

  test("contagem do badge e estado salvo saneado", () => {
    assert.strictEqual(countActive(EMPTY_FILTER), 0)
    assert.strictEqual(countActive({ situacoes: ["vigente"], acervo: "cnmp", area: "x", tema: "", ano: "2020" }), 4)
    const bad = sanitizeState({ situacoes: ["vigente", "inventada"], acervo: "hack", ano: "20x0", area: 5 })
    assert.deepStrictEqual(bad, { situacoes: ["vigente"], acervo: "todos", area: "", tema: "", ano: "" })
    assert.deepStrictEqual(sanitizeState(null), EMPTY_FILTER)
  })

  test("links com prettyLinks: false a partir da raiz e de páginas profundas", () => {
    assert.strictEqual(entryHref(".", "resolucoes/2024/res-0001"), "./resolucoes/2024/res-0001.html")
    assert.strictEqual(entryHref("../..", "cnmp/2025/x"), "../../cnmp/2025/x.html")
    assert.strictEqual(entryHref("../../", "/areas/y/"), "../../areas/y.html")
    const fromDeep = new URL(entryHref("../..", "resolucoes/2024/res-0001"), "https://exemplo.test/site/areas/tema/index.html")
    assert.strictEqual(fromDeep.pathname, "/site/resolucoes/2024/res-0001.html")
  })

  test("paginação de 50", () => {
    assert.strictEqual(PAGE_SIZE, 50)
  })
})
