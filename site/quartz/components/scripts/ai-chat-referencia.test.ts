import test, { describe } from "node:test"
import assert from "node:assert"
import { buildRefTerms } from "./ai-chat-ref-search"
import {
  type AiRefDiploma,
  extractArticle,
  fixRefLinksInMarkdown,
  focusText,
  parseRefHtml,
  pickRankedArticles,
  rankArticles,
  resolveRefSlug,
  splitArticles,
} from "./ai-chat-referencia"

// Página sintética no formato da wiki (âncoras mgp-ref-art-anchor, texto revogado em <del>).
const anchor = (id: string) => `<span id="${id}" class="mgp-ref-art-anchor"></span>`
const filler = (n: number) =>
  Array.from({ length: n }, (_, i) => `<p>${anchor(`art-${i + 1}`)}Art. ${i + 1}º Disposição geral número ${i + 1} sobre organização administrativa interna.</p>`).join("")
const HTML =
  "<html><body><article>" +
  "<h2>Título I — Disposições gerais</h2>" +
  filler(9) +
  "<h2>Título II — Dos órgãos de execução</h2>" +
  "<h3>Capítulo IV — Das funções</h3>" +
  `<p>${anchor("art-35")}Art. 35 - No exercício de suas funções, cabe ao Ministério Público:</p>` +
  "<p>I - instaurar procedimentos administrativos;</p>" +
  "<p>II - requisitar informações e documentos a entidades privadas;</p>" +
  "<p><del>III - inciso revogado que falava de requisição antiga;</del></p>" +
  `<p>${anchor("art-36")}Art. 36 - <del>Texto antigo revogado.</del> Compete ao órgão expedir notificações.</p>` +
  `<p>${anchor("adct-art-2")}Art. 2º Plebiscito sobre a forma de governo.</p>` +
  "</article></body></html>"

describe("parseRefHtml", () => {
  test("separa texto vigente (sem <del>) do texto completo da página", () => {
    const blocks = parseRefHtml(HTML)
    const revoked = blocks.find((b) => b.raw.includes("inciso revogado"))
    assert.ok(revoked)
    assert.strictEqual(revoked.text, "")
    const art36 = blocks.find((b) => b.anchors.includes("art-36"))!
    assert.ok(!art36.text.includes("Texto antigo"))
    assert.ok(art36.raw.includes("Texto antigo"))
  })
})

describe("splitArticles", () => {
  test("fatia por âncora, guarda o heading pai e ignora o revogado", () => {
    const arts = splitArticles(parseRefHtml(HTML))
    const a35 = arts.find((a) => a.anchor === "art-35")!
    assert.strictEqual(a35.sec, "Título II — Dos órgãos de execução > Capítulo IV — Das funções")
    assert.ok(a35.text.includes("requisitar informações"))
    assert.ok(!a35.text.includes("inciso revogado"))
    assert.ok(arts.some((a) => a.anchor === "adct-art-2"))
  })
})

describe("rankArticles", () => {
  test("sem artigo na pergunta, escolhe o art. 35 em vez de cortar no Art. 1º", () => {
    const blocks = parseRefHtml(HTML)
    const terms = buildRefTerms("qual artigo autoriza requisitar documentos?")
    const ranked = rankArticles(blocks, terms)
    assert.strictEqual(ranked[0].anchor, "art-35")
    const chosen = pickRankedArticles(ranked, 3000, { terms })
    assert.ok(chosen.every((a) => !/^art-[1-9]$/.test(a.anchor)), "nada dos arts. 1º a 9º")
  })
  test("pergunta sem termos úteis devolve vazio (cai no texto do início)", () => {
    assert.deepStrictEqual(rankArticles(parseRefHtml(HTML), buildRefTerms("resuma")), [])
  })
})

describe("extractArticle", () => {
  test("pedido explícito mantém a redação completa; vigenteOnly tira o tachado", () => {
    const blocks = parseRefHtml(HTML)
    assert.ok(extractArticle(blocks, "art-35", 5000).includes("inciso revogado"))
    assert.ok(!extractArticle(blocks, "art-35", 5000, { vigenteOnly: true }).includes("inciso revogado"))
  })
})

