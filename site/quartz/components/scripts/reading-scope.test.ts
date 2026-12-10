import test, { describe } from "node:test"
import assert from "node:assert"
import { isReadingSlug, isReferenceSlug } from "./reading-scope"

describe("isReadingSlug", () => {
  test("ativa em normas das 3 coleções e em leis da Legislação Estruturante", () => {
    assert.ok(isReadingSlug("resolucoes/2026/res-gpgj-2814-2026"))
    assert.ok(isReadingSlug("conjuntas/2019/res-conjunta-0001-2019"))
    assert.ok(isReadingSlug("cnmp/2024/cnmp-res-0293-2024"))
    assert.ok(isReadingSlug("referencia-base/ref-cf-1988"))
    assert.ok(isReadingSlug("/resolucoes/2026/res-gpgj-2814-2026/"))
  })

  test("não ativa em índices anuais nem em raízes de coleção", () => {
    for (const slug of [
      "resolucoes",
      "resolucoes/index",
      "resolucoes/2026",
      "resolucoes/2026/index",
      "conjuntas/2019",
      "conjuntas/index",
      "cnmp/2024",
      "cnmp/2024/index",
      "referencia-base",
      "referencia-base/index",
    ]) {
      assert.strictEqual(isReadingSlug(slug), false, slug)
    }
  })

  test("não ativa na Home, Áreas/Temas, Tags, Índice nem em lixo", () => {
    for (const slug of [
      "",
      "index",
      "indice",
      "404",
      "areas",
      "areas/criminal",
      "areas/criminal/tema-exemplo",
      "tags/exemplo",
      "resolucoes/2026/sub/pasta",
      "outra/2026/res-1",
      "referencia-base/outra-coisa",
    ]) {
      assert.strictEqual(isReadingSlug(slug), false, slug)
    }
    assert.strictEqual(isReadingSlug(null), false)
    assert.strictEqual(isReadingSlug(undefined), false)
  })

  test("isReferenceSlug distingue lei de resolução", () => {
    assert.ok(isReferenceSlug("referencia-base/ref-lei-8625-1993"))
    assert.strictEqual(isReferenceSlug("resolucoes/2026/res-gpgj-2814-2026"), false)
  })
})
