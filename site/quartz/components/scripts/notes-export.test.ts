import test, { describe } from "node:test"
import assert from "node:assert"
import {
  buildNotesHtml,
  buildNotesMarkdown,
  buildNotesPlainText,
  escapeMarkdown,
  formatDateBr,
  notesFileName,
  type ExportGroup,
} from "./notes-export"
import { type NoteEntry } from "./notes-model"
import { slugUrl } from "./site-url"
import {
  PENDING_JUMP_TTL_MS,
  encodePendingJump,
  removeHighlightIn,
  resolvePendingJump,
  saveGeneralNote,
  saveHighlightNote,
} from "./reading-actions"
import { activeItems, emptyUserData } from "./user-data-store"

// Dados sintéticos: normas, trechos e anotações inventados.
const WHEN = new Date("2026-12-10T15:00:00.000Z") // 12:00 em Brasília
const SLUG = "resolucoes/2026/res-exemplo"

const entry = (over: Partial<NoteEntry>): NoteEntry => ({
  key: "h1",
  kind: "highlight",
  slug: SLUG,
  normTitle: "Resolução fictícia nº 1/2026",
  color: "yellow",
  quote: "",
  note: "",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...over,
})

const groups = (...entries: NoteEntry[]): ExportGroup[] => [
  { normTitle: "Resolução fictícia nº 1/2026", url: "https://exemplo.invalid/resolucoes/2026/res-exemplo.html", entries },
]

describe("datas e nome do arquivo", () => {
  test("data no horário de Brasília (dd/mm/aaaa)", () => {
    assert.strictEqual(formatDateBr(WHEN), "10/12/2026")
    // 01:30 UTC do dia 11 ainda é dia 10 em Brasília
    assert.strictEqual(formatDateBr("2026-12-11T01:30:00.000Z"), "10/12/2026")
    assert.strictEqual(formatDateBr(""), "")
    assert.strictEqual(formatDateBr("não é data"), "")
  })

  test("nome do arquivo", () => {
    assert.strictEqual(notesFileName(WHEN), "anotacoes-mprj-2026-12-10.md")
  })
})

describe("buildNotesMarkdown", () => {
  test("grifo com nota: citação em blockquote, origem e nota abaixo, agrupado pela norma", () => {
    const md = buildNotesMarkdown(
      groups(entry({ quote: "Art. 5º  O órgão\n comunicará.", note: "Conferir prazo.", articleLabel: "art. 5º" })),
      WHEN,
    )
    assert.ok(md.startsWith("# Minhas anotações — Acervo Normativo MPRJ\n"))
    assert.ok(md.includes("Exportado em 10/12/2026 · 1 item"))
    assert.ok(md.includes("## [Resolução fictícia nº 1/2026](https://exemplo.invalid/resolucoes/2026/res-exemplo.html)"))
    assert.ok(md.includes("> Art. 5º O órgão comunicará."))
    assert.ok(md.includes("*art. 5º · grifo amarelo · 01/12/2026*"))
    assert.ok(md.includes("\nConferir prazo.\n"))
    assert.ok(md.endsWith("\n") && !md.endsWith("\n\n"))
  })

  test("grifo sem nota e nota sobre a norma (sem trecho)", () => {
    const md = buildNotesMarkdown(
      groups(
        entry({ key: "n1", kind: "general", color: undefined, note: "Visão geral.\nSegunda linha." }),
        entry({ key: "h2", quote: "trecho simples", color: "blue" }),
      ),
      WHEN,
    )
    assert.ok(md.includes("Exportado em 10/12/2026 · 2 itens"))
    assert.ok(md.includes("**Nota sobre a norma · 01/12/2026**"))
    assert.ok(md.includes("Visão geral.  \nSegunda linha."))
    assert.ok(md.includes("> trecho simples"))
    assert.ok(md.includes("*grifo azul · 01/12/2026*"))
  })

  test("texto do usuário não vira formatação nem HTML", () => {
    const md = buildNotesMarkdown(
      groups(entry({ quote: "a *b* _c_ [d](x) <script>", note: "# título\n- item\n1. um\n> cita `código`" })),
      WHEN,
    )
    assert.ok(md.includes("> a \\*b\\* \\_c\\_ \\[d\\](x) \\<script\\>"))
    assert.ok(md.includes("\\# título"))
    assert.ok(md.includes("\\- item"))
    assert.ok(md.includes("1\\. um"))
    assert.ok(md.includes("\\> cita \\`código\\`"))
    assert.ok(!md.includes("<script>"))
    assert.strictEqual(escapeMarkdown("a\\b"), "a\\\\b")
  })

  test("lista vazia gera só o cabeçalho", () => {
    const md = buildNotesMarkdown([], WHEN)
    assert.ok(md.includes("0 itens"))
    assert.ok(!md.includes("##"))
  })
})

