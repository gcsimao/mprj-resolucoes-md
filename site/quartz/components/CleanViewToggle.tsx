import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"
// @ts-ignore
import script from "./scripts/clean-view.inline"

export default (() => {
  const CleanViewToggle: QuartzComponent = ({ displayClass }: QuartzComponentProps) => {
    return (
      <div id="clean-view-bar" class={`clean-view-bar ${displayClass ?? ""}`} hidden>
        <span id="clean-view-hint" class="clean-view-hint" hidden></span>
        <button
          type="button"
          id="clean-view-btn"
          class="clean-view-btn"
          aria-pressed="false"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
            <circle cx="12" cy="12" r="3" />
          </svg>
          <span>Visualização limpa</span>
        </button>
      </div>
    )
  }

  CleanViewToggle.afterDOMLoaded = script

  return CleanViewToggle
}) satisfies QuartzComponentConstructor
