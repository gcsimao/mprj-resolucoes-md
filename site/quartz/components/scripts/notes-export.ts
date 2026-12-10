// Painel "Meu Acervo" (FEAT-022): exportação legível das anotações. Puro (sem DOM), testado em
// notes-export.test.ts. Todo texto do usuário é escapado (Markdown e HTML).
import { type HighlightColor } from "./user-data-store"
import { type NoteEntry } from "./notes-model"

export interface ExportGroup {
  normTitle: string
  /** Endereço absoluto da norma na wiki. */
  url: string
  entries: NoteEntry[]
}

const COLOR_NAME: Record<HighlightColor, string> = { yellow: "amarelo", green: "verde", blue: "azul" }
const TITLE = "Minhas anotações — Acervo Normativo MPRJ"

/** dd/mm/aaaa no horário de Brasília; "" para data vazia ou inválida. */
export function formatDateBr(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value)
  if (!value || Number.isNaN(date.getTime())) return ""
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date)
}

/** anotacoes-mprj-AAAA-MM-DD.md (data de Brasília). */
export function notesFileName(date: Date = new Date()): string {
  const [d, m, y] = formatDateBr(date).split("/")
  return `anotacoes-mprj-${y}-${m}-${d}.md`
}

function countEntries(groups: ExportGroup[]): number {
  return groups.reduce((sum, g) => sum + g.entries.length, 0)
}

const plural = (n: number) => `${n} ${n === 1 ? "item" : "itens"}`
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim()

/** Linha de origem de um cartão: artigo, cor do grifo e data. */
function metaOf(e: NoteEntry): string {
  const parts: string[] = []
  if (e.kind === "general" && !e.quote) parts.push("Nota sobre a norma")
  if (e.articleLabel) parts.push(e.articleLabel)
  if (e.kind === "highlight" && e.color) parts.push(`grifo ${COLOR_NAME[e.color]}`)
  const date = formatDateBr(e.createdAt)
  if (date) parts.push(date)
  return parts.join(" · ")
}

// ---------- Markdown ----------

/** Escapa o que o Markdown interpretaria (inclui < e > para o texto nunca virar HTML). */
export function escapeMarkdown(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/([*_`\[\]<>|~])/g, "\\$1")
    .replace(/^(\s*)([#>+-])/gm, "$1\\$2")
    .replace(/^(\s*\d+)([.)])/gm, "$1\\$2")
}

function mdParagraphs(value: string): string {
  return escapeMarkdown(value.trim()).replace(/\r?\n/g, "  \n")
}

export function buildNotesMarkdown(groups: ExportGroup[], date: Date = new Date()): string {
  const lines: string[] = [`# ${TITLE}`, "", `Exportado em ${formatDateBr(date)} · ${plural(countEntries(groups))}`, ""]
  for (const g of groups) {
    const title = escapeMarkdown(oneLine(g.normTitle) || "Norma")
    lines.push(`## [${title}](${g.url.replace(/[()\s]/g, encodeURIComponent)})`, "")
    for (const e of g.entries) {
      const meta = metaOf(e)
      if (e.quote) {
        lines.push(`> ${escapeMarkdown(oneLine(e.quote))}`, "")
        if (meta) lines.push(`*${escapeMarkdown(meta)}*`, "")
      } else if (meta) {
        lines.push(`**${escapeMarkdown(meta)}**`, "")
      }
      if (e.note.trim()) lines.push(mdParagraphs(e.note), "")
      lines.push("---", "")
    }
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n"
}

// ---------- HTML (colar no Word / MGP) ----------

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

export function buildNotesHtml(groups: ExportGroup[], date: Date = new Date()): string {
  const out: string[] = [
    `<h1>${escapeHtml(TITLE)}</h1>`,
    `<p>Exportado em ${escapeHtml(formatDateBr(date))} · ${plural(countEntries(groups))}</p>`,
  ]
  for (const g of groups) {
    out.push(`<h2><a href="${escapeHtml(g.url)}">${escapeHtml(oneLine(g.normTitle) || "Norma")}</a></h2>`)
    for (const e of g.entries) {
      const meta = metaOf(e)
      if (e.quote) {
        out.push(`<blockquote><p>“${escapeHtml(oneLine(e.quote))}”</p></blockquote>`)
        if (meta) out.push(`<p><em>${escapeHtml(meta)}</em></p>`)
      } else if (meta) {
        out.push(`<p><strong>${escapeHtml(meta)}</strong></p>`)
      }
      if (e.note.trim()) out.push(`<p>${escapeHtml(e.note.trim()).replace(/\r?\n/g, "<br>")}</p>`)
    }
  }
  return out.join("\n")
}

export function buildNotesPlainText(groups: ExportGroup[], date: Date = new Date()): string {
  const lines: string[] = [TITLE, `Exportado em ${formatDateBr(date)} · ${plural(countEntries(groups))}`, ""]
  for (const g of groups) {
    lines.push(oneLine(g.normTitle) || "Norma", g.url, "")
    for (const e of g.entries) {
      const meta = metaOf(e)
      if (e.quote) lines.push(`“${oneLine(e.quote)}”`)
      if (meta) lines.push(`(${meta})`)
      if (e.note.trim()) lines.push(e.note.trim())
      lines.push("")
    }
  }
  return lines.join("\n").trimEnd() + "\n"
}
