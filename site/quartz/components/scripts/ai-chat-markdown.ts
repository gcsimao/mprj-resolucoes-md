// Markdown seguro das respostas do Assistente IA (módulo puro: sem DOM, testável em Node).
//
// Tudo o que vem da IA passa por escape de HTML antes de virar marcação. Suporta:
// - blocos cercados (```lang … ```), inclusive abertos durante o streaming, com conteúdo literal
//   (sem negrito/links lá dentro) e botão Copiar (o clique é tratado por delegação em ai-chat.inline.ts);
// - subtítulos (# a ####), divisores (---, ***, ___), tabelas GFM com alinhamento;
// - citações em bloco (> …), com parágrafos, listas e formatação inline dentro;
// - listas com marcador, parágrafos com quebra de linha, negrito, itálico, `código` e links
//   (só http(s):// e links internos da wiki; qualquer outro esquema, "//host" e truques com entidades
//   HTML ou caracteres de controle no esquema nunca viram link);
// - imagens Markdown (![alt](url)) nunca viram <img>: fica só o texto alternativo.

import { aiIcon } from "./ai-chat-icons"

/** Link já conferido: `href` pronto para o atributo; `slug` para links internos da wiki. */
export interface SafeLink {
  href: string
  external: boolean
  slug?: string
}

/** Confere e resolve a URL escrita pela IA; `null` = não vira link (fica só o texto). */
export type LinkResolver = (rawUrl: string) => SafeLink | null

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

const INTERNAL_PREFIX = /^(?:resolucoes|conjuntas|cnmp|referencia-base|areas|indice)\b/i

/** Entidades HTML usadas para esconder esquemas (java&colon;, java&#x09;script…). */
const NAMED_ENTITIES: Record<string, string> = {
  colon: ":",
  sol: "/",
  tab: "\t",
  newline: "\n",
  nbsp: " ",
  lpar: "(",
  rpar: ")",
  period: ".",
  num: "#",
  amp: "&",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
}

function decodeEntitiesOnce(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (m, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ""
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? m
  })
}

/**
 * Forma "canônica" da URL para conferir o esquema: decodifica entidades HTML (até 3 camadas) e
 * tira caracteres de controle (U+0000–U+001F, U+007F) e todo espaço/quebra de linha.
 */
export function normalizeUrl(raw: string): string {
  let s = raw || ""
  for (let i = 0; i < 3; i++) {
    const next = decodeEntitiesOnce(s)
    if (next === s) break
    s = next
  }
  return s.replace(/[\u0000-\u0020\u007f\u00a0\u2000-\u200f\u2028\u2029\ufeff]+/g, "")
}

export type CheckedUrl =
  | { kind: "external"; href: string }
  | { kind: "internal"; slug: string; hash: string }

/**
 * Allowlist de links da IA: só http(s):// externo ou caminho interno da wiki (resolucoes/, conjuntas/,
 * cnmp/, referencia-base/, areas/, indice, ./ e ../). Qualquer outro esquema (javascript:, data:,
 * vbscript:, file:, blob:…), "//host" e "\\host" → null.
 */
