// Filtro Global do Acervo (FEAT-013/014) — lógica pura (sem DOM), testada em acervo-filter.test.ts.
// Fonte: static/ai-index.json → `items` (GPGJ, Conjuntas, CNMP) + `referencias` (Referência Base).

export type Situacao = "vigente" | "alterada" | "exaurida" | "revogada"
export type AcervoKey = "gpgj" | "conjuntas" | "cnmp" | "referencia"

export const SITUACOES: readonly Situacao[] = ["vigente", "alterada", "exaurida", "revogada"]
export const ACERVOS: readonly AcervoKey[] = ["gpgj", "conjuntas", "cnmp", "referencia"]
/** Acervos com classificação temática do MPRJ (Área → Tema → Assunto). */
export const ACERVOS_TEMATICOS: readonly AcervoKey[] = ["gpgj", "conjuntas"]

export const SITUACAO_LABELS: Record<Situacao, string> = {
  vigente: "Vigentes",
  alterada: "Alteradas",
  exaurida: "Exauridas",
  revogada: "Revogadas",
}

export const ACERVO_LABELS: Record<AcervoKey, string> = {
  gpgj: "GPGJ",
  conjuntas: "Conjuntas GPGJ/CGMP",
  cnmp: "CNMP",
  referencia: "Referência Base",
}

/** Pasta raiz de cada acervo na wiki (slug da página de índice da coleção). */
export const ACERVO_ROOT: Record<AcervoKey, string> = {
  gpgj: "resolucoes",
  conjuntas: "conjuntas",
  cnmp: "cnmp",
  referencia: "referencia-base",
}

/** Grafias variantes do mesmo tema → nome único (espelha TEMA_ALIASES de scripts/wiki_areas.py). */
export const TEMA_ALIASES: Record<string, string> = {
  "Planejamento, Governança, Eficiência e Modernização Institucionais":
    "Planejamento, Governança e Modernização Institucionais",
}

/** Agrupadores da árvore Área → Tema (scripts/wiki_areas.py). */
export const SEM_AREA_SLUG = "sem-classificacao"
export const SEM_TEMA_SLUG = "geral"

export const TEMATICA_NA_TITLE = "Classificação temática disponível para GPGJ e Conjuntas"

export interface IndexItem {
  slug: string
  colecao?: string
  status?: string
  area?: string
  tema?: string
  assunto?: string
  ano?: number
  data_publicacao?: string
  titulo?: string
  ementa?: string
}

export interface IndexReferencia {
  slug: string
  titulo?: string
  ano?: number
  ementa?: string
}

export interface IndexPayload {
  items?: IndexItem[]
  referencias?: IndexReferencia[]
}

export interface AcervoEntry {
  slug: string
  acervo: AcervoKey
  titulo: string
  ementa: string
  status: Situacao | null
  /** Só GPGJ e Conjuntas: no CNMP o campo `area` traz o tipo do ato ("Resoluções"), não uma área. */
  area: string
  /** Um ato pode ter vários temas (no índice vêm unidos por " · "). */
  temas: string[]
  /** Assuntos (3º nível; vários separados por ";", como em split_multi_taxonomy). */
  assuntos: string[]
  ano: number | null
  data: string
}

export interface FilterState {
  situacoes: Situacao[]
  /** Lista vazia = todos os acervos; vários = combinados em OU. */
  acervos: AcervoKey[]
  area: string
  tema: string
  assunto: string
  ano: string
}

export const EMPTY_FILTER: FilterState = Object.freeze({
  situacoes: [],
  acervos: [],
  area: "",
  tema: "",
  assunto: "",
  ano: "",
}) as unknown as FilterState

const isSituacao = (v: unknown): v is Situacao => SITUACOES.includes(v as Situacao)
const isAcervo = (v: unknown): v is AcervoKey => ACERVOS.includes(v as AcervoKey)

