import test, { describe } from "node:test"
import assert from "node:assert"
import FlexSearch from "flexsearch"
import {
  buildNormIdentity,
  digitRunPattern,
  encodeSearchText,
  matchesNormReference,
  normalizeSearchQuery,
  parseNormReference,
  stripThousandsDots,
  subTokens,
} from "./search-normalize"
import { normalizeForMatch, rankCandidates, RankInput } from "./search-ranking"

// Dados 100% sintéticos (títulos no formato do acervo, conteúdo inventado).

describe("stripThousandsDots", () => {
  test("remove o ponto de milhar", () => {
    assert.strictEqual(stripThousandsDots("2.227"), "2227")
    assert.strictEqual(stripThousandsDots("14.133"), "14133")
    assert.strictEqual(stripThousandsDots("1.000.000"), "1000000")
    assert.strictEqual(stripThousandsDots("Resolução GPGJ nº 2.227/2018"), "Resolução GPGJ nº 2227/2018")
    assert.strictEqual(stripThousandsDots("Lei nº 14.133, de 1º de abril de 2021"), "Lei nº 14133, de 1º de abril de 2021")
  })

  test("não mexe em pontuação normal", () => {
    assert.strictEqual(stripThousandsDots("art. 5. Fim."), "art. 5. Fim.")
    assert.strictEqual(stripThousandsDots("em 10.12.2018"), "em 10.12.2018")
    assert.strictEqual(stripThousandsDots("item 1.2 e 3.45"), "item 1.2 e 3.45")
    assert.strictEqual(stripThousandsDots("versão 2.2270"), "versão 2.2270")
    assert.strictEqual(stripThousandsDots(""), "")
  })
})

describe("encodeSearchText", () => {
  test("token pontuado entra inteiro e em pedaços, sem ponto de milhar", () => {
    assert.deepStrictEqual(encodeSearchText("Resolução GPGJ nº 2.227/2018"), [
      "resolucao",
      "gpgj",
      "nº",
      "2227/2018",
      "2227",
      "2018",
    ])
    assert.deepStrictEqual(encodeSearchText("Decreto-Lei"), ["decreto-lei", "decreto", "lei"])
  })

  test("palavra simples continua um token só; vazio não quebra", () => {
    assert.deepStrictEqual(encodeSearchText("Promotoria de Justiça"), ["promotoria", "de", "justica"])
    assert.deepStrictEqual(encodeSearchText(""), [])
    assert.deepStrictEqual(encodeSearchText("   "), [])
    assert.deepStrictEqual(subTokens("lei"), [])
    assert.deepStrictEqual(subTokens("lei,"), ["lei"])
  })
})

describe("normalizeSearchQuery", () => {
  test("expande res / res conj e tira partículas quando há número", () => {
    assert.strictEqual(normalizeSearchQuery("res 2227"), "resolucao 2227")
    assert.strictEqual(normalizeSearchQuery("res. 2.227"), "resolucao 2227")
    assert.strictEqual(normalizeSearchQuery("res conj 56"), "resolucao conjunta 56")
    assert.strictEqual(normalizeSearchQuery("res.conj 56"), "resolucao conjunta 56")
    assert.strictEqual(normalizeSearchQuery("Res.GPGJ nº 2.227/2018"), "resolucao GPGJ 2227 2018")
    assert.strictEqual(normalizeSearchQuery("resolução 2227 de 2018"), "resolução 2227 2018")
    assert.strictEqual(normalizeSearchQuery("resolução n. 2227"), "resolução 2227")
    assert.strictEqual(normalizeSearchQuery("resolução n° 2227"), "resolução 2227")
  })

  test("demais abreviações com fronteira de palavra", () => {
    assert.strictEqual(normalizeSearchQuery("lc 106"), "lei complementar 106")
    assert.strictEqual(normalizeSearchQuery("dl 220"), "decreto lei 220")
    assert.strictEqual(normalizeSearchQuery("dec. 2479"), "decreto 2479")
    assert.strictEqual(normalizeSearchQuery("cf"), "constituicao federal")
    assert.strictEqual(normalizeSearchQuery("lei 14.133"), "lei 14133")
    // "res" dentro de outra palavra não expande
    assert.strictEqual(normalizeSearchQuery("resolução interesse"), "resolução interesse")
    assert.strictEqual(normalizeSearchQuery("decoro reserva"), "decoro reserva")
  })

  test("sem número, partículas de ligação ficam", () => {
    assert.strictEqual(normalizeSearchQuery("promotoria de justiça"), "promotoria de justiça")
  })

  test("dentro de aspas só cai o ponto de milhar", () => {
    assert.strictEqual(normalizeSearchQuery('"2.227/2018"'), '"2227/2018"')
    assert.strictEqual(normalizeSearchQuery('"2227/2018"'), '"2227/2018"')
    assert.strictEqual(normalizeSearchQuery('"res de conj" res 56'), '"res de conj" resolucao 56')
    assert.strictEqual(normalizeSearchQuery('"promotoria de justiça" dec'), '"promotoria de justiça" decreto')
  })

  test("entradas vazias ou só pontuação", () => {
    assert.strictEqual(normalizeSearchQuery(""), "")
    assert.strictEqual(normalizeSearchQuery("   "), "")
    assert.strictEqual(normalizeSearchQuery('""'), "")
    assert.strictEqual(normalizeSearchQuery("de"), "de")
  })
})