export function checkUrl(raw: string): CheckedUrl | null {
  const url = normalizeUrl(raw)
  if (!url) return null
  if (/^https?:\/\/[^/\\]/i.test(url)) {
    // Sem barra invertida nem aspas/sinais que quebrem o atributo
    if (/[\\<>"'`]/.test(url)) return null
    return { kind: "external", href: url }
  }
  if (/^[\/\\]{2}/.test(url) || /^[a-z][a-z0-9+.-]*:/i.test(url) || url.includes("\\")) return null
  if (url.startsWith("./") || url.startsWith("../") || INTERNAL_PREFIX.test(url)) {
    const hashAt = url.indexOf("#")
    const rawHash = hashAt >= 0 ? url.slice(hashAt) : ""
    const hash = /^#[a-z0-9-]+$/i.test(rawHash) ? rawHash : ""
    const slug = (hashAt >= 0 ? url.slice(0, hashAt) : url)
      .replace(/^(?:\.\.\/)+/, "")
      .replace(/^\.\//, "")
      .replace(/\.(?:md|html)$/i, "")
    // Slug da wiki: letras, números, hífen, ponto, sublinhado e barras (nada de ":" ou "..")
    if (!slug || !/^[\w./-]+$/.test(slug) || slug.includes("..") || slug.includes(":")) return null
    return { kind: "internal", slug, hash }
  }
  return null
}

/** Resolução simples (sem índice): http(s):// externo e caminhos internos da wiki como `./slug.html`. */
export const defaultLinkResolver: LinkResolver = (rawUrl) => {
  const checked = checkUrl(rawUrl)
  if (!checked) return null
  if (checked.kind === "external") return { href: checked.href, external: true }
  return { href: `./${checked.slug}.html${checked.hash}`, external: false, slug: checked.slug }
}

/** Última barreira: mesmo que o resolvedor erre, só http(s):// ou caminho relativo vira href. */
export function isSafeHref(href: string): boolean {
  const url = normalizeUrl(href)
  if (!url || /^[\/\\]{2}/.test(url)) return false
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return /^https?:\/\/[^/\\]/i.test(url)
  return true
}

/** Caracteres de controle que nunca aparecem em texto legítimo (mantém \t e \n). */
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g

// ---- Formatação inline ----

/** Desfaz o escape do HTML (para conferir a URL como o modelo a escreveu). */
function unescapeHtml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
}

/** Negrito e itálico sobre texto já escapado. */
function emphasize(safe: string): string {
  return safe
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>")
    .replace(/(^|\s)_([^_\n]+)_(?=[\s.,;:!?)]|$)/g, "$1<em>$2</em>")
}

function formatInlineSegment(raw: string, resolve: LinkResolver): string {
  let safe = escapeHtml(raw.replace(CONTROL_CHARS, ""))
  // Imagem Markdown nunca vira <img> (pixel de rastreio, recurso externo): fica só o texto alternativo,
  // antes da regra de links para que "[alt](url)" de dentro dela não vire link
  safe = safe.replace(/!\[([^\]]*)\]\(([^)]*)\)/g, (_m, alt: string) => alt)
  // Links saem do texto e voltam no fim: negrito/itálico nunca mexem dentro do href
  const anchors: string[] = []
  safe = safe.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, rawUrl: string) => {
    const checked = resolve(unescapeHtml(rawUrl))
    if (!checked || !isSafeHref(checked.href)) return label
    const text = emphasize(label)
    const anchor = checked.external
      ? `<a href="${escapeHtml(checked.href)}" target="_blank" rel="noopener noreferrer">${text}</a>`
      : `<a href="${escapeHtml(checked.href)}" class="internal" data-slug="${escapeHtml(checked.slug ?? "")}">${text}</a>`
    anchors.push(anchor)
    return `\u0000${anchors.length - 1}\u0000`
  })
  return emphasize(safe).replace(/\u0000(\d+)\u0000/g, (_m, i: string) => anchors[Number(i)] ?? "")
}