/** slugify_tag de scripts/4_build_wiki.py: NFKD → ASCII → [^a-z0-9]+ vira "-". */
export function slugifyTag(text: string): string {
  return (text || "")
    .normalize("NFKD")
    .replace(/[^\x00-\x7F]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

/** Normaliza qualquer forma de slug/caminho: sem raiz, sem ./ ../, sem .html, sem barra final. */
export function normalizeSlug(raw: string): string {
  let s = (raw || "").split(/[?#]/)[0]
  try {
    s = decodeURIComponent(s)
  } catch {
    // mantém como veio
  }
  s = s.replace(/^\/+/, "")
  while (s.startsWith("./") || s.startsWith("../")) s = s.replace(/^\.\.?\//, "")
  s = s.replace(/\.html$/, "").replace(/\/+$/, "")
  return s
}

/** Slug de pasta sem o sufixo /index (ex.: "resolucoes/2026/index" → "resolucoes/2026"). */
export function folderKey(slug: string): string {
  const s = normalizeSlug(slug)
  return s === "index" ? "" : s.replace(/\/index$/, "")
}

/** Slug de norma individual (resolução, conjunta, CNMP ou diploma da Referência Base). */
export function isNormSlug(slug: string): boolean {
  const s = normalizeSlug(slug)
  if (/^referencia-base\/ref-[a-z0-9-]+$/.test(s)) return true
  if (/^(?:resolucoes|conjuntas|cnmp)\/\d{4}(?:\/index)?$/.test(s)) return false
  return /^(?:resolucoes|conjuntas|cnmp)\/\d{4}\/[^/]+$/.test(s) && !s.endsWith("/index")
}

function splitTaxonomy(raw: string, separator: RegExp, aliases: Record<string, string> = {}): string[] {
  const out: string[] = []
  for (const part of (raw || "").split(separator)) {
    const t = part.replace(/\s+/g, " ").trim()
    if (!t) continue
    const name = aliases[t] ?? t
    if (!out.includes(name)) out.push(name)
  }
  return out
}

const splitTemas = (raw: string) => splitTaxonomy(raw, /\s+·\s+|;/, TEMA_ALIASES)
const splitAssuntos = (raw: string) => splitTaxonomy(raw, /;/)

function toAcervo(colecao: string | undefined): Exclude<AcervoKey, "referencia"> | null {
  if (colecao === "gpgj" || colecao === "conjuntas" || colecao === "cnmp") return colecao
  return null
}

function sortKey(e: AcervoEntry): string {
  if (e.data) return e.data
  return e.ano ? `${e.ano}-00-00` : ""
}

export function buildEntries(payload: IndexPayload): AcervoEntry[] {
  const out: AcervoEntry[] = []
  for (const it of payload.items ?? []) {
    const acervo = toAcervo(it.colecao)
    if (!acervo || !it.slug) continue
    const tematico = ACERVOS_TEMATICOS.includes(acervo)
    out.push({
      slug: normalizeSlug(it.slug),
      acervo,
      titulo: (it.titulo ?? it.slug).trim(),
      ementa: (it.ementa ?? "").trim(),
      status: isSituacao(it.status) ? it.status : null,
      area: tematico ? (it.area ?? "").trim() : "",
      temas: tematico ? splitTemas(it.tema ?? "") : [],
      assuntos: tematico ? splitAssuntos(it.assunto ?? "") : [],
      ano: typeof it.ano === "number" ? it.ano : null,
      data: (it.data_publicacao ?? "").trim(),
    })
  }
  for (const ref of payload.referencias ?? []) {
    if (!ref.slug) continue
    out.push({
      slug: normalizeSlug(ref.slug),
      acervo: "referencia",
      titulo: (ref.titulo ?? ref.slug).trim(),
      ementa: (ref.ementa ?? "").trim(),
      // Legislação Estruturante: diplomas vigentes por definição
      status: "vigente",
      area: "",
      temas: [],
      assuntos: [],
      ano: typeof ref.ano === "number" ? ref.ano : null,
      data: "",
    })
  }
  out.sort((a, b) => {
    const ka = sortKey(a)
    const kb = sortKey(b)
    if (ka !== kb) return ka < kb ? 1 : -1
    return b.titulo.localeCompare(a.titulo, "pt-BR", { numeric: true })
  })
  return out
}

const byPtBr = (a: string, b: string) => a.localeCompare(b, "pt-BR", { sensitivity: "base" })
const inAcervos = (e: AcervoEntry, acervos: readonly AcervoKey[]) => acervos.length === 0 || acervos.includes(e.acervo)

/** Área/Tema/Assunto só existem quando o recorte de acervos inclui GPGJ ou Conjuntas. */
export function temClassificacaoTematica(acervos: readonly AcervoKey[]): boolean {
  return acervos.length === 0 || acervos.some((a) => ACERVOS_TEMATICOS.includes(a))
}

// ---------- Cascata Acervos → Área → Tema → Assunto → Ano ----------

export function listAreas(entries: AcervoEntry[], acervos: readonly AcervoKey[] = []): string[] {
  const set = new Set<string>()
  for (const e of entries) if (e.area && inAcervos(e, acervos)) set.add(e.area)
  return [...set].sort(byPtBr)
}

export function listTemas(entries: AcervoEntry[], acervos: readonly AcervoKey[] = [], area = ""): string[] {
  const set = new Set<string>()
  for (const e of entries) {
    if (!inAcervos(e, acervos) || (area && e.area !== area)) continue
    for (const t of e.temas) set.add(t)
  }
  return [...set].sort(byPtBr)
}

export function listAssuntos(entries: AcervoEntry[], acervos: readonly AcervoKey[] = [], area = "", tema = ""): string[] {
  const set = new Set<string>()
  for (const e of entries) {
    if (!inAcervos(e, acervos) || (area && e.area !== area) || (tema && !e.temas.includes(tema))) continue
    for (const s of e.assuntos) set.add(s)
  }
  return [...set].sort(byPtBr)
}

export function listAnos(
  entries: AcervoEntry[],
  acervos: readonly AcervoKey[] = [],
  area = "",
  tema = "",
  assunto = "",
): number[] {
  const set = new Set<number>()
  for (const e of entries) {
    if (!e.ano || !inAcervos(e, acervos)) continue
    if (area && e.area !== area) continue
    if (tema && !e.temas.includes(tema)) continue
    if (assunto && !e.assuntos.includes(assunto)) continue
    set.add(e.ano)
  }
  return [...set].sort((a, b) => b - a)
}

/** Ajusta o estado à cascata: limpa o que não existe no recorte de cima. */
export function normalizeState(state: FilterState, entries: AcervoEntry[]): FilterState {
  const next: FilterState = { ...state, situacoes: [...state.situacoes], acervos: [...state.acervos] }
  if (!temClassificacaoTematica(next.acervos)) {
    next.area = ""
    next.tema = ""
    next.assunto = ""
  }
  if (next.area && !listAreas(entries, next.acervos).includes(next.area)) next.area = ""
  if (next.tema && !listTemas(entries, next.acervos, next.area).includes(next.tema)) next.tema = ""
  if (next.assunto && !listAssuntos(entries, next.acervos, next.area, next.tema).includes(next.assunto)) next.assunto = ""
  if (next.ano && !listAnos(entries, next.acervos, next.area, next.tema, next.assunto).map(String).includes(next.ano)) {
    next.ano = ""
  }
  return next
}

/** Liga/desliga uma situação; marcar as 4 equivale a "Todas" (lista vazia). */
export function toggleSituacao(state: FilterState, s: Situacao): FilterState {
  const has = state.situacoes.includes(s)
  const next = has ? state.situacoes.filter((x) => x !== s) : [...state.situacoes, s]
  const ordered = SITUACOES.filter((x) => next.includes(x))
  return { ...state, situacoes: ordered.length === SITUACOES.length ? [] : ordered }
}

/** Liga/desliga um acervo; marcar os 4 equivale a "Todos" (lista vazia). */
export function toggleAcervo(state: FilterState, a: AcervoKey): FilterState {
  const has = state.acervos.includes(a)
  const next = has ? state.acervos.filter((x) => x !== a) : [...state.acervos, a]
  const ordered = ACERVOS.filter((x) => next.includes(x))
  return { ...state, acervos: ordered.length === ACERVOS.length ? [] : ordered }
}

export function matchesEntry(e: AcervoEntry, state: FilterState): boolean {
  if (!inAcervos(e, state.acervos)) return false
  if (state.situacoes.length > 0 && (!e.status || !state.situacoes.includes(e.status))) return false
  // CNMP e Referência Base não têm área/tema/assunto: saem quando qualquer um deles está ativo
  if (state.area && e.area !== state.area) return false
  if (state.tema && !e.temas.includes(state.tema)) return false
  if (state.assunto && !e.assuntos.includes(state.assunto)) return false
  if (state.ano && e.ano !== Number(state.ano)) return false
  return true
}

export function applyFilter(entries: AcervoEntry[], state: FilterState): AcervoEntry[] {
  return entries.filter((e) => matchesEntry(e, state))
}

/** Quantos grupos de filtro estão ativos (badge do botão Filtrar). */
export function countActive(state: FilterState): number {
  let n = 0
  if (state.situacoes.length > 0) n++
  if (state.acervos.length > 0) n++
  if (state.area) n++
  if (state.tema) n++
  if (state.assunto) n++
  if (state.ano) n++
  return n
}

/** Lê o estado salvo; aceita o formato antigo com `acervo` único ("todos" | "gpgj" | …). */
export function sanitizeState(raw: unknown): FilterState {
  if (!raw || typeof raw !== "object") return { ...EMPTY_FILTER, situacoes: [], acervos: [] }
  const r = raw as Record<string, unknown>
  const savedSit = Array.isArray(r.situacoes) ? r.situacoes.filter(isSituacao) : []
  const situacoes = SITUACOES.filter((s) => savedSit.includes(s))
  const savedAcervos = Array.isArray(r.acervos) ? r.acervos.filter(isAcervo) : isAcervo(r.acervo) ? [r.acervo] : []
  const acervos = ACERVOS.filter((a) => savedAcervos.includes(a))
  const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : "")
  const ano = /^\d{4}$/.test(str(r.ano)) ? str(r.ano) : ""
  return {
    situacoes: situacoes.length === SITUACOES.length ? [] : situacoes,
    acervos: acervos.length === ACERVOS.length ? [] : acervos,
    area: str(r.area),
    tema: str(r.tema),
    assunto: str(r.assunto),
    ano,
  }
}

// ---------- Chips (faixa de filtros, Ctrl+K, Assistente IA) ----------

export interface FilterChip {
  key: string
  label: string
  /** Estado sem este chip. */
  without: (s: FilterState) => FilterState
}

export function describeChips(state: FilterState): FilterChip[] {
  const chips: FilterChip[] = []
  for (const s of state.situacoes) {
    chips.push({
      key: `situacao:${s}`,
      label: SITUACAO_LABELS[s],
      without: (st) => ({ ...st, situacoes: st.situacoes.filter((x) => x !== s) }),
    })
  }
  for (const a of state.acervos) {
    chips.push({
      key: `acervo:${a}`,
      label: ACERVO_LABELS[a],
      without: (st) => ({ ...st, acervos: st.acervos.filter((x) => x !== a) }),
    })
  }
  if (state.area) {
    chips.push({ key: "area", label: state.area, without: (st) => ({ ...st, area: "", tema: "", assunto: "" }) })
  }
  if (state.tema) chips.push({ key: "tema", label: state.tema, without: (st) => ({ ...st, tema: "", assunto: "" }) })
  if (state.assunto) chips.push({ key: "assunto", label: state.assunto, without: (st) => ({ ...st, assunto: "" }) })
  if (state.ano) chips.push({ key: "ano", label: state.ano, without: (st) => ({ ...st, ano: "" }) })
  return chips
}

export function chipsText(state: FilterState): string {
  return describeChips(state)
    .map((c) => c.label)
    .join(" · ")
}

// ---------- Contagens para o Explorer e as tabelas de resumo ----------

export interface FilterCounts {
  /** Por pasta raiz ("resolucoes", "conjuntas", "cnmp", "referencia-base"). */
  byRoot: Map<string, number>
  /** Por pasta anual ("resolucoes/2026"). */
  byRootAno: Map<string, number>
  /** Por pasta de área ("areas/<area-slug>"). */
  byArea: Map<string, number>
  /** Por página de tema ("areas/<area-slug>/<tema-slug>"). */
  byAreaTema: Map<string, number>
}

const inc = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1)

export function buildCounts(matching: AcervoEntry[]): FilterCounts {
  const counts: FilterCounts = { byRoot: new Map(), byRootAno: new Map(), byArea: new Map(), byAreaTema: new Map() }
  for (const e of matching) {
    const root = ACERVO_ROOT[e.acervo]
    inc(counts.byRoot, root)
    const parts = e.slug.split("/")
    if (e.acervo !== "referencia" && parts.length >= 3 && /^\d{4}$/.test(parts[1])) {
      inc(counts.byRootAno, `${parts[0]}/${parts[1]}`)
    }
    // Árvore Área → Tema só tem GPGJ e Conjuntas (scripts/4_build_wiki.py)
    if (ACERVOS_TEMATICOS.includes(e.acervo)) {
      const areaSlug = slugifyTag(e.area) || SEM_AREA_SLUG
      inc(counts.byArea, `areas/${areaSlug}`)
      const temas = e.temas.map((t) => slugifyTag(t)).filter(Boolean)
      for (const t of new Set(temas.length > 0 ? temas : [SEM_TEMA_SLUG])) inc(counts.byAreaTema, `areas/${areaSlug}/${t}`)
    }
  }
  return counts
}

/**
 * Quantas normas do recorte cabem numa página/pasta da wiki.
 * Devolve null quando o slug não é contável (ex.: "indice", tags): quem chama não marca nada.
 */
export function countForSlug(slug: string, counts: FilterCounts, matchingSlugs: Set<string>, knownSlugs: Set<string>): number | null {
  const s = normalizeSlug(slug)
  if (isNormSlug(s)) {
    if (!knownSlugs.has(s)) return null
    return matchingSlugs.has(s) ? 1 : 0
  }
  const key = folderKey(s)
  if (key === "resolucoes" || key === "conjuntas" || key === "cnmp" || key === "referencia-base") {
    return counts.byRoot.get(key) ?? 0
  }
  if (/^(?:resolucoes|conjuntas|cnmp)\/\d{4}$/.test(key)) return counts.byRootAno.get(key) ?? 0
  if (key === "areas") {
    let n = 0
    for (const v of counts.byArea.values()) n += v
    return n
  }
  const area = key.match(/^areas\/([^/]+)$/)
  if (area) return counts.byArea.get(key) ?? 0
  const tema = key.match(/^areas\/([^/]+)\/([^/]+)$/)
  if (tema) return counts.byAreaTema.get(key) ?? 0
  return null
}
