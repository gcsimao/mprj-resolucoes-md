// Barra Flutuante de Leitura (FEAT-021): marca-texto em 3 cores, notas, citação formatada e
// "Perguntar à IA" nas páginas de normas e leis. Não renderiza nada no HTML: a barra e o cartão
// são montados por JS direto no <body>, sob demanda (ver scripts/reading-toolbar.inline.ts).
import { QuartzComponent, QuartzComponentConstructor } from "./types"
import style from "./styles/reading-toolbar.scss"
// @ts-ignore
import script from "./scripts/reading-toolbar.inline"

export default (() => {
  const ReadingToolbar: QuartzComponent = () => null

  ReadingToolbar.css = style
  ReadingToolbar.afterDOMLoaded = script
  return ReadingToolbar
}) satisfies QuartzComponentConstructor
