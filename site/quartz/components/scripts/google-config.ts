// Configuração central do login com Google (Google Identity Services).
// O Client ID é público por natureza (identifica o site, não é segredo). Deixe "" para desligar
// o login: a interface mostra um aviso amigável e nada é carregado do Google.
export const GOOGLE_CLIENT_ID = "564531322228-08g380vid7jktrggjn9sv2v4r8ln2iht.apps.googleusercontent.com"

/** Escopos mínimos: pasta oculta do app no Drive + identificação básica (nome, e-mail, foto). */
export const GOOGLE_SCOPES = "https://www.googleapis.com/auth/drive.appdata openid email profile"
export const DRIVE_APPDATA_SCOPE = "https://www.googleapis.com/auth/drive.appdata"

export const GIS_SCRIPT_URL = "https://accounts.google.com/gsi/client"
/** Arquivo único dentro de spaces=appDataFolder (pasta privada, invisível no Drive do usuário). */
export const DRIVE_FILE_NAME = "mprj-wiki-dados.json"
