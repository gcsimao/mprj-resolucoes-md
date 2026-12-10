import test, { describe } from "node:test"
import assert from "node:assert"
import { abbreviateNormTitle, explorerLabel } from "./explorer-label"

describe("abbreviateNormTitle", () => {
  test("resoluções do MPRJ e do CNMP, sem nº", () => {
    assert.strictEqual(abbreviateNormTitle("Resolução GPGJ nº 2.814/2026"), "Res. 2.814/2026")
    assert.strictEqual(abbreviateNormTitle("Resolução Conjunta GPGJ/CGMP nº 56/2025"), "Res. Conj. 56/2025")
    assert.strictEqual(abbreviateNormTitle("Resolução Conjunta GPGJ/CGMP/OUV nº 3/2019"), "Res. Conj. 3/2019")
    assert.strictEqual(abbreviateNormTitle("Resolução CNMP nº 174/2017"), "Res. CNMP 174/2017")
    assert.strictEqual(abbreviateNormTitle("Resolução Conjunta CNMP nº 1/2009"), "Res. Conj. CNMP 1/2009")
    assert.strictEqual(abbreviateNormTitle("Resolução Conjunta CNJ/CNMP nº 2/2011"), "Res. Conj. CNMP 2/2011")
  })

  test("demais atos do CNMP", () => {
    assert.strictEqual(abbreviateNormTitle("Recomendação CNMP nº 54/2017"), "Recom. CNMP 54/2017")
    assert.strictEqual(abbreviateNormTitle("Enunciado CNMP nº 6/2009"), "Enunc. CNMP 6/2009")
    assert.strictEqual(abbreviateNormTitle("Emenda Regimental CNMP nº 12/2016"), "Emenda Reg. CNMP 12/2016")
  })

  test("o que não é norma numerada fica intacto", () => {
    for (const title of [
      "Resoluções por Área e Tema",
      "Resoluções de 2026",
      "Resoluções Conjuntas MPRJ",
      "Atos do CNMP de 2017",
      "2026",
      "Recursos Humanos",
      "LOMPRJ — Lei Complementar Estadual nº 106, de 3 de janeiro de 2003",
      "Nova Lei de Licitações — Lei nº 14.133, de 1º de abril de 2021",
      "cnmp-res-id-20",
      "Ato Desconhecido XYZ nº 5/2020",
      "",
    ]) {
      assert.strictEqual(abbreviateNormTitle(title), title)
    }
  })
})

describe("explorerLabel", () => {
  test("norma: rótulo curto e título completo no tooltip", () => {
    assert.deepStrictEqual(explorerLabel("resolucoes/2026/res-2814", "Resolução GPGJ nº 2.814/2026"), {
      label: "Res. 2.814/2026",
      tooltip: "Resolução GPGJ nº 2.814/2026",
    })
    assert.deepStrictEqual(explorerLabel("cnmp/2017/cnmp-res-0174-2017", "Resolução CNMP nº 174/2017"), {
      label: "Res. CNMP 174/2017",
      tooltip: "Resolução CNMP nº 174/2017",
    })
  })

  test("fora das coleções de normas, nada muda e não há tooltip", () => {
    assert.deepStrictEqual(
      explorerLabel("referencia-base/ref-lei-14133-2021", "Nova Lei de Licitações — Lei nº 14.133, de 1º de abril de 2021"),
      { label: "Nova Lei de Licitações — Lei nº 14.133, de 1º de abril de 2021", tooltip: null },
    )
    assert.deepStrictEqual(explorerLabel("areas/area-x/recursos-humanos", "Recursos Humanos"), {
      label: "Recursos Humanos",
      tooltip: null,
    })
    // mesmo com título de norma, página fora das coleções não é abreviada
    assert.deepStrictEqual(explorerLabel("indice", "Resolução GPGJ nº 1/2000"), {
      label: "Resolução GPGJ nº 1/2000",
      tooltip: null,
    })
    // título sem padrão dentro da coleção: intacto e sem tooltip
    assert.deepStrictEqual(explorerLabel("cnmp/2008/cnmp-res-id-20", "cnmp-res-id-20"), {
      label: "cnmp-res-id-20",
      tooltip: null,
    })
  })
})