describe("focusText", () => {
  test("artigo longo fica com o caput e os incisos que casam", () => {
    const text = ["Art. 5º caput", ...Array.from({ length: 30 }, (_, i) => `${i} - inciso sobre outro assunto qualquer`), "XL - requisitar documentos"].join("\n")
    const out = focusText(text, buildRefTerms("requisitar documentos"), 300)
    assert.ok(out.startsWith("Art. 5º caput"))
    assert.ok(out.includes("XL - requisitar documentos"))
    assert.ok(out.includes("[…]"))
  })
})

describe("resolveRefSlug (conferidor de links)", () => {
  const refs = [
    { id: "ref-lc-rj-106-2003", slug: "referencia-base/ref-lc-rj-106-2003", numero: "106", ano: 2003 },
    { id: "ref-lei-8625-1993", slug: "referencia-base/ref-lei-8625-1993", numero: "8.625", ano: 1993 },
    { id: "ref-cf-1988", slug: "referencia-base/ref-cf-1988", numero: "", ano: 1988 },
  ] as unknown as AiRefDiploma[]
  test("corrige o slug quase certo e mantém o existente", () => {
    assert.strictEqual(resolveRefSlug("referencia-base/ref-lc-106-2003", refs), "referencia-base/ref-lc-rj-106-2003")
    assert.strictEqual(resolveRefSlug("referencia-base/ref-lei-8625-1993", refs), "referencia-base/ref-lei-8625-1993")
    assert.strictEqual(resolveRefSlug("referencia-base/index", refs), "referencia-base/index")
  })
  test("corrige os links no texto da resposta antes de gravar", () => {
    const md =
      "Veja [art. 35](referencia-base/ref-lc-106-2003.html#art-35), [CF](referencia-base/ref-cf-1988.html#art-129), " +
      "[Lei X](referencia-base/ref-lei-1234-2020.html) e [Res.](resolucoes/2026/res-2813.html)."
    assert.strictEqual(
      fixRefLinksInMarkdown(md, refs),
      "Veja [art. 35](referencia-base/ref-lc-rj-106-2003.html#art-35), [CF](referencia-base/ref-cf-1988.html#art-129), " +
        "Lei X e [Res.](resolucoes/2026/res-2813.html).",
    )
  })
  test("resposta longa e realista: nada se perde depois dos links (acentos, parênteses, âncora ADCT)", () => {
    const paragrafo =
      "Sim. A prerrogativa de requisição está no [art. 129, VI, da CF/88](referencia-base/ref-cf-1988.html#art-129) " +
      "(competência institucional), no [art. 35 da LC nº 106/2003 (LOMPRJ)](../referencia-base/ref-lc-106-2003.html#art-35) " +
      "e no [art. 26, I, \"b\", da Lei nº 8.625/1993](./referencia-base/ref-lei-8625-1993#art-26); veja também o " +
      "[ADCT, art. 29](referencia-base/ref-cf-1988.html#adct-art-29). Na prática institucional, esse poder é exercido por ofício.\n\n"
    const md = paragrafo.repeat(40) + "**Modelo de ofício:** [Nome do órgão], prazo de 10 (dez) dias úteis — fim."
    const out = fixRefLinksInMarkdown(md, refs)
    assert.ok(out.endsWith("prazo de 10 (dez) dias úteis — fim."))
    assert.strictEqual(out.split("Na prática institucional, esse poder é exercido por ofício.").length, 41)
    assert.strictEqual(out.split("referencia-base/ref-lc-rj-106-2003.html#art-35").length, 41)
    assert.ok(out.includes("[ADCT, art. 29](referencia-base/ref-cf-1988.html#adct-art-29)"))
    assert.ok(out.includes("[art. 26, I, \"b\", da Lei nº 8.625/1993](./referencia-base/ref-lei-8625-1993#art-26)"))
    assert.ok(out.length >= md.length - 40 * 10)
  })
  test("slug inventado sem correspondência perde o link; resoluções passam direto", () => {
    assert.strictEqual(resolveRefSlug("referencia-base/ref-lei-1234-2020", refs), null)
    assert.strictEqual(resolveRefSlug("resolucoes/2026/res-2813", refs), "resolucoes/2026/res-2813")
  })
})
