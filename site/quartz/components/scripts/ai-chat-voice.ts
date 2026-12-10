// Ditado por voz (pt-BR) no composer do Assistente IA.
// Motor 1: ditado ao vivo do navegador (SpeechRecognition / webkitSpeechRecognition).
// Motor 2: gravação (MediaRecorder) + transcrição pela API já configurada no chat; entra sozinho
//          quando o Motor 1 não existe ou falha com "network" / "service-not-allowed" (ex.: Brave).
// O módulo não toca no DOM ao ser carregado: as funções puras abaixo são testáveis em Node.

import { aiIcon } from "./ai-chat-icons"

type OnFn = (el: EventTarget | null, evt: string, fn: EventListenerOrEventListenerObject) => void

export interface VoiceConfig {
  provider: string
  apiKey: string
  model: string
  /** Raiz da API no estilo OpenAI (ex.: https://api.openai.com/v1), sem barra no fim. */
  baseUrl: string
}

export const MSG_NO_ENGINE =
  "Seu navegador não suporta ditado nativo; configure uma chave Gemini, Groq ou OpenAI nas Configurações para transcrever áudio."
export const MSG_MIC_DENIED = "Permissão de microfone negada no navegador."
const MSG_NO_MIC = "Nenhum microfone encontrado."
const TRANSCRIBE_PROMPT =
  "Transcreva fielmente este áudio em português brasileiro, com pontuação adequada e grafia correta de termos e siglas jurídicas (como MPRJ, CNMP, GPGJ, PIC, IC, NF). Retorne apenas a transcrição, sem comentários."

/** Teto de uma gravação: evita estourar o limite de tamanho das APIs de transcrição. */
export const MAX_RECORDING_MS = 120_000

// ---------- Funções puras ----------

// Sem lookbehind (navegadores antigos quebrariam o script inteiro): o separador anterior é capturado e devolvido.
const SIGLAS: Array<[RegExp, string]> = [
  [/(^|[^\p{L}\p{N}])m\s*p\s*r\s*j(?![\p{L}\p{N}])/giu, "MPRJ"],
  [/(^|[^\p{L}\p{N}])c\s*n\s*m\s*p(?![\p{L}\p{N}])/giu, "CNMP"],
  [/(^|[^\p{L}\p{N}])g\s*p\s*g\s*j(?![\p{L}\p{N}])/giu, "GPGJ"],
]

/** "mp rj" → "MPRJ", "cn mp" → "CNMP", "gp gj" → "GPGJ"; o resto do texto fica como veio. */
export function normalizeSiglas(text: string): string {
  let out = text
  for (const [re, sigla] of SIGLAS) out = out.replace(re, (_m, before: string) => before + sigla)
  return out
}

