import { QuartzComponentConstructor, QuartzComponentProps } from "./types"
import { classNames } from "../util/lang"

// Aviso discreto no pé da barra lateral esquerda. Estilo em custom.scss (.mgp-sidebar-disclaimer):
// some no modo compacto do Assistente IA (ai-compact-left), no mobile e na impressão.
function SidebarDisclaimer({ displayClass }: QuartzComponentProps) {
  return (
    <p class={classNames(displayClass, "mgp-sidebar-disclaimer")}>
      Projeto independente · sem vínculo oficial com o MPRJ
    </p>
  )
}

export default (() => SidebarDisclaimer) satisfies QuartzComponentConstructor