/** Negrito, itálico, `código` e links. O código inline é literal (sem negrito/links dentro). */
export function formatInline(raw: string, resolve: LinkResolver = defaultLinkResolver): string {
  let out = ""
  let cursor = 0
  for (const m of raw.matchAll(/`([^`\n]+)`/g)) {
    const at = m.index ?? 0
    out += formatInlineSegment(raw.slice(cursor, at), resolve)
    out += `<code>${escapeHtml(m[1])}</code>`
    cursor = at + m[0].length
  }
  return out + formatInlineSegment(raw.slice(cursor), resolve)
}

// ---- Blocos ----

const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/
const HEADING = /^\s{0,3}(#{1,4})\s+(.+?)\s*#*\s*$/
const HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/
const BULLET = /^\s*[-*•+]\s+/
const QUOTE = /^\s{0,3}>\s?(.*)$/
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/

/** Linguagens de texto corrido: quebram linha no balão (modelos de ofício, notificação…). */
const PROSE_LANGS = new Set(["", "text", "txt", "plain", "plaintext", "markdown", "md", "modelo"])

const LANG_LABELS: Record<string, string> = {
  "": "Texto",
  text: "Texto",
  txt: "Texto",
  plain: "Texto",
  plaintext: "Texto",
  modelo: "Modelo",
  markdown: "Markdown",
  md: "Markdown",
  json: "JSON",
  sql: "SQL",
  html: "HTML",
  xml: "XML",
  css: "CSS",
  csv: "CSV",
  yaml: "YAML",
  yml: "YAML",
  js: "JavaScript",
  javascript: "JavaScript",
  ts: "TypeScript",
  typescript: "TypeScript",
  py: "Python",
  python: "Python",
  bash: "Terminal",
  sh: "Terminal",
  shell: "Terminal",
  powershell: "PowerShell",
}

function cleanLang(raw: string): string {
  return (/^[a-z0-9+#.-]*/i.exec(raw)?.[0] ?? "").toLowerCase().slice(0, 20)
}

function langLabel(lang: string): string {
  return LANG_LABELS[lang] ?? lang
}

function renderCodeBlock(lang: string, content: string, open: boolean): string {
  const prose = PROSE_LANGS.has(lang)
  const dataLang = lang || "text"
  return (
    `<div class="ai-code-block${prose ? " is-prose" : ""}${open ? " is-open" : ""}" data-lang="${escapeHtml(dataLang)}">` +
    `<div class="ai-code-header">` +
    `<span class="ai-code-lang">${escapeHtml(langLabel(lang))}</span>` +
    `<button type="button" class="ai-code-copy" aria-label="Copiar bloco" title="Copiar bloco">` +
    `${aiIcon("copy", 14)}<span class="ai-code-copy-label">Copiar</span></button>` +
    `</div>` +
    `<pre class="ai-code-pre"><code>${escapeHtml(content)}</code></pre>` +
    `</div>`
  )
}

/** Células de uma linha de tabela (pipes das bordas opcionais; `\|` é pipe literal). */
function splitRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith("|")) s = s.slice(1)
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1)
  const cells: string[] = []
  let cur = ""
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch === "\\" && s[i + 1] === "|") {
      cur += "|"
      i++
    } else if (ch === "|") {
      cells.push(cur.trim())
      cur = ""
    } else {
      cur += ch
    }
  }
  cells.push(cur.trim())
  return cells
}

type Align = "left" | "center" | "right" | null

function parseAligns(line: string): Align[] {
  return splitRow(line).map((c) => {
    const left = c.startsWith(":")
    const right = c.endsWith(":")
    if (left && right) return "center"
    if (right) return "right"
    if (left) return "left"
    return null
  })
}

function isTableStart(lines: string[], i: number): boolean {
  const head = lines[i]
  const sep = lines[i + 1]
  if (!head || sep === undefined || !head.includes("|") || !sep.includes("-")) return false
  if (!TABLE_SEPARATOR.test(sep)) return false
  // Separador sem pipe só vale para tabela de 1 coluna com pipe no cabeçalho
  return splitRow(head).length === splitRow(sep).length || (sep.includes("|") && splitRow(head).length > 1)
}

function renderTable(header: string, sep: string, body: string[], resolve: LinkResolver): string {
  const heads = splitRow(header)
  const aligns = parseAligns(sep)
  const cols = heads.length
  const cell = (tag: "th" | "td", raw: string, col: number) => {
    const a = aligns[col]
    const style = a ? ` style="text-align:${a}"` : ""
    return `<${tag}${style}>${formatInline(raw, resolve)}</${tag}>`
  }
  const thead = `<thead><tr>${heads.map((h, c) => cell("th", h, c)).join("")}</tr></thead>`
  const rows = body.map((line) => {
    const cells = splitRow(line)
    const filled = Array.from({ length: cols }, (_v, c) => cells[c] ?? "")
    return `<tr>${filled.map((v, c) => cell("td", v, c)).join("")}</tr>`
  })
  const tbody = rows.length > 0 ? `<tbody>${rows.join("")}</tbody>` : ""
  return `<div class="ai-table-wrap"><table class="ai-md-table">${thead}${tbody}</table></div>`
}

/**
 * Markdown da IA → HTML seguro. `resolve` confere cada link (no chat: `sanitizeHref` com o índice
 * da wiki); o padrão aceita só https:// e caminhos internos.
 */
export function formatSafeMarkdown(rawText: string, resolve: LinkResolver = defaultLinkResolver): string {
  const lines = (rawText || "").replace(/\r\n?/g, "\n").replace(CONTROL_CHARS, "").split("\n")
  const out: string[] = []
  let para: string[] = []
  let list: string[] = []

  const flushPara = () => {
    if (para.length === 0) return
    out.push(`<p>${formatInline(para.join("\n"), resolve).replace(/\n/g, "<br>")}</p>`)
    para = []
  }
  const flushList = () => {
    if (list.length === 0) return
    out.push(`<ul>${list.map((it) => `<li>${formatInline(it, resolve)}</li>`).join("")}</ul>`)
    list = []
  }
  const flushAll = () => {
    flushPara()
    flushList()
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    // 1) Bloco cercado: prioridade máxima; sem fechamento (streaming) → bloco aberto até o fim
    const fence = FENCE_OPEN.exec(line)
    if (fence) {
      flushAll()
      const marker = fence[1]
      const closeRe = new RegExp(`^\\s{0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}\\s*$`)
      const body: string[] = []
      let j = i + 1
      let closed = false
      for (; j < lines.length; j++) {
        if (closeRe.test(lines[j])) {
          closed = true
          break
        }
        body.push(lines[j])
      }
      out.push(renderCodeBlock(cleanLang(fence[2]), body.join("\n"), !closed))
      i = closed ? j : lines.length
      continue
    }

    const trimmed = line.trim()
    if (!trimmed) {
      flushAll()
      continue
    }

    // 2) Citação em bloco: linhas seguidas com ">" viram um só <blockquote>; o miolo é Markdown
    //    de novo (linha ">" vazia separa parágrafos; listas e negrito/links funcionam lá dentro)
    if (QUOTE.test(line)) {
      flushAll()
      const inner: string[] = []
      let j = i
      while (j < lines.length) {
        const m = QUOTE.exec(lines[j])
        if (!m) break
        inner.push(m[1])
        j++
      }
      out.push(`<blockquote class="ai-md-quote">${formatSafeMarkdown(inner.join("\n"), resolve)}</blockquote>`)
      i = j - 1
      continue
    }

    // 3) Subtítulos: # e ## → h2, ### → h3, #### → h4
    const heading = HEADING.exec(line)
    if (heading) {
      flushAll()
      const level = Math.min(4, Math.max(2, heading[1].length))
      out.push(`<h${level} class="ai-md-h ai-md-h${level}">${formatInline(heading[2], resolve)}</h${level}>`)
      continue
    }

    // 4) Divisor
    if (HR.test(line)) {
      flushAll()
      out.push('<hr class="ai-md-hr">')
      continue
    }

    // 5) Tabela GFM: cabeçalho + separador + linhas seguidas com "|"
    if (isTableStart(lines, i)) {
      flushAll()
      const body: string[] = []
      let j = i + 2
      while (j < lines.length && lines[j].trim() && lines[j].includes("|") && !FENCE_OPEN.test(lines[j])) {
        body.push(lines[j])
        j++
      }
      out.push(renderTable(line, lines[i + 1], body, resolve))
      i = j - 1
      continue
    }

    // 6) Lista com marcador
    if (BULLET.test(line)) {
      flushPara()
      list.push(trimmed.replace(BULLET, ""))
      continue
    }

    // 7) Parágrafo
    flushList()
    para.push(trimmed)
  }
  flushAll()
  return out.join("")
}
