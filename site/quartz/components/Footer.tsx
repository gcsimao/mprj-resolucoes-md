import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"
import style from "./styles/footer.scss"

interface Options {
  links: Record<string, string>
}

export default ((opts?: Options) => {
  const Footer: QuartzComponent = ({ displayClass }: QuartzComponentProps) => {
    const year = new Date().getFullYear()
    const links = opts?.links ?? {}
    return (
      <footer class={`${displayClass ?? ""}`}>
        <p>
          <strong>Projeto independente</strong>, sem vínculo oficial com o MPRJ · Desenvolvido por{" "}
          <strong>Gustavo C. Simão</strong> © {year}
        </p>
        <p style="font-size: 0.85rem; opacity: 0.85; margin-top: 0.25rem;">
          Código e automação sob licença MIT · Textos normativos de domínio público (o texto com validade jurídica é
          sempre o publicado no portal institucional do MPRJ e no DOe-MPRJ).
        </p>
        <ul>
          {Object.entries(links).map(([text, link]) => (
            <li>
              <a href={link}>{text}</a>
            </li>
          ))}
        </ul>
      </footer>
    )
  }

  Footer.css = style
  return Footer
}) satisfies QuartzComponentConstructor
