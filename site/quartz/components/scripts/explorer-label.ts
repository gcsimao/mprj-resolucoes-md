// Rótulo curto das normas no menu lateral (Explorer), puro e sem DOM. Só a exibição muda: o título
// completo da página, da busca e da trilha continua o mesmo e vai para o tooltip do item.

const KIND_ABBREVIATIONS: Array<[RegExp, string]> = [
  [/^Resolução\s+Conjunta\b/i, "Res. Conj."],
  [/^Resolução\b/i, "Res."],
  [/^Recomendação\s+Conjunta\b/i, "Recom. Conj."],
  [/^Recomendação\b/i, "Recom."],
  [/^Enunciado\b/i, "Enunc."],
  [/^Instrução\s+Normativa\b/i, "Instr. Norm."],
  [/^Nota\s+Técnica\b/i, "Nota Téc."],
  [/^Portaria\b/i, "Port."],
  [/^Súmula\b/i, "Súm."],
  [/^Emenda\s+Regimental\b/i, "Emenda Reg."],
]

// "<espécie> <órgão(s)> nº <número>/<ano>" — órgãos em maiúsculas, separados por barra (GPGJ/CGMP)
const NORM_TITLE = /^(.+?)\s+([A-Z]{2,}(?:\/[A-Z]{2,})*)\s+n[º°o]\.?\s*(\d[\d.]*\s*\/\s*\d{4})\s*$/

/**
 * "Resolução GPGJ nº 2.814/2026" → "Res. 2.814/2026"
 * "Resolução Conjunta GPGJ/CGMP nº 56/2025" → "Res. Conj. 56/2025"
 * "Resolução CNMP nº 174/2017" → "Res. CNMP 174/2017"
 * "Recomendação CNMP nº 54/2017" → "Recom. CNMP 54/2017"
 * Qualquer outro título (pastas, áreas, temas, Legislação Estruturante) volta intacto.
 */
export function abbreviateNormTitle(title: string): string {
  const text = (title ?? "").trim()
  const m = text.match(NORM_TITLE)
  if (!m) return title
  const [, kind, organ, number] = m
  const abbr = KIND_ABBREVIATIONS.find(([re]) => re.test(kind))
  if (!abbr || kind.replace(abbr[0], "").trim() !== "") return title
  const compactNumber = number.replace(/\s+/g, "")
  // Órgãos do MPRJ ficam implícitos (a pasta-mãe já diz o acervo); os demais (CNMP) aparecem
  const showOrgan = /CNMP/.test(organ) ? " CNMP" : ""
  return `${abbr[1]}${showOrgan} ${compactNumber}`
}

/** Só abrevia páginas de norma (arquivos dentro de resolucoes/, conjuntas/ ou cnmp/). */
export function explorerLabel(slug: string, title: string): { label: string; tooltip: string | null } {
  if (!/^(?:resolucoes|conjuntas|cnmp)\/\d{4}\/[^/]+$/.test(slug)) return { label: title, tooltip: null }
  const label = abbreviateNormTitle(title)
  return { label, tooltip: label !== title ? title : null }
}
