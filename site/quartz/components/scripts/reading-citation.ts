// Citação formatada (FEAT-021): “trecho” (Referência da norma[, artigo]). Puro (sem DOM),
// testado em reading-citation.test.ts.

export interface CitationInput {
  quote: string
  /** Ex.: "Resolução GPGJ nº 2.814/2026" ou "CF/88". */
  reference: string
  /** Ex.: "art. 129". Ausente quando não há artigo claro (nunca inventar). */
  articleLabel?: string
  /** Endereço da norma na wiki (sem #). */
  url: string
  /** Âncora do artigo (ex.: "art-129"), só quando existe na página. */
  articleAnchor?: string
}

const ANCHOR_RE = /^(adct-)?art-(\d+)(?:-([a-z]))?$/
const TEXT_ARTICLE_RE = /^\s*Art(?:igo)?\.?\s*(\d{1,3}(?:\.\d{3})*)\s*([º°o](?![\p{L}\p{N}]))?(?:-([A-Z])(?![\p{L}\p{N}]))?/u

/** Regra de redação legislativa: ordinal até o 9º, cardinal a partir do 10. */
function articleNumberLabel(num: number, letter?: string): string {
  const base = num >= 1 && num <= 9 ? `${num}º` : String(num)
  return `art. ${base}${letter ? `-${letter.toUpperCase()}` : ""}`
}

/** "art-129" → "art. 129"; "art-130-a" → "art. 130-A"; "adct-art-5" → "ADCT, art. 5º". */
export function articleLabelFromAnchorId(id: string | null | undefined): string | null {
  const m = ANCHOR_RE.exec((id ?? "").trim().toLowerCase())
  if (!m) return null
  const num = Number(m[2])
  if (!Number.isInteger(num) || num < 1) return null
  const label = articleNumberLabel(num, m[3])
  return m[1] ? `ADCT, ${label}` : label
}

/** "art. 8º" → "art-8"; "art. 130-A" → "art-130-a". Inverso de articleLabelFromAnchorId (sem ADCT). */
export function anchorIdFromArticleLabel(label: string | null | undefined): string | null {
  const m = /^art\. (\d+)º?(?:-([A-Z]))?$/.exec((label ?? "").trim())
  if (!m) return null
  const num = Number(m[1])
  if (!Number.isInteger(num) || num < 1) return null
  return `art-${num}${m[2] ? `-${m[2].toLowerCase()}` : ""}`
}

/** Só reconhece o artigo quando o texto COMEÇA por "Art. X" (trecho ou parágrafo). */
export function articleLabelFromText(text: string | null | undefined): string | null {
  const m = TEXT_ARTICLE_RE.exec(text ?? "")
  if (!m) return null
  const num = Number(m[1].replace(/\./g, ""))
  if (!Number.isInteger(num) || num < 1) return null
  return articleNumberLabel(num, m[3])
}

/**
 * Referência curta da norma. Leis da Legislação Estruturante têm título "Apelido — Nome"
 * (ex.: "CF/88 — Constituição…"): usa só o apelido. Resoluções usam o título inteiro.
 */
export function shortReference(title: string, isReference: boolean): string {
  const clean = title.replace(/\s+/g, " ").trim()
  if (!isReference) return clean
  const cut = clean.split(/\s[—–-]\s/)[0]?.trim()
  return cut || clean
}

function fullReference(input: CitationInput): string {
  return input.articleLabel ? `${input.reference}, ${input.articleLabel}` : input.reference
}

function trimQuote(quote: string): string {
  return quote.replace(/\s+/g, " ").trim()
}

export function formatCitationText(input: CitationInput): string {
  return `“${trimQuote(input.quote)}” (${fullReference(input)})`
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

export function citationUrl(input: Pick<CitationInput, "url" | "articleAnchor">): string {
  const base = input.url.split("#")[0]
  return input.articleAnchor ? `${base}#${encodeURIComponent(input.articleAnchor)}` : base
}

/** Mesmo formato do texto, com a referência entre parênteses virando link para a norma. */
export function formatCitationHtml(input: CitationInput): string {
  const href = escapeHtml(citationUrl(input))
  return `<span>“${escapeHtml(trimQuote(input.quote))}” (<a href="${href}">${escapeHtml(fullReference(input))}</a>)</span>`
}
