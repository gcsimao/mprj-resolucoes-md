// Pedaços de interface da conta usados no cabeçalho e na aba "Conta e Dados".
import { initialsOf, type MprjAuthUser } from "./account-types"

/** Avatar redondo: foto do Google (sem enviar referrer) e, se ela falhar, as iniciais. */
export function fillAvatar(box: HTMLElement, user: MprjAuthUser | null) {
  const key = `${user?.picture ?? ""}|${initialsOf(user)}`
  if (box.dataset.avatarKey === key) return
  box.dataset.avatarKey = key
  const initials = document.createElement("span")
  initials.className = "mgp-auth-initials"
  initials.textContent = initialsOf(user)
  if (!user?.picture) {
    box.replaceChildren(initials)
    return
  }
  const img = document.createElement("img")
  img.alt = ""
  img.decoding = "async"
  img.referrerPolicy = "no-referrer"
  img.addEventListener("error", () => box.replaceChildren(initials), { once: true })
  img.src = user.picture
  box.replaceChildren(img)
}

export function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

/** Texto para o usuário a partir do código de erro de auth.signIn(). */
export function signInErrorText(code: string): string {
  switch (code) {
    case "not-configured":
      return "O login com Google ainda não está configurado neste site."
    case "cancelled":
      return "O login não foi concluído. Se a janela do Google não abriu, libere pop-ups para este site e tente de novo."
    case "offline":
      return "Sem internet. Confira a conexão e tente de novo."
    case "no-drive-scope":
      return "Para sincronizar, marque a permissão de dados do aplicativo no Google Drive ao entrar."
    default:
      return "Não foi possível entrar agora. Tente de novo em instantes."
  }
}