describe("buildNotesHtml e texto puro", () => {
  test("títulos, citação e nota, tudo escapado", () => {
    const html = buildNotesHtml(
      groups(entry({ quote: 'x <img src=x onerror="alert(1)">', note: "linha 1\n<b>linha 2</b>", articleLabel: "art. 2º" })),
      WHEN,
    )
    assert.ok(html.includes("<h1>Minhas anotações — Acervo Normativo MPRJ</h1>"))
    assert.ok(html.includes('<h2><a href="https://exemplo.invalid/resolucoes/2026/res-exemplo.html">Resolução fictícia nº 1/2026</a></h2>'))
    assert.ok(html.includes("<blockquote><p>“x &lt;img src=x onerror=&quot;alert(1)&quot;&gt;”</p></blockquote>"))
    assert.ok(html.includes("<p><em>art. 2º · grifo amarelo · 01/12/2026</em></p>"))
    assert.ok(html.includes("<p>linha 1<br>&lt;b&gt;linha 2&lt;/b&gt;</p>"))
    assert.ok(!html.includes("<img") && !html.includes("<b>"))
  })

  test("endereço e título maliciosos não escapam do atributo", () => {
    const html = buildNotesHtml([{ normTitle: '"><script>x</script>', url: 'https://exemplo.invalid/a"b', entries: [] }], WHEN)
    assert.ok(!html.includes("<script>"))
    assert.ok(html.includes('href="https://exemplo.invalid/a&quot;b"'))
  })

  test("texto puro traz norma, endereço, trecho e nota", () => {
    const text = buildNotesPlainText(groups(entry({ quote: "trecho", note: "nota" })), WHEN)
    assert.ok(text.includes("Resolução fictícia nº 1/2026\nhttps://exemplo.invalid/resolucoes/2026/res-exemplo.html"))
    assert.ok(text.includes("“trecho”\n(grifo amarelo · 01/12/2026)\nnota"))
  })
})

describe("slugUrl", () => {
  test("monta o endereço .html a partir da raiz relativa", () => {
    assert.strictEqual(slugUrl(".", SLUG), "./resolucoes/2026/res-exemplo.html")
    assert.strictEqual(slugUrl("../..", SLUG), "../../resolucoes/2026/res-exemplo.html")
    assert.strictEqual(slugUrl("../../", `/${SLUG}/`), "../../resolucoes/2026/res-exemplo.html")
    assert.strictEqual(slugUrl("", "referencia-base/ref-lei-exemplo"), "./referencia-base/ref-lei-exemplo.html")
    assert.strictEqual(slugUrl(".", `${SLUG}.html`), "./resolucoes/2026/res-exemplo.html")
  })

  test("âncora do artigo é codificada", () => {
    assert.strictEqual(slugUrl("..", "referencia-base/ref-lei-exemplo", "art-129"), "../referencia-base/ref-lei-exemplo.html#art-129")
    assert.strictEqual(slugUrl(".", SLUG, "a b"), "./resolucoes/2026/res-exemplo.html#a%20b")
  })
})

