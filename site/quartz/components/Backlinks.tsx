import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"
import style from "./styles/backlinks.scss"
import { resolveRelative, simplifySlug } from "../util/path"
import { i18n } from "../i18n"
import { classNames } from "../util/lang"
import OverflowListFactory from "./OverflowList"

interface BacklinksOptions {
  hideWhenEmpty: boolean
  excludeIndexPages?: boolean
}

const defaultOptions: BacklinksOptions = {
  hideWhenEmpty: true,
  excludeIndexPages: true,
}

function isHubOrIndexSlug(rawSlug: string): boolean {
  const s = rawSlug.replace(/^\//, "").replace(/\/$/, "")
  return (
    s === "" ||
    s === "index" ||
    s === "indice" ||
    s === "graph/INDICE" ||
    s === "areas" ||
    s === "temas" ||
    s === "resolucoes" ||
    s === "conjuntas" ||
    s === "cnmp" ||
    s === "referencia-base" ||
    s.endsWith("/index") ||
    /^areas\/.+/.test(s) ||
    /^temas\/.+/.test(s) ||
    /^(?:resolucoes|conjuntas|cnmp)\/\d{4}(?:\/index)?$/.test(s) ||
    /^anos(?:\/\d{4})?(?:\/index)?$/.test(s)
  )
}

export default ((opts?: Partial<BacklinksOptions>) => {
  const options: BacklinksOptions = { ...defaultOptions, ...opts }
  const { OverflowList, overflowListAfterDOMLoaded } = OverflowListFactory()

  const Backlinks: QuartzComponent = ({
    fileData,
    allFiles,
    displayClass,
    cfg,
  }: QuartzComponentProps) => {
    const slug = simplifySlug(fileData.slug!)
    const backlinkFiles = allFiles.filter((file) => {
      if (!file.links?.includes(slug)) return false
      if (options.excludeIndexPages) {
        const srcSlug = simplifySlug(file.slug!)
        if (isHubOrIndexSlug(srcSlug)) return false
      }
      return true
    })
    if (options.hideWhenEmpty && backlinkFiles.length == 0) {
      return null
    }
    return (
      <div class={classNames(displayClass, "backlinks")}>
        <h3>{i18n(cfg.locale).components.backlinks.title}</h3>
        <OverflowList>
          {backlinkFiles.length > 0 ? (
            backlinkFiles.map((f) => (
              <li>
                <a href={resolveRelative(fileData.slug!, f.slug!)} class="internal">
                  {f.frontmatter?.title}
                </a>
              </li>
            ))
          ) : (
            <li>{i18n(cfg.locale).components.backlinks.noBacklinksFound}</li>
          )}
        </OverflowList>
      </div>
    )
  }

  Backlinks.css = style
  Backlinks.afterDOMLoaded = overflowListAfterDOMLoaded

  return Backlinks
}) satisfies QuartzComponentConstructor