/** Junta o que já estava na caixa com o ditado (trecho final + trecho ainda parcial). */
export function mergeDictation(base: string, finalText: string, interimText: string): string {
  const spoken = [finalText, interimText]
    .map((s) => s.trim())
    .filter(Boolean)
    .join(" ")
  if (!spoken) return base
  if (!base.trim()) return spoken
  return /\s$/.test(base) ? base + spoken : `${base} ${spoken}`
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`
}

const RECORDER_MIMES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]

/** Primeiro formato aceito pelo navegador; "" = deixar o MediaRecorder escolher. */
export function pickRecorderMime(isSupported: (mime: string) => boolean): string {
  for (const mime of RECORDER_MIMES) {
    try {
      if (isSupported(mime)) return mime
    } catch {
      // segue para o próximo formato
    }
  }
  return ""
}

export function baseMime(mime: string): string {
  return (mime || "").split(";")[0].trim().toLowerCase() || "audio/webm"
}

export function fileNameForMime(mime: string): string {
  const base = baseMime(mime)
  if (base.includes("mp4") || base.includes("m4a") || base.includes("aac")) return "ditado.m4a"
  if (base.includes("ogg")) return "ditado.ogg"
  if (base.includes("wav")) return "ditado.wav"
  if (base.includes("mpeg") || base.includes("mp3")) return "ditado.mp3"
  return "ditado.webm"
}

/** Há como transcrever com a configuração atual do chat? */
export function canTranscribe(cfg: VoiceConfig): boolean {
  if (cfg.provider === "gemini") return Boolean(cfg.apiKey && cfg.model)
  if (cfg.provider === "openai" || cfg.provider === "groq") return Boolean(cfg.apiKey)
  if (cfg.provider === "custom") return Boolean(cfg.baseUrl)
  return false
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ""
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

/** Mensagem curta para o usuário: nunca inclui a chave nem o corpo bruto da resposta. */
function httpErrorMessage(status: number): string {
  if (status === 401 || status === 403) return "A chave de API foi recusada ao transcrever o áudio."
  if (status === 413) return "Áudio longo demais para transcrever; grave um trecho menor."
  if (status === 429) return "Limite de uso do provedor atingido; tente de novo em instantes."
  if (status === 404 || status === 400) return "Este provedor ou modelo não aceita transcrição de áudio."
  return `Não foi possível transcrever o áudio (erro ${status}).`
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>

async function safeFetch(fetchImpl: FetchFn, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchImpl(url, init)
  } catch (err) {
    if ((err as { name?: string })?.name === "AbortError") throw err
    throw new Error("Falha de rede ao transcrever o áudio.")
  }
}

async function transcribeGemini(blob: Blob, cfg: VoiceConfig, signal: AbortSignal | undefined, fetchImpl: FetchFn) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`
  const res = await safeFetch(fetchImpl, url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": cfg.apiKey },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [
            { text: TRANSCRIBE_PROMPT },
            { inlineData: { mimeType: baseMime(blob.type), data: await blobToBase64(blob) } },
          ],
        },
      ],
      generationConfig: { temperature: 0 },
    }),
    signal,
  })
  if (!res.ok) throw new Error(httpErrorMessage(res.status))
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
  }
  return (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("")
}

async function transcribeOpenAiStyle(
  blob: Blob,
  cfg: VoiceConfig,
  models: string[],
  signal: AbortSignal | undefined,
  fetchImpl: FetchFn,
) {
  const url = `${cfg.baseUrl.replace(/\/+$/, "")}/audio/transcriptions`
  let lastStatus = 0
  for (const model of models) {
    const body = new FormData()
    body.append("file", blob, fileNameForMime(blob.type))
    body.append("model", model)
    body.append("language", "pt")
    const res = await safeFetch(fetchImpl, url, {
      method: "POST",
      headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {},
      body,
      signal,
    })
    if (res.ok) {
      const data = (await res.json()) as { text?: string }
      return data.text ?? ""
    }
    lastStatus = res.status
    // Modelo indisponível nesse servidor/conta: tenta o próximo da lista
    if (res.status !== 400 && res.status !== 404) break
  }
  throw new Error(httpErrorMessage(lastStatus))
}

/** Envia o áudio ao provedor configurado no chat e devolve o texto (com as siglas normalizadas). */
export async function transcribeAudio(
  blob: Blob,
  cfg: VoiceConfig,
  signal?: AbortSignal,
  fetchImpl: FetchFn = (input, init) => fetch(input, init),
): Promise<string> {
  let text: string
  if (cfg.provider === "gemini") {
    text = await transcribeGemini(blob, cfg, signal, fetchImpl)
  } else if (cfg.provider === "groq") {
    text = await transcribeOpenAiStyle(blob, cfg, ["whisper-large-v3-turbo"], signal, fetchImpl)
  } else {
    text = await transcribeOpenAiStyle(blob, cfg, ["gpt-4o-mini-transcribe", "whisper-1"], signal, fetchImpl)
  }
  return normalizeSiglas(text.trim())
}

// ---------- Controle do botão (DOM) ----------

