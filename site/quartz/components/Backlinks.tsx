import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"
import style from "./styles/backlinks.scss"
import { resolveRelative, simplifySlug } from "../util/path"
import { i18n } from "../i18n"
import { classNames } from "../util/lang"
import OverflowListFactory from "./OverflowList"
import { concatenateResources } from "../util/resources"

const BACKLINKS_INITIAL_VISIBLE = 6

const backlinksToggleScript = `
document.addEventListener("nav", () => {
  const buttons = document.querySelectorAll(".backlinks .mgp-backlinks-toggle")
  buttons.forEach((btn) => {
    const onClick = () => {
      const container = btn.closest(".backlinks")
      if (!container) return
      const isCollapsed = container.classList.toggle("is-collapsed")
      btn.setAttribute("aria-expanded", String(!isCollapsed))
      const moreLabel = btn.getAttribute("data-more-label") || "Mostrar mais"
      const lessLabel = btn.getAttribute("data-less-label") || "Mostrar menos"
      btn.textContent = isCollapsed ? moreLabel : lessLabel
    }
    btn.addEventListener("click", onClick)
    window.addCleanup(() => btn.removeEventListener("click", onClick))
  })
})
`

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
    const hasOverflowItems = backlinkFiles.length > BACKLINKS_INITIAL_VISIBLE
    const hiddenCount = hasOverflowItems ? backlinkFiles.length - BACKLINKS_INITIAL_VISIBLE : 0
    const moreLabel = `Mostrar mais (+${hiddenCount})`
    return (
      <div class={classNames(displayClass, hasOverflowItems ? "backlinks is-collapsed" : "backlinks")}>
        <h3>{i18n(cfg.locale).components.backlinks.title}</h3>
        <OverflowList>
          {backlinkFiles.length > 0 ? (
            backlinkFiles.map((f, idx) => (
              <li class={hasOverflowItems && idx >= BACKLINKS_INITIAL_VISIBLE ? "mgp-backlink-extra" : undefined}>
                <a href={resolveRelative(fileData.slug!, f.slug!)} class="internal">
                  {f.frontmatter?.title}
                </a>
              </li>
            ))
          ) : (
            <li>{i18n(cfg.locale).components.backlinks.noBacklinksFound}</li>
          )}
        </OverflowList>
        {hasOverflowItems && (
          <button
            type="button"
            class="mgp-backlinks-toggle"
            aria-expanded="false"
            data-more-label={moreLabel}
            data-less-label="Mostrar menos"
          >
            {moreLabel}
          </button>
        )}
      </div>
    )
  }

  Backlinks.css = style
  Backlinks.afterDOMLoaded = concatenateResources(overflowListAfterDOMLoaded, backlinksToggleScript)

  return Backlinks
}) satisfies QuartzComponentConstructor
