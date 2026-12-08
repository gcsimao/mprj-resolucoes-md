// Motor do Filtro Global do Acervo (FEAT-014). Cada script inline é empacotado à parte, então o
// motor vive em `window.__mprjAcervoFilter`: o primeiro script que chamar getAcervoFilter() cria,
// os demais (cabeçalho, Explorer, PageFind, Ctrl+K, Assistente IA) reaproveitam a mesma instância.
// Mudanças disparam `mprj:filter-change` no document (detail: { state, active, loaded }).
import { loadSharedAiIndex } from "./ai-index-cache"
import {
  AcervoEntry,
  EMPTY_FILTER,
  FilterChip,
  FilterCounts,
  FilterState,
  IndexPayload,
  applyFilter,
  buildCounts,
  buildEntries,
  chipsText,
  countActive,
  countForSlug,
  describeChips,
  normalizeSlug,
  normalizeState,
  sanitizeState,
} from "./acervo-filter"

export const FILTER_STORAGE_KEY = "mprj_acervo_filter_v1"
export const FILTER_CHANGE_EVENT = "mprj:filter-change"

export interface FilterChangeDetail {
  state: FilterState
  active: boolean
  loaded: boolean
}

export interface AcervoFilterApi {
  isActive(): boolean
  isLoaded(): boolean
  getState(): FilterState
  setState(partial: Partial<FilterState>): void
  clear(): void
  /** Carrega o índice (cache compartilhado com o chat) e resolve quando o recorte está pronto. */
  ready(siteBase?: string): Promise<void>
  /** null: sem filtro ativo ou índice ainda não carregado. */
  getMatchingSlugs(): Set<string> | null
  /** null: sem filtro, índice não carregado ou slug fora do índice. */
  matchesSlug(slug: string): boolean | null
  entryFor(slug: string): AcervoEntry | null
  hasStatusFilter(): boolean
  counts(): FilterCounts | null
  countForSlug(slug: string): number | null
  chips(): FilterChip[]
  chipsText(): string
  entries(): AcervoEntry[] | null
  matchingCount(): number | null
  total(): number | null
}

declare global {
  interface Window {
    __mprjAcervoFilter?: AcervoFilterApi
  }
}

function siteBaseFromDom(): string {
  return document.querySelector<HTMLElement>(".mgp-top-header")?.dataset.baseUrl || "."
}

function createEngine(): AcervoFilterApi {
  let state: FilterState = readState()
  let entries: AcervoEntry[] | null = null
  let bySlug = new Map<string, AcervoEntry>()
  let knownSlugs = new Set<string>()
  let matching: AcervoEntry[] | null = null
  let matchingSlugs: Set<string> | null = null
  let counts: FilterCounts | null = null
  let loading: Promise<void> | null = null

  function readState(): FilterState {
    try {
      const raw = sessionStorage.getItem(FILTER_STORAGE_KEY)
      return raw ? sanitizeState(JSON.parse(raw)) : { ...EMPTY_FILTER, situacoes: [], acervos: [] }
    } catch {
      return { ...EMPTY_FILTER, situacoes: [], acervos: [] }
    }
  }

  function writeState() {
    try {
      if (countActive(state) === 0) sessionStorage.removeItem(FILTER_STORAGE_KEY)
      else sessionStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify(state))
    } catch {
      // Sem storage: o filtro vale até fechar a página
    }
  }

  const active = () => countActive(state) > 0

  function recompute() {
    if (!entries) return
    state = normalizeState(state, entries)
    matching = applyFilter(entries, state)
    matchingSlugs = new Set(matching.map((e) => e.slug))
    counts = buildCounts(matching)
  }

  function emit() {
    const detail: FilterChangeDetail = { state: { ...state }, active: active(), loaded: !!entries }
    document.dispatchEvent(new CustomEvent(FILTER_CHANGE_EVENT, { detail }))
  }

  function load(siteBase: string): Promise<void> {
    if (entries) return Promise.resolve()
    if (!loading) {
      const base = !siteBase || siteBase === "." ? "." : siteBase.replace(/\/+$/, "")
      loading = loadSharedAiIndex<IndexPayload>(`${base}/static/ai-index.json`)
        .then((payload) => {
          entries = buildEntries(payload)
          bySlug = new Map(entries.map((e) => [e.slug, e]))
          knownSlugs = new Set(bySlug.keys())
          recompute()
          writeState()
          emit()
        })
        .catch((err) => {
          loading = null
          throw err
        })
    }
    return loading
  }

  return {
    isActive: active,
    isLoaded: () => !!entries,
    getState: () => ({ ...state, situacoes: [...state.situacoes], acervos: [...state.acervos] }),
    setState(partial) {
      state = sanitizeState({ ...state, ...partial })
      recompute()
      writeState()
      emit()
    },
    clear() {
      state = { ...EMPTY_FILTER, situacoes: [], acervos: [] }
      recompute()
      writeState()
      emit()
    },
    ready: (siteBase) => load(siteBase ?? siteBaseFromDom()),
    getMatchingSlugs: () => (active() && matchingSlugs ? matchingSlugs : null),
    matchesSlug(slug) {
      if (!active() || !matchingSlugs) return null
      const s = normalizeSlug(slug)
      if (!knownSlugs.has(s)) return null
      return matchingSlugs.has(s)
    },
    entryFor: (slug) => bySlug.get(normalizeSlug(slug)) ?? null,
    hasStatusFilter: () => state.situacoes.length > 0,
    counts: () => (active() ? counts : null),
    countForSlug(slug) {
      if (!active() || !counts || !matchingSlugs) return null
      return countForSlug(slug, counts, matchingSlugs, knownSlugs)
    },
    chips: () => describeChips(state),
    chipsText: () => chipsText(state),
    entries: () => entries,
    matchingCount: () => (matching ? matching.length : null),
    total: () => (entries ? entries.length : null),
  }
}

export function getAcervoFilter(): AcervoFilterApi {
  if (!window.__mprjAcervoFilter) window.__mprjAcervoFilter = createEngine()
  return window.__mprjAcervoFilter
}

/** Ouve mudanças do filtro com remoção automática na troca de página (SPA). */
export function onFilterChange(cb: (detail: FilterChangeDetail) => void) {
  const handler = (e: Event) => cb((e as CustomEvent<FilterChangeDetail>).detail)
  document.addEventListener(FILTER_CHANGE_EVENT, handler)
  window.addCleanup(() => document.removeEventListener(FILTER_CHANGE_EVENT, handler))
}
