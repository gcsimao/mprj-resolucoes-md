// Filtro Estruturado do Acervo (FEAT-013) — lógica pura (sem DOM), testada em acervo-filter.test.ts.
// Fonte: static/ai-index.json → `items` (GPGJ, Conjuntas, CNMP) + `referencias` (Referência Base).

export type Situacao = "vigente" | "alterada" | "exaurida" | "revogada"
export type Acervo = "todos" | "gpgj" | "conjuntas" | "cnmp" | "referencia"

export const SITUACOES: readonly Situacao[] = ["vigente", "alterada", "exaurida", "revogada"]

export const ACERVO_LABELS: Record<Exclude<Acervo, "todos">, string> = {
  gpgj: "GPGJ",
  conjuntas: "Conjuntas GPGJ/CGMP",
  cnmp: "CNMP",
  referencia: "Referência Base",
}

export interface IndexItem {
  slug: string
  colecao?: string
  status?: string
  area?: string
  tema?: string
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

/** Registro normalizado usado pela tela (uma lista só, já ordenada do mais recente ao mais antigo). */
export interface AcervoEntry {
  slug: string
  acervo: Exclude<Acervo, "todos">
  titulo: string
  ementa: string
  status: Situacao | null
  area: string
  tema: string
  ano: number | null
  data: string
}

export interface FilterState {
  situacoes: Situacao[]
  acervo: Acervo
  area: string
  tema: string
  ano: string
}

export const EMPTY_FILTER: FilterState = { situacoes: [], acervo: "todos", area: "", tema: "", ano: "" }

export const PAGE_SIZE = 50

const isSituacao = (v: unknown): v is Situacao => SITUACOES.includes(v as Situacao)

function toAcervo(colecao: string | undefined): Exclude<Acervo, "todos" | "referencia"> | null {
  if (colecao === "gpgj" || colecao === "conjuntas" || colecao === "cnmp") return colecao
  return null
}

/** Data de ordenação: data de publicação (AAAA-MM-DD) ou, sem ela, o ano. */
function sortKey(e: AcervoEntry): string {
  if (e.data) return e.data
  return e.ano ? `${e.ano}-00-00` : ""
}

export function buildEntries(payload: IndexPayload): AcervoEntry[] {
  const out: AcervoEntry[] = []
  for (const it of payload.items ?? []) {
    const acervo = toAcervo(it.colecao)
    if (!acervo || !it.slug) continue
    out.push({
      slug: it.slug,
      acervo,
      titulo: (it.titulo ?? it.slug).trim(),
      ementa: (it.ementa ?? "").trim(),
      status: isSituacao(it.status) ? it.status : null,
      area: (it.area ?? "").trim(),
      tema: (it.tema ?? "").trim(),
      ano: typeof it.ano === "number" ? it.ano : null,
      data: (it.data_publicacao ?? "").trim(),
    })
  }
  for (const ref of payload.referencias ?? []) {
    if (!ref.slug) continue
    out.push({
      slug: ref.slug,
      acervo: "referencia",
      titulo: (ref.titulo ?? ref.slug).trim(),
      ementa: (ref.ementa ?? "").trim(),
      status: null,
      area: "",
      tema: "",
      ano: typeof ref.ano === "number" ? ref.ano : null,
      data: "",
    })
  }
  // Mais recentes primeiro; empate → título em ordem natural (estável entre builds)
  out.sort((a, b) => {
    const ka = sortKey(a)
    const kb = sortKey(b)
    if (ka !== kb) return ka < kb ? 1 : -1
    return b.titulo.localeCompare(a.titulo, "pt-BR", { numeric: true })
  })
  return out
}

const byPtBr = (a: string, b: string) => a.localeCompare(b, "pt-BR", { sensitivity: "base" })

/** Áreas não vazias, em ordem alfabética. */
export function listAreas(entries: AcervoEntry[]): string[] {
  const set = new Set<string>()
  for (const e of entries) if (e.area) set.add(e.area)
  return [...set].sort(byPtBr)
}

/** Temas da área escolhida (ou de todas, se nenhuma). */
export function listTemas(entries: AcervoEntry[], area: string): string[] {
  const set = new Set<string>()
  for (const e of entries) {
    if (!e.tema) continue
    if (area && e.area !== area) continue
    set.add(e.tema)
  }
  return [...set].sort(byPtBr)
}

/** Anos com pelo menos uma norma, do mais recente ao mais antigo. */
export function listAnos(entries: AcervoEntry[]): number[] {
  const set = new Set<number>()
  for (const e of entries) if (e.ano) set.add(e.ano)
  return [...set].sort((a, b) => b - a)
}

/** Ao trocar de Área, o Tema só continua se existir nela. */
export function withArea(state: FilterState, entries: AcervoEntry[], area: string): FilterState {
  const tema = state.tema && listTemas(entries, area).includes(state.tema) ? state.tema : ""
  return { ...state, area, tema }
}

/** Liga/desliga uma situação; marcar as 4 equivale a "Todas" (lista vazia). */
export function toggleSituacao(state: FilterState, s: Situacao): FilterState {
  const has = state.situacoes.includes(s)
  const next = has ? state.situacoes.filter((x) => x !== s) : [...state.situacoes, s]
  const ordered = SITUACOES.filter((x) => next.includes(x))
  return { ...state, situacoes: ordered.length === SITUACOES.length ? [] : ordered }
}

export function applyFilter(entries: AcervoEntry[], state: FilterState): AcervoEntry[] {
  const situacoes = new Set(state.situacoes)
  const ano = state.ano ? Number(state.ano) : null
  return entries.filter((e) => {
    if (state.acervo !== "todos" && e.acervo !== state.acervo) return false
    // Referências não têm situação/área/tema: saem quando qualquer um desses filtros está ativo
    if (situacoes.size > 0 && (!e.status || !situacoes.has(e.status))) return false
    if (state.area && e.area !== state.area) return false
    if (state.tema && e.tema !== state.tema) return false
    if (ano !== null && e.ano !== ano) return false
    return true
  })
}

/** Quantos grupos de filtro estão ativos (badge do botão Filtrar). */
export function countActive(state: FilterState): number {
  let n = 0
  if (state.situacoes.length > 0) n++
  if (state.acervo !== "todos") n++
  if (state.area) n++
  if (state.tema) n++
  if (state.ano) n++
  return n
}

/** Lê um estado salvo, descartando qualquer valor fora do esperado. */
export function sanitizeState(raw: unknown): FilterState {
  if (!raw || typeof raw !== "object") return { ...EMPTY_FILTER }
  const r = raw as Record<string, unknown>
  const saved = Array.isArray(r.situacoes) ? r.situacoes.filter(isSituacao) : []
  const situacoes = SITUACOES.filter((s) => saved.includes(s))
  const acervo: Acervo =
    r.acervo === "gpgj" || r.acervo === "conjuntas" || r.acervo === "cnmp" || r.acervo === "referencia"
      ? r.acervo
      : "todos"
  const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : "")
  const ano = /^\d{4}$/.test(str(r.ano)) ? str(r.ano) : ""
  return {
    situacoes: situacoes.length === SITUACOES.length ? [] : situacoes,
    acervo,
    area: str(r.area),
    tema: str(r.tema),
    ano,
  }
}

/** URL do resultado (prettyLinks: false → <slug>.html), relativa à raiz do site. */
export function entryHref(baseDir: string, slug: string): string {
  const clean = slug.replace(/^\/+|\/+$/g, "")
  const base = !baseDir || baseDir === "." ? "." : baseDir.replace(/\/+$/, "")
  return `${base}/${clean}.html`
}