describe("digitRunPattern (destaque tolerante a ponto)", () => {
  const lights = (digits: string, text: string) => new RegExp(digitRunPattern(digits)).exec(text)?.[0]
  test("4+ dígitos aceitam o ponto de milhar", () => {
    assert.strictEqual(lights("2227", "Resolução GPGJ nº 2.227/2018"), "2.227")
    assert.strictEqual(lights("2227", "nº 2227/2018"), "2227")
    assert.strictEqual(lights("14133", "Lei nº 14.133, de 2021"), "14.133")
    assert.strictEqual(lights("1000000", "R$ 1.000.000,00"), "1.000.000")
  })
  test("até 3 dígitos ficam como estão", () => {
    assert.strictEqual(digitRunPattern("56"), "56")
    assert.strictEqual(digitRunPattern("174"), "174")
  })
})

describe("referência a número de norma", () => {
  const ref = (q: string) => parseNormReference(normalizeSearchQuery(q))

  test("reconhece número, ano e coleção", () => {
    assert.deepStrictEqual(ref("2227"), { number: "2227", year: undefined, conjunta: false, cnmp: false, mprj: false })
    assert.deepStrictEqual(ref("2.227"), ref("2227"))
    assert.deepStrictEqual(ref("res 2227"), ref("2227"))
    assert.strictEqual(ref("resolução 2227 de 2018")?.year, "2018")
    assert.strictEqual(ref('"2227/2018"')?.year, "2018")
    assert.strictEqual(ref("res conj 56")?.conjunta, true)
    assert.strictEqual(ref("res cnmp 174/2017")?.cnmp, true)
    assert.strictEqual(ref("res gpgj 2227")?.mprj, true)
  })

  test("consulta que não é referência a norma não promove ninguém", () => {
    assert.strictEqual(ref("prazo de 30 dias"), null)
    assert.strictEqual(ref("lei 14133"), null)
    assert.strictEqual(ref("lc 106"), null)
    assert.strictEqual(ref("resolução"), null)
    assert.strictEqual(ref("2227 30 2018"), null)
    assert.strictEqual(ref(""), null)
  })

  test("identidade pelo título e pelo endereço", () => {
    assert.deepStrictEqual(buildNormIdentity("resolucoes/2018/res-2227", "Resolução GPGJ nº 2.227/2018"), {
      number: "2227",
      year: "2018",
      conjunta: false,
      cnmp: false,
    })
    assert.deepStrictEqual(
      buildNormIdentity("conjuntas/2025/conj-0056", "Resolução Conjunta GPGJ/CGMP nº 56/2025"),
      { number: "56", year: "2025", conjunta: true, cnmp: false },
    )
    assert.deepStrictEqual(buildNormIdentity("cnmp/2017/cnmp-res-0174-2017", "Resolução CNMP nº 174/2017"), {
      number: "174",
      year: "2017",
      conjunta: false,
      cnmp: true,
    })
    // sem título útil, cai no endereço
    assert.strictEqual(buildNormIdentity("cnmp/2009/cnmp-conj-0001-2009", undefined)?.number, "1")
    // índices de ano, pastas e outras páginas não são normas
    assert.strictEqual(buildNormIdentity("resolucoes/2018/index", "Resoluções de 2018"), null)
    assert.strictEqual(buildNormIdentity("resolucoes/2018", "Resoluções de 2018"), null)
    assert.strictEqual(buildNormIdentity("referencia-base/ref-lei-14133-2021", "Lei nº 14.133"), null)
  })

  test("casamento respeita ano e coleção", () => {
    const gpgj = buildNormIdentity("resolucoes/2018/res-0056", "Resolução GPGJ nº 56/1990")!
    const conj = buildNormIdentity("conjuntas/2025/conj-0056", "Resolução Conjunta GPGJ/CGMP nº 56/2025")!
    const cnmp = buildNormIdentity("cnmp/2010/cnmp-res-0056-2010", "Resolução CNMP nº 56/2010")!
    assert.deepStrictEqual([gpgj, conj, cnmp].map((i) => matchesNormReference(i, ref("res 56")!)), [true, true, true])
    assert.deepStrictEqual([gpgj, conj, cnmp].map((i) => matchesNormReference(i, ref("res conj 56")!)), [false, true, false])
    assert.deepStrictEqual([gpgj, conj, cnmp].map((i) => matchesNormReference(i, ref("res cnmp 56")!)), [false, false, true])
    assert.deepStrictEqual([gpgj, conj, cnmp].map((i) => matchesNormReference(i, ref("res 56/2025")!)), [false, true, false])
    assert.deepStrictEqual([gpgj, conj, cnmp].map((i) => matchesNormReference(i, ref("res gpgj 56")!)), [true, true, false])
  })
})

