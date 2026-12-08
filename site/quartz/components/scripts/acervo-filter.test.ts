import test, { describe } from "node:test"
import assert from "node:assert"
import {
  EMPTY_FILTER,
  FilterState,
  IndexPayload,
  applyFilter,
  buildCounts,
  buildEntries,
  chipsText,
  countActive,
  countForSlug,
  describeChips,
  folderKey,
  isNormSlug,
  listAnos,
  listAreas,
  listAssuntos,
  listTemas,
  normalizeSlug,
  normalizeState,
  sanitizeState,
  slugifyTag,
  temClassificacaoTematica,
  toggleAcervo,
  toggleSituacao,
} from "./acervo-filter"

// Dados 100% sintéticos (não são normas reais)
const payload: IndexPayload = {
  items: [
    { slug: "resolucoes/2024/res-0001", colecao: "gpgj", status: "vigente", area: "Área A", tema: "Tema A1", assunto: "Assunto X", ano: 2024, data_publicacao: "2024-05-10", titulo: "Res. Teste 1", ementa: "Ementa um" },
    { slug: "resolucoes/2025/res-0002", colecao: "gpgj", status: "alterada", area: "Área A", tema: "Tema A2 · Órgãos em 1º Grau", assunto: "Assunto Y; Assunto Z", ano: 2025, data_publicacao: "2025-01-02", titulo: "Res. Teste 2" },
    { slug: "conjuntas/2023/conj-0003", colecao: "conjuntas", status: "revogada", area: "Área B", tema: "Planejamento, Governança, Eficiência e Modernização Institucionais", assunto: "", ano: 2023, data_publicacao: "2023-07-01", titulo: "Conj. Teste 3" },
    { slug: "cnmp/2025/cnmp-res-0004-2025", colecao: "cnmp", status: "exaurida", area: "Resoluções", tema: "", ano: 2025, data_publicacao: "2025-03-03", titulo: "CNMP Teste 4" },
    { slug: "cnmp/2022/cnmp-conj-0006-2022", colecao: "cnmp", status: "vigente", area: "Resoluções Conjuntas", tema: "Tema Falso", assunto: "Assunto Falso", ano: 2022, data_publicacao: "2022-02-02", titulo: "CNMP Conj. Teste 6" },
    { slug: "resolucoes/1990/res-0005", colecao: "gpgj", status: "vigente", area: "", tema: "", ano: 1990, titulo: "Res. sem área" },
    { slug: "x/ignorado", colecao: "outra", status: "vigente", titulo: "Coleção desconhecida" },
  ],
  referencias: [{ slug: "referencia-base/ref-lei-teste", titulo: "Lei de Teste", ano: 2000, ementa: "Lei fictícia" }],
}

const entries = buildEntries(payload)
const st = (p: Partial<FilterState>): FilterState => ({ ...EMPTY_FILTER, situacoes: [], acervos: [], ...p })
const slugs = (s: FilterState) => applyFilter(entries, s).map((e) => e.slug)
const REF = "referencia-base/ref-lei-teste"

