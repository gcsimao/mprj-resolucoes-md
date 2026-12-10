// Decisor único das colunas da wiki (FEAT-023). Função pura, sem DOM: quem lê o <html> e aplica as
// classes é syncCompactClasses() em ai-chat-resize.ts. Vale com ou sem painel acoplado; acima de
// 800px não sobra nenhum breakpoint paralelo do Quartz decidindo coluna.
//
// Conta (custom.scss, --ds-shell-col-*): 250 (esq.) + 245 (dir.) + 2 gaps de 20 + padding 2×16.
// - 3 colunas = 567 de moldura + centro confortável ~690 → abaixo de 1260 de sobra some "Nesta página".
// - 2 colunas = 250 + 20 + 32 = 302 de moldura + centro ~740 (tabelas sem corte) → abaixo de 1040
//   some o menu da esquerda, e o centro salta para a sobra inteira (−32 de padding).
// Os controles das colunas recolhidas reaparecem na barra compacta (CompactBar).

/** A partir daqui os painéis laterais acoplam (empurram a página); abaixo, são gavetas. */
export const DESKTOP_MIN = 1024
/** Até aqui vale o layout de celular do Quartz (faixa com hambúrguer + lupa); nada de classe compacta. */
export const MOBILE_MAX = 800
export const COMPACT_RIGHT_BELOW = 1260
export const COMPACT_LEFT_BELOW = 1040
/** Largura do Meu Acervo acoplado (igual a --mgp-notes-width em notes-panel.scss). */
export const NOTES_PANEL_WIDTH = 350
/** Abaixo disto de texto central, o Meu Acervo abre sobreposto em vez de empurrar a página. */
export const NOTES_MIN_CENTER = 560

export interface CompactInput {
  /** Largura visível sem a barra de rolagem (clientWidth do <html>). */
  viewport: number
  /** window.innerWidth: é o que as media queries enxergam. */
  innerWidth: number
  chatOpen: boolean
  fullscreen: boolean
  notesOpen: boolean
  /** Largura atual do painel do Assistente IA. */
  panelWidth: number
}

export interface CompactState {
  /** Meu Acervo aberto como gaveta por cima da página (html.mgp-notes-overlay). */
  notesOverlay: boolean
  /** Sem "Nesta página" (html.ai-compact-right). */
  compactRight: boolean
  /** Sem o menu da esquerda (html.ai-compact-left). */
  compactLeft: boolean
  /** Largura que sobra para a wiki depois dos painéis acoplados. */
  remaining: number
}

export function computeCompactState(input: CompactInput): CompactState {
  const desktop = input.innerWidth >= DESKTOP_MIN
  const chatDocked = input.chatOpen && !input.fullscreen && desktop
  const afterChat = input.viewport - (chatDocked ? input.panelWidth : 0)
  // Tela cheia do chat: o Meu Acervo fica oculto pelo CSS e volta sozinho ao sair dela
  const notesDocked =
    input.notesOpen && desktop && !input.fullscreen && afterChat - NOTES_PANEL_WIDTH >= NOTES_MIN_CENTER
  const remaining = afterChat - (notesDocked ? NOTES_PANEL_WIDTH : 0)
  const wide = input.innerWidth > MOBILE_MAX
  return {
    notesOverlay: input.notesOpen && !notesDocked,
    compactRight: wide && remaining < COMPACT_RIGHT_BELOW,
    compactLeft: wide && remaining < COMPACT_LEFT_BELOW,
    remaining,
  }
}