describe("busca de ponta a ponta com FlexSearch (acervo sintético)", () => {
  const docs = [
    { slug: "resolucoes/2018/res-2227", title: "Resolução GPGJ nº 2.227/2018", content: "Dispõe sobre tema fictício A." },
    {
      slug: "resolucoes/2020/res-2300",
      title: "Resolução GPGJ nº 2.300/2020",
      content: "Altera a Resolução GPGJ nº 2.227/2018 e cita a Resolução GPGJ nº 2.227/2018 de novo, 2.227.",
    },
    { slug: "conjuntas/2025/conj-0056", title: "Resolução Conjunta GPGJ/CGMP nº 56/2025", content: "Tema fictício B." },
    { slug: "resolucoes/1990/res-0056", title: "Resolução GPGJ nº 56/1990", content: "Tema fictício C." },
    {
      slug: "referencia-base/ref-lei-14133-2021",
      title: "Nova Lei de Licitações — Lei nº 14.133, de 1º de abril de 2021",
      content: "Art. 1º Texto fictício.",
    },
  ]
  const index = new FlexSearch.Document<any>({
    encode: encodeSearchText,
    document: {
      id: "id",
      index: [
        { field: "title", tokenize: "forward" },
        { field: "content", tokenize: "forward" },
      ],
    },
  })
  docs.forEach((d, id) => index.add(id, { id, ...d }))

  const search = (raw: string): string[] => {
    const q = normalizeSearchQuery(raw)
    const res = index.search({ query: q.replace(/"/g, " "), limit: 50, index: ["title", "content"] })
    const titleIds = new Set<number>((res.find((r) => r.field === "title")?.result ?? []) as number[])
    const ids = new Set<number>([...titleIds, ...((res.find((r) => r.field === "content")?.result ?? []) as number[])])
    const ref = parseNormReference(q)
    const normMatches = new Set<number>()
    docs.forEach((d, id) => {
      const identity = buildNormIdentity(d.slug, d.title)
      if (ref && identity && matchesNormReference(identity, ref)) {
        normMatches.add(id)
        ids.add(id)
      }
    })
    const inputs: RankInput[] = [...ids].map((id) => ({ id, slug: docs[id].slug, item: docs[id], inTitle: titleIds.has(id) }))
    return rankCandidates(inputs, q, true, new Map(), normMatches).ranked.map((r) => docs[r.id].slug)
  }

  for (const q of ["2227", "2.227", "res 2227", "res. 2.227/2018", "resolução 2227 de 2018", "res.gpgj 2227"]) {
    test(`"${q}" traz a norma no topo, acima de quem só a cita`, () => {
      const found = search(q)
      assert.strictEqual(found[0], "resolucoes/2018/res-2227")
      assert.ok(found.includes("resolucoes/2020/res-2300"))
    })
  }

  test('"res conj 56" traz a conjunta, não a GPGJ de mesmo número', () => {
    assert.strictEqual(search("res conj 56")[0], "conjuntas/2025/conj-0056")
  })

  test('"lei 14133" e "14.133" acham a lei com ponto no título', () => {
    assert.ok(search("lei 14133").includes("referencia-base/ref-lei-14133-2021"))
    assert.ok(search("14.133").includes("referencia-base/ref-lei-14133-2021"))
  })

  test("frase exata entre aspas casa com e sem ponto", () => {
    const title = normalizeForMatch("Resolução GPGJ nº 2.227/2018")
    assert.ok(title.includes(normalizeForMatch("2227/2018")))
    assert.ok(title.includes(normalizeForMatch("2.227/2018")))
  })

  test("número inexistente não promove nada", () => {
    assert.deepStrictEqual(search("res 9999"), [])
  })
})