describe("acervo-filter", () => {
  test("normaliza itens + referências, temas/assuntos múltiplos e apelido de tema", () => {
    assert.strictEqual(entries.length, 7)
    const e2 = entries.find((e) => e.slug === "resolucoes/2025/res-0002")!
    assert.deepStrictEqual(e2.temas, ["Tema A2", "Órgãos em 1º Grau"])
    assert.deepStrictEqual(e2.assuntos, ["Assunto Y", "Assunto Z"])
    const e3 = entries.find((e) => e.slug === "conjuntas/2023/conj-0003")!
    assert.deepStrictEqual(e3.temas, ["Planejamento, Governança e Modernização Institucionais"])
    // Referência Base é vigente por definição
    assert.strictEqual(entries.find((e) => e.acervo === "referencia")!.status, "vigente")
    // CNMP: o campo `area` traz o tipo do ato, não uma área temática
    const cn = entries.find((e) => e.slug === "cnmp/2022/cnmp-conj-0006-2022")!
    assert.deepStrictEqual([cn.area, cn.temas, cn.assuntos], ["", [], []])
  })

  test("ordena do mais recente ao mais antigo", () => {
    assert.deepStrictEqual(entries.slice(0, 3).map((e) => e.slug), [
      "cnmp/2025/cnmp-res-0004-2025",
      "resolucoes/2025/res-0002",
      "resolucoes/2024/res-0001",
    ])
  })

  test("Área temática sem 'Resoluções' / 'Resoluções Conjuntas' do CNMP", () => {
    assert.deepStrictEqual(listAreas(entries), ["Área A", "Área B"])
    assert.deepStrictEqual(listAreas(entries, ["cnmp"]), [])
    assert.deepStrictEqual(listAreas(entries, ["cnmp", "referencia"]), [])
    assert.ok(!listTemas(entries).includes("Tema Falso"))
    assert.ok(!listAssuntos(entries).includes("Assunto Falso"))
  })

  test("cascata Acervos → Área → Tema → Assunto → Ano", () => {
    assert.deepStrictEqual(listAreas(entries, ["gpgj"]), ["Área A"])
    assert.deepStrictEqual(listAreas(entries, ["gpgj", "conjuntas"]), ["Área A", "Área B"])
    assert.deepStrictEqual(listTemas(entries, ["gpgj"], "Área A"), ["Órgãos em 1º Grau", "Tema A1", "Tema A2"])
    assert.deepStrictEqual(listAssuntos(entries, ["gpgj"], "Área A"), ["Assunto X", "Assunto Y", "Assunto Z"])
    assert.deepStrictEqual(listAssuntos(entries, ["gpgj"], "Área A", "Tema A2"), ["Assunto Y", "Assunto Z"])
    assert.deepStrictEqual(listAnos(entries, ["gpgj"], "Área A", "", "Assunto X"), [2024])
    assert.deepStrictEqual(listAnos(entries, ["gpgj"], "Área A", "Tema A2", "Assunto Z"), [2025])
    assert.deepStrictEqual(listAnos(entries, ["referencia"]), [2000])
  })

  test("limpeza automática da cascata", () => {
    // Trocar o tema derruba o assunto que não existe nele (e o ano que sobrar fora)
    const t = normalizeState(st({ acervos: ["gpgj"], area: "Área A", tema: "Tema A1", assunto: "Assunto Z", ano: "2025" }), entries)
    assert.deepStrictEqual(t, st({ acervos: ["gpgj"], area: "Área A", tema: "Tema A1" }))
    // Trocar a área derruba tema e assunto
    const a = normalizeState(st({ acervos: ["gpgj", "conjuntas"], area: "Área B", tema: "Tema A2", assunto: "Assunto Y" }), entries)
    assert.deepStrictEqual(a, st({ acervos: ["gpgj", "conjuntas"], area: "Área B" }))
    // Combinação válida fica como está
    const ok = st({ acervos: ["gpgj"], area: "Área A", tema: "Tema A2", assunto: "Assunto Y", ano: "2025" })
    assert.deepStrictEqual(normalizeState(ok, entries), ok)
  })

  test("só CNMP e/ou Referência Base: sem classificação temática", () => {
    assert.ok(temClassificacaoTematica([]))
    assert.ok(temClassificacaoTematica(["cnmp", "conjuntas"]))
    assert.ok(!temClassificacaoTematica(["cnmp", "referencia"]))
    const s = normalizeState(st({ acervos: ["cnmp", "referencia"], situacoes: ["vigente"], area: "Área A", tema: "Tema A1", assunto: "Assunto X" }), entries)
    assert.deepStrictEqual(s, st({ acervos: ["cnmp", "referencia"], situacoes: ["vigente"] }))
  })

  test("acervos multi-seleção em OU", () => {
    assert.strictEqual(slugs(st({})).length, entries.length)
    assert.deepStrictEqual(slugs(st({ acervos: ["gpgj", "conjuntas"] })), [
      "resolucoes/2025/res-0002",
      "resolucoes/2024/res-0001",
      "conjuntas/2023/conj-0003",
      "resolucoes/1990/res-0005",
    ])
    assert.deepStrictEqual(slugs(st({ acervos: ["gpgj", "referencia"], situacoes: ["vigente"] })), [
      "resolucoes/2024/res-0001",
      REF,
      "resolucoes/1990/res-0005",
    ])
    let s = st({})
    for (const a of ["gpgj", "conjuntas", "cnmp", "referencia"] as const) s = toggleAcervo(s, a)
    assert.deepStrictEqual(s.acervos, [])
    assert.deepStrictEqual(toggleAcervo(toggleAcervo(st({}), "cnmp"), "gpgj").acervos, ["gpgj", "cnmp"])
  })

  test("Referência Base vigente: entra com Vigentes, sai com Revogadas ou com área", () => {
    assert.ok(slugs(st({ situacoes: ["vigente"] })).includes(REF))
    assert.ok(slugs(st({ situacoes: ["vigente", "alterada"] })).includes(REF))
    assert.ok(!slugs(st({ situacoes: ["revogada"] })).includes(REF))
    assert.ok(!slugs(st({ situacoes: ["alterada", "exaurida"] })).includes(REF))
    assert.ok(!slugs(st({ area: "Área A" })).includes(REF))
    assert.ok(!slugs(st({ assunto: "Assunto X" })).includes("cnmp/2022/cnmp-conj-0006-2022"))
    assert.deepStrictEqual(slugs(st({ acervos: ["referencia"], situacoes: ["vigente"] })), [REF])
  })

  test("filtro por tema múltiplo e por assunto", () => {
    assert.deepStrictEqual(slugs(st({ tema: "Órgãos em 1º Grau" })), ["resolucoes/2025/res-0002"])
    assert.deepStrictEqual(slugs(st({ assunto: "Assunto Z" })), ["resolucoes/2025/res-0002"])
    assert.deepStrictEqual(slugs(st({ situacoes: ["vigente"], assunto: "Assunto Z" })), [])
  })

  test("marcar as 4 situações equivale a Todas", () => {
    let s = st({})
    for (const x of ["vigente", "alterada", "exaurida", "revogada"] as const) s = toggleSituacao(s, x)
    assert.deepStrictEqual(s.situacoes, [])
  })

  test("badge por grupo, um chip por acervo e estado salvo saneado", () => {
    const s = st({ situacoes: ["vigente"], acervos: ["gpgj", "conjuntas"], area: "Área A", tema: "Tema A2", assunto: "Assunto Y", ano: "2025" })
    assert.strictEqual(countActive(s), 6)
    assert.strictEqual(chipsText(s), "Vigentes · GPGJ · Conjuntas GPGJ/CGMP · Área A · Tema A2 · Assunto Y · 2025")
    const chips = describeChips(s)
    assert.deepStrictEqual(chips.find((c) => c.key === "acervo:gpgj")!.without(s).acervos, ["conjuntas"])
    assert.strictEqual(chips.find((c) => c.key === "tema")!.without(s).assunto, "")
    const semArea = chips.find((c) => c.key === "area")!.without(s)
    assert.deepStrictEqual([semArea.area, semArea.tema, semArea.assunto], ["", "", ""])
    const bad = sanitizeState({ situacoes: ["vigente", "inventada"], acervos: ["gpgj", "hack"], ano: "20x0", area: 5 })
    assert.deepStrictEqual(bad, st({ situacoes: ["vigente"], acervos: ["gpgj"] }))
  })

  test("estado antigo com `acervo` único continua válido", () => {
    assert.deepStrictEqual(sanitizeState({ situacoes: [], acervo: "cnmp", area: "", tema: "", ano: "" }), st({ acervos: ["cnmp"] }))
    assert.deepStrictEqual(sanitizeState({ acervo: "todos", tema: "Tema A1" }), st({ tema: "Tema A1" }))
    assert.deepStrictEqual(sanitizeState({ acervo: "hack" }), st({}))
  })

  test("slugify igual ao slugify_tag do Python", () => {
    assert.strictEqual(slugifyTag("Área Administrativa (Área-Meio)"), "area-administrativa-area-meio")
    assert.strictEqual(slugifyTag("Órgãos de Execução em 1º Grau"), "orgaos-de-execucao-em-1o-grau")
    assert.strictEqual(slugifyTag("Planejamento, Governança e Modernização Institucionais"), "planejamento-governanca-e-modernizacao-institucionais")
  })

  test("normalização de slugs (Explorer, tabelas, tags e índice)", () => {
    assert.strictEqual(normalizeSlug("../../resolucoes/2024/res-0001.html"), "resolucoes/2024/res-0001")
    assert.strictEqual(normalizeSlug("/resolucoes/2024/res-0001"), "resolucoes/2024/res-0001")
    assert.strictEqual(normalizeSlug("./2026/#x"), "2026")
    assert.strictEqual(folderKey("resolucoes/2026/index"), "resolucoes/2026")
    assert.strictEqual(folderKey("areas/area-a/"), "areas/area-a")
    assert.ok(isNormSlug("resolucoes/2024/res-0001"))
    assert.ok(isNormSlug("referencia-base/ref-lei-teste"))
    assert.ok(!isNormSlug("resolucoes/2024/index"))
    assert.ok(!isNormSlug("resolucoes/2024"))
    assert.ok(!isNormSlug("areas/area-a/tema-a1"))
  })

  test("contagens e consulta por slug (Explorer / tabelas / Ctrl+K / IA)", () => {
    const m = applyFilter(entries, st({ acervos: ["gpgj"] }))
    const c = buildCounts(m)
    const ms = new Set(m.map((e) => e.slug))
    const known = new Set(entries.map((e) => e.slug))
    const n = (slug: string) => countForSlug(slug, c, ms, known)
    assert.strictEqual(n("resolucoes/index"), 3)
    assert.strictEqual(n("conjuntas/index"), 0)
    assert.strictEqual(n("resolucoes/2025/index"), 1)
    assert.strictEqual(n("cnmp/2025"), 0)
    assert.strictEqual(n("areas/area-a/index"), 2)
    assert.strictEqual(n("areas/area-b/index"), 0)
    assert.strictEqual(n("areas/area-a/orgaos-em-1o-grau"), 1)
    assert.strictEqual(n("areas/sem-classificacao/geral"), 1)
    assert.strictEqual(n("areas/index"), 3)
    assert.strictEqual(n("resolucoes/2024/res-0001"), 1)
    assert.strictEqual(n("cnmp/2025/cnmp-res-0004-2025"), 0)
    assert.strictEqual(n("resolucoes/2024/res-9999"), null)
    assert.strictEqual(n("indice"), null)
    assert.strictEqual(n("tags/status/vigente"), null)
    // Referência Base contada na raiz quando vigente
    const v = applyFilter(entries, st({ situacoes: ["vigente"] }))
    assert.strictEqual(countForSlug("referencia-base/index", buildCounts(v), new Set(v.map((e) => e.slug)), known), 1)
  })
})