// A lib DOM do TypeScript não traz a Web Speech API: tipos mínimos, só do que é usado aqui.
interface SpeechResultLike {
  isFinal: boolean
  [index: number]: { transcript: string } | undefined
}
interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((e: { results: ArrayLike<SpeechResultLike> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike

function getRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor
    webkitSpeechRecognition?: SpeechRecognitionCtor
  }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

function canRecord(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    typeof MediaRecorder !== "undefined"
  )
}

// O ditado ao vivo falhou nesta sessão (ex.: Brave): os próximos cliques vão direto para a gravação.
let liveEngineBroken = false

export interface VoiceInputOptions {
  input: HTMLTextAreaElement
  button: HTMLButtonElement
  statusEl: HTMLElement | null
  getConfig: () => VoiceConfig
  on: OnFn
}

export interface VoiceInput {
  supported: boolean
  /** Ouvindo, gravando, pedindo permissão ou transcrevendo. */
  isActive(): boolean
  toggle(): void
  /** Encerra e aproveita o que foi captado (consolida o texto / transcreve a gravação). */
  stop(): void
  /** Interrompe na hora, descarta a gravação e libera o microfone. */
  cancel(): void
  setBusy(busy: boolean): void
  dispose(): void
}

type Mode = "idle" | "live" | "recording" | "transcribing"

export function createVoiceInput(opts: VoiceInputOptions): VoiceInput {
  const { input, button, statusEl, getConfig, on } = opts
  const supported = getRecognitionCtor() !== null || canRecord()

  let mode: Mode = "idle"
  let busy = false
  let disposed = false
  let starting = false // aguardando a permissão do microfone
  let session = 0 // muda a cada cancelamento: respostas atrasadas de sessões antigas são ignoradas

  let recognition: SpeechRecognitionLike | null = null
  let liveBase = ""
  let liveFinal = ""
  let liveInterim = ""
  let liveEndGuard: number | null = null

  let stream: MediaStream | null = null
  let recorder: MediaRecorder | null = null
  let chunks: Blob[] = []
  let recordStartedAt = 0
  let recordTimer: number | null = null
  let transcribeAbort: AbortController | null = null
  let statusTimer: number | null = null

  function setStatus(text: string, kind: "info" | "error" = "info", autoHideMs = 0) {
    if (statusTimer !== null) {
      window.clearTimeout(statusTimer)
      statusTimer = null
    }
    if (!statusEl) return
    statusEl.textContent = text
    statusEl.title = text // linha única com reticências: o texto inteiro fica na dica
    statusEl.classList.toggle("is-error", kind === "error" && text !== "")
    statusEl.hidden = text === ""
    if (text && autoHideMs > 0) {
      statusTimer = window.setTimeout(() => {
        statusTimer = null
        setStatus("")
      }, autoHideMs)
    }
  }

  const showError = (text: string) => setStatus(text, "error", 8000)

  function render() {
    const capturing = mode === "live" || mode === "recording"
    const transcribing = mode === "transcribing"
    button.classList.toggle("is-recording", capturing)
    button.classList.toggle("is-transcribing", transcribing)
    button.setAttribute("aria-pressed", String(capturing))
    button.disabled = transcribing || (busy && mode === "idle")
    const label = capturing
      ? "Parar ditado"
      : transcribing
        ? "Transcrevendo áudio..."
        : busy
          ? "Aguarde a resposta terminar para ditar"
          : "Ditar pergunta por voz"
    button.title = label
    button.setAttribute("aria-label", label)
    button.innerHTML = aiIcon(capturing ? "micOff" : "mic", 16) // SVG estático
  }

  function writeInput(value: string) {
    input.value = value
    try {
      input.setSelectionRange(value.length, value.length)
    } catch {
      // campo sem seleção disponível: segue sem mover o cursor
    }
    input.scrollTop = input.scrollHeight
    input.dispatchEvent(new Event("input", { bubbles: true })) // auto-grow e botão Expandir
  }

  // ----- Motor 1: ditado ao vivo -----

  function clearLiveEndGuard() {
    if (liveEndGuard !== null) {
      window.clearTimeout(liveEndGuard)
      liveEndGuard = null
    }
  }

  /**
   * Fim do ditado ao vivo (pedido pelo usuário ou encerrado sozinho pelo navegador após silêncio):
   * consolida o trecho parcial pendente e SEMPRE devolve o botão ao estado normal.
   */
  function finishLive(rec: SpeechRecognitionLike, fallbackToRecorder: boolean) {
    if (recognition !== rec) return // já cancelado ou finalizado
    recognition = null
    clearLiveEndGuard()
    rec.onresult = null
    rec.onerror = null
    rec.onend = null
    if (liveInterim) {
      writeInput(mergeDictation(liveBase, normalizeSiglas(`${liveFinal} ${liveInterim}`.trim()), ""))
    }
    liveInterim = ""
    mode = "idle"
    render()
    if (statusEl && !statusEl.classList.contains("is-error")) setStatus("")
    if (fallbackToRecorder && !disposed) void startRecording()
  }

  function startLive(Ctor: SpeechRecognitionCtor) {
    let rec: SpeechRecognitionLike
    try {
      rec = new Ctor()
    } catch {
      liveEngineBroken = true
      void startRecording()
      return
    }
    rec.lang = "pt-BR"
    rec.continuous = true
    rec.interimResults = true
    liveBase = input.value
    liveFinal = ""
    liveInterim = ""
    let fallback = false

    rec.onresult = (e) => {
      if (recognition !== rec) return
      let fin = ""
      let inter = ""
      for (let i = 0; i < e.results.length; i++) {
        const result = e.results[i]
        const transcript = result?.[0]?.transcript ?? ""
        if (result?.isFinal) fin += `${transcript} `
        else inter += transcript
      }
      liveFinal = normalizeSiglas(fin.trim())
      liveInterim = inter.trim()
      writeInput(mergeDictation(liveBase, liveFinal, liveInterim))
    }
    rec.onerror = (e) => {
      if (recognition !== rec) return
      if (e.error === "network" || e.error === "service-not-allowed") {
        liveEngineBroken = true
        fallback = true
      } else if (e.error === "not-allowed") {
        showError(MSG_MIC_DENIED)
      } else if (e.error === "audio-capture") {
        showError(MSG_NO_MIC)
      }
      // "no-speech" e "aborted": silêncio ou parada normal, sem aviso
    }
    rec.onend = () => finishLive(rec, fallback)

    recognition = rec
    mode = "live"
    render()
    setStatus("Ouvindo…")
    try {
      rec.start()
    } catch {
      finishLive(rec, false)
    }
  }

  // ----- Motor 2: gravação + transcrição -----

  function releaseStream() {
    stream?.getTracks().forEach((t) => t.stop()) // apaga o indicador de microfone da aba
    stream = null
  }

  function clearRecordTimer() {
    if (recordTimer !== null) {
      window.clearInterval(recordTimer)
      recordTimer = null
    }
  }

  async function startRecording() {
    if (starting || mode !== "idle") return
    if (!canRecord() || !canTranscribe(getConfig())) {
      setStatus(MSG_NO_ENGINE, "error", 12000)
      return
    }
    starting = true
    const ticket = session
    let acquired: MediaStream
    try {
      acquired = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (err) {
      starting = false
      if (ticket !== session || disposed) return
      const name = (err as { name?: string })?.name
      if (name === "NotAllowedError" || name === "SecurityError") showError(MSG_MIC_DENIED)
      else if (name === "NotFoundError" || name === "OverconstrainedError") showError(MSG_NO_MIC)
      else showError("Não foi possível acessar o microfone.")
      return
    }
    starting = false
    if (ticket !== session || disposed) {
      acquired.getTracks().forEach((t) => t.stop()) // cancelado enquanto pedia a permissão
      return
    }
    stream = acquired
    const mime = pickRecorderMime((m) => MediaRecorder.isTypeSupported(m))
    let rec: MediaRecorder
    try {
      rec = mime ? new MediaRecorder(acquired, { mimeType: mime }) : new MediaRecorder(acquired)
    } catch {
      releaseStream()
      showError("Este navegador não conseguiu iniciar a gravação.")
      return
    }
    chunks = []
    rec.ondataavailable = (e: BlobEvent) => {
      if (e.data && e.data.size > 0) chunks.push(e.data)
    }
    rec.onstop = () => {
      if (recorder !== rec) return // gravação descartada (cancel)
      recorder = null
      const blob = new Blob(chunks, { type: rec.mimeType || mime || "audio/webm" })
      chunks = []
      void transcribe(blob)
    }
    recorder = rec
    recordStartedAt = Date.now()
    mode = "recording"
    render()
    setStatus(`Gravando ${formatElapsed(0)}`)
    recordTimer = window.setInterval(() => {
      const elapsed = Date.now() - recordStartedAt
      setStatus(`Gravando ${formatElapsed(elapsed)}`)
      if (elapsed >= MAX_RECORDING_MS) stopRecording()
    }, 500)
    try {
      rec.start()
    } catch {
      cancel()
      showError("Este navegador não conseguiu iniciar a gravação.")
    }
  }

  function stopRecording() {
    const rec = recorder
    if (!rec || mode !== "recording") return
    clearRecordTimer()
    mode = "transcribing"
    render()
    setStatus("Transcrevendo…")
    try {
      rec.stop() // dispara onstop → transcribe()
    } catch {
      recorder = null
      mode = "idle"
      render()
      setStatus("")
    }
    releaseStream()
  }

  async function transcribe(blob: Blob) {
    const ticket = session
    const finish = () => {
      if (ticket !== session) return
      transcribeAbort = null
      mode = "idle"
      render()
    }
    if (blob.size === 0) {
      finish()
      showError("Nenhum áudio foi gravado; tente de novo.")
      return
    }
    const abort = new AbortController()
    transcribeAbort = abort
    try {
      const text = await transcribeAudio(blob, getConfig(), abort.signal)
      if (ticket !== session) return
      finish()
      if (text) {
        writeInput(mergeDictation(input.value, text, ""))
        setStatus("")
      } else {
        showError("Não consegui entender o áudio; tente de novo.")
      }
    } catch (err) {
      if (ticket !== session) return
      finish()
      showError(err instanceof Error && err.message ? err.message : "Não foi possível transcrever o áudio.")
    }
  }

  // ----- API -----

  const isActive = () => mode !== "idle" || starting

  function stop() {
    if (mode === "live" && recognition) {
      const rec = recognition
      try {
        rec.stop() // o navegador entrega o último trecho e dispara onend → finishLive
      } catch {
        finishLive(rec, false)
        return
      }
      // Rede de segurança: se o onend não vier, o botão não fica preso em "gravando"
      clearLiveEndGuard()
      liveEndGuard = window.setTimeout(() => finishLive(rec, false), 1500)
    } else if (mode === "recording") {
      stopRecording()
    }
  }

  function cancel() {
    if (!isActive()) return
    session++
    starting = false
    if (recognition) {
      const rec = recognition
      recognition = null
      clearLiveEndGuard()
      rec.onresult = null
      rec.onerror = null
      rec.onend = null
      try {
        rec.abort()
      } catch {
        // já encerrado
      }
    }
    liveInterim = ""
    clearRecordTimer()
    if (recorder) {
      const rec = recorder
      recorder = null // o onstop vê a troca e descarta o áudio
      try {
        if (rec.state !== "inactive") rec.stop()
      } catch {
        // já encerrado
      }
    }
    chunks = []
    releaseStream()
    transcribeAbort?.abort()
    transcribeAbort = null
    mode = "idle"
    render()
    setStatus("")
  }

  function toggle() {
    if (!supported || disposed || starting || mode === "transcribing") return
    if (mode === "live" || mode === "recording") {
      stop()
      return
    }
    if (busy) return
    setStatus("")
    const Ctor = getRecognitionCtor()
    if (Ctor && !liveEngineBroken) startLive(Ctor)
    else void startRecording()
  }

  function setBusy(next: boolean) {
    if (busy === next) return
    busy = next
    render()
  }

  function dispose() {
    cancel()
    disposed = true
    if (statusTimer !== null) {
      window.clearTimeout(statusTimer)
      statusTimer = null
    }
  }

  button.hidden = !supported
  if (supported) {
    render()
    on(button, "click", () => toggle())
  }

  return { supported, isActive, toggle, stop, cancel, setBusy, dispose }
}