describe("salto pendente (ir para um grifo de outra norma)", () => {
  const NOW = 1_800_000_000_000
  const raw = encodePendingJump(SLUG, "h1", NOW)

  test("vale só para a página-alvo e por pouco tempo", () => {
    assert.strictEqual(resolvePendingJump(raw, SLUG, NOW + 500), "h1")
    assert.strictEqual(resolvePendingJump(raw, `/${SLUG}/`, NOW + 500), "h1")
    assert.strictEqual(resolvePendingJump(raw, SLUG, NOW + PENDING_JUMP_TTL_MS), "h1")
  })

  test("expirado, de outra página, do futuro ou ilegível é descartado", () => {
    assert.strictEqual(resolvePendingJump(raw, SLUG, NOW + PENDING_JUMP_TTL_MS + 1), null)
    assert.strictEqual(resolvePendingJump(raw, "cnmp/2020/outra", NOW + 500), null)
    assert.strictEqual(resolvePendingJump(raw, SLUG, NOW - 1), null)
    assert.strictEqual(resolvePendingJump("{não é json", SLUG, NOW), null)
    assert.strictEqual(resolvePendingJump(JSON.stringify({ slug: SLUG, id: "", ts: NOW }), SLUG, NOW), null)
    assert.strictEqual(resolvePendingJump(JSON.stringify({ slug: SLUG, id: 7, ts: NOW }), SLUG, NOW), null)
    assert.strictEqual(resolvePendingJump(null, SLUG, NOW), null)
  })
})

describe("gravação de notas (barra de leitura e painel usam as mesmas funções)", () => {
  const T1 = "2026-12-01T10:00:00.000Z"
  const T2 = "2026-12-02T10:00:00.000Z"
  const comGrifo = () => {
    const d = emptyUserData()
    d.highlights.push({ id: "h1", slug: SLUG, normTitle: "Resolução fictícia", quote: "trecho", prefix: "", suffix: "", color: "yellow", createdAt: T1, updatedAt: T1 })
    return d
  }

  test("nota de grifo: cria, edita no mesmo registro e apaga com texto vazio", () => {
    const d = comGrifo()
    saveHighlightNote(d, "h1", "primeira", T1)
    saveHighlightNote(d, "h1", "segunda", T2)
    assert.strictEqual(d.notes.length, 1)
    assert.strictEqual(d.notes[0].text, "segunda")
    assert.strictEqual(d.notes[0].highlightId, "h1")
    assert.strictEqual(d.notes[0].slug, SLUG)
    saveHighlightNote(d, "h1", "   ", T2)
    assert.strictEqual(activeItems(d.notes).length, 0)
  })

  test("grifo inexistente ou apagado não ganha nota", () => {
    const d = comGrifo()
    saveHighlightNote(d, "outro", "texto", T1)
    removeHighlightIn(d, "h1", T2)
    saveHighlightNote(d, "h1", "texto", T2)
    assert.strictEqual(d.notes.length, 0)
  })

  test("remover grifo apaga também a nota ligada", () => {
    const d = comGrifo()
    saveHighlightNote(d, "h1", "nota", T1)
    removeHighlightIn(d, "h1", T2)
    assert.strictEqual(activeItems(d.highlights).length, 0)
    assert.strictEqual(activeItems(d.notes).length, 0)
  })

  test("nota sobre a norma: cria sem highlightId, edita e não recria a que foi apagada", () => {
    const d = emptyUserData()
    const id = saveGeneralNote(d, { slug: SLUG, normTitle: "Resolução fictícia" }, "geral", T1)
    assert.ok(id)
    assert.strictEqual(d.notes[0].highlightId, undefined)
    assert.strictEqual(saveGeneralNote(d, { id: id!, slug: SLUG, normTitle: "x" }, "geral editada", T2), id)
    assert.strictEqual(d.notes[0].text, "geral editada")
    assert.strictEqual(d.notes[0].normTitle, "Resolução fictícia")
    assert.strictEqual(saveGeneralNote(d, { id: id!, slug: SLUG, normTitle: "x" }, "", T2), null)
    assert.strictEqual(activeItems(d.notes).length, 0)
    assert.strictEqual(saveGeneralNote(d, { id: id!, slug: SLUG, normTitle: "x" }, "volta?", T2), null)
    assert.strictEqual(activeItems(d.notes).length, 0)
    assert.strictEqual(saveGeneralNote(d, { slug: "", normTitle: "x" }, "sem norma", T2), null)
    assert.strictEqual(saveGeneralNote(d, { slug: SLUG, normTitle: "x" }, "   ", T2), null)
  })
})
