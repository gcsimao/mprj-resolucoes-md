/**
 * Radical conservador em português para a busca do Chat IA.
 *
 * Recebe tokens já normalizados (minúsculas, sem acentos) e junta só flexões reais do vocabulário
 * jurídico/administrativo: "arquivar" / "arquivamento" / "arquivado" → "arquiv". É camada de reforço
 * (peso menor) e nunca substitui o casamento exato, de frase ou de sinônimo.
 *
 * Regras de segurança: tokens com menos de 5 letras, com dígitos ou siglas conhecidas ficam como estão;
 * todo corte precisa deixar pelo menos 4 letras de radical; palavras com sentido próprio que colidiriam
 * com outra família ficam bloqueadas no mapa abaixo.
 */

const MIN_TOKEN = 5
const MIN_STEM = 4

// Palavras que NÃO podem cair na família de outra (valor = radical próprio, já sem plural)
const BLOCKED: Record<string, string> = {
  // "requisito" (exigência) ≠ "requisição"/"requisitar" (ato de poder)
  requisito: "requisito",
  requisitos: "requisito",
  // "cargo" (posto) ≠ "carga" (peso, carga de trabalho)
  cargo: "cargo",
  cargos: "cargo",
  carga: "carga",
  cargas: "carga",
  // "pena" (sanção) ≠ "penal" (adjetivo da área)
  penal: "penal",
  penais: "penal",
  // "ativo" ≠ "ato"; "direito" ≠ "diretor"/"diretoria"
  ativo: "ativo",
  ativos: "ativo",
  ativa: "ativa",
  ativas: "ativa",
  direito: "direito",
  direitos: "direito",
  // substantivos que não são particípio do verbo vizinho
  delegado: "delegado",
  delegados: "delegado",
  delegada: "delegado",
  delegadas: "delegado",
  mandado: "mandado",
  mandados: "mandado",
}

// Radicais de verbo que devem cair na família do substantivo ("requisitar" → família de "requisição")
const ALIASES: Record<string, string> = {
  requisit: "requis",
}

// Sufixos do mais longo para o mais curto; [sufixo, substituto]
const SUFFIXES: [string, string][] = [
  ["amento", ""],
  ["imento", ""],
  ["idade", ""],
  ["acao", ""],
  ["icao", ""],
  ["ucao", "ut"],
  ["ismo", ""],
  ["ista", ""],
  ["avel", ""],
  ["ivel", ""],
  ["oria", "or"],
  ["orio", "or"],
  ["ario", ""],
  ["aria", ""],
  ["dora", "dor"],
  ["ando", ""],
  ["endo", ""],
  ["indo", ""],
  ["cao", ""],
  ["ado", ""],
  ["ada", ""],
  ["ido", ""],
  ["ida", ""],
  ["ar", ""],
  ["er", ""],
  ["ir", ""],
]

/** Tira o plural regular, sempre deixando ao menos MIN_STEM letras. */
function singular(tok: string): string {
  const keep = (w: string) => (w.length >= MIN_STEM ? w : tok)
  if (tok.endsWith("oes") || tok.endsWith("aes")) return keep(`${tok.slice(0, -3)}ao`)
  if (tok.endsWith("aos")) return keep(tok.slice(0, -1))
  if (tok.endsWith("eis")) return keep(`${tok.slice(0, -3)}el`)
  if (tok.endsWith("ais")) return keep(`${tok.slice(0, -3)}al`)
  if (tok.endsWith("ois")) return keep(`${tok.slice(0, -3)}ol`)
  if (tok.endsWith("is")) return keep(`${tok.slice(0, -2)}il`)
  if (/[rz]es$/.test(tok)) return keep(tok.slice(0, -2))
  if (tok.endsWith("s") && !/(?:ss|us)$/.test(tok)) return keep(tok.slice(0, -1))
  return tok
}

/** Radical conservador do token (ou o próprio token quando não deve ser reduzido). */
export function stemPt(token: string, protectedKeys?: ReadonlySet<string>): string {
  const tok = token || ""
  if (tok.length < MIN_TOKEN || /[^a-z]/.test(tok)) return tok
  if (protectedKeys?.has(tok)) return tok
  const blocked = BLOCKED[tok]
  if (blocked) return blocked

  let w = singular(tok)
  const blockedSingular = BLOCKED[w]
  if (blockedSingular) return blockedSingular

  for (const [suffix, replacement] of SUFFIXES) {
    if (!w.endsWith(suffix)) continue
    const candidate = w.slice(0, -suffix.length) + replacement
    if (w.length - suffix.length >= MIN_STEM) w = candidate
    break
  }
  return ALIASES[w] ?? w
}

/** Conjunto de radicais das palavras (>= 5 letras) de um texto já normalizado. */
export function stemSet(normalizedText: string, protectedKeys?: ReadonlySet<string>): Set<string> {
  const out = new Set<string>()
  for (const t of normalizedText.split(/[^a-z0-9]+/)) {
    if (t.length >= MIN_TOKEN) out.add(stemPt(t, protectedKeys))
  }
  return out
}

/** Se vale a pena tentar o radical para este token da pergunta (>= 5 letras, só letras). */
export function isStemmable(token: string): boolean {
  return token.length >= MIN_TOKEN && /^[a-z]+$/.test(token)
}
