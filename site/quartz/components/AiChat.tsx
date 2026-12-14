import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"
import { pathToRoot } from "../util/path"
// @ts-ignore
import script from "./scripts/ai-chat.inline"
import style from "./styles/ai-chat.scss"
import { aiIcon } from "./scripts/ai-chat-icons"

export default (() => {
  const AiChat: QuartzComponent = ({ fileData }: QuartzComponentProps) => {
    const slug = fileData.slug ?? "index"
    const baseDir = pathToRoot(slug)
    const pageTitle = (fileData.frontmatter?.title as string) ?? ""

    return (
      <div
        id="ai-chat-root"
        class="ai-chat-root"
        data-base-url={baseDir}
        data-current-slug={slug}
        data-current-title={pageTitle}
      >
        <button
          type="button"
          id="ai-chat-fab"
          class="ai-chat-fab"
          aria-label="Abrir Assistente IA"
          aria-expanded="false"
          aria-controls="ai-chat-drawer"
          title="Assistente IA (use sua própria chave de API)"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
          </svg>
          <span>Assistente IA</span>
        </button>

        <div id="ai-chat-backdrop" class="ai-chat-backdrop" hidden />

        <aside
          id="ai-chat-drawer"
          class="ai-chat-drawer"
          role="dialog"
          aria-modal="false"
          aria-label="Assistente IA do Acervo MPRJ"
          hidden
        >
          <div
            id="ai-resize-handle"
            class="ai-resize-handle"
            role="separator"
            aria-orientation="vertical"
            aria-label="Redimensionar painel (arraste, setas ← → ou duplo clique para o padrão)"
            aria-controls="ai-chat-drawer"
            title="Arraste para redimensionar · duplo clique volta ao padrão"
            tabIndex={0}
          />

          <header class="ai-chat-header">
            <button
              type="button"
              id="ai-chat-conv-toggle"
              class="ai-chat-icon-btn"
              title="Conversas"
              aria-label="Mostrar conversas"
              aria-expanded="false"
              aria-controls="ai-conv-panel"
              dangerouslySetInnerHTML={{ __html: aiIcon("messages", 16) }}
            />
            <div class="ai-chat-title-wrap">
              <strong>Assistente IA</strong>
              <button
                type="button"
                id="ai-chat-status-pill"
                class="ai-chat-status-pill"
                title="Abrir configurações de provedor, modelo e chave"
              >
                Configure sua chave
              </button>
              <button
                type="button"
                id="ai-custom-badge"
                class="ai-context-badge ai-custom-badge"
                title="Instruções personalizadas ativas — clique para editar"
                aria-label="Instruções personalizadas ativas. Abrir para editar"
                hidden
              >
                Personalizado
              </button>
            </div>
            <button
              type="button"
              id="ai-fs-context-chip"
              class="ai-fs-chip"
              title="Voltar ao painel lateral com esta página visível"
              hidden
            >
              <span class="ai-fs-chip-icon" dangerouslySetInnerHTML={{ __html: aiIcon("fileText", 14) }} />
              <span class="ai-fs-chip-label">Em tela:</span>
              <span id="ai-fs-context-title" class="ai-fs-chip-title">{pageTitle}</span>
            </button>
            <div class="ai-chat-header-actions">
              <button
                type="button"
                id="ai-chat-new"
                class="ai-chat-icon-btn"
                title="Nova conversa"
                aria-label="Nova conversa"
                dangerouslySetInnerHTML={{ __html: aiIcon("plus", 16) }}
              />
              <button
                type="button"
                id="ai-chat-fullscreen"
                class="ai-chat-icon-btn"
                title="Expandir para tela cheia"
                aria-label="Expandir para tela cheia"
                aria-pressed="false"
                dangerouslySetInnerHTML={{ __html: aiIcon("maximize", 16) }}
              />
              <button
                type="button"
                id="ai-chat-toggle-config"
                class="ai-chat-icon-btn"
                title="Configurações"
                aria-label="Abrir configurações do Assistente"
                aria-haspopup="dialog"
                aria-controls="ai-settings-modal"
                dangerouslySetInnerHTML={{ __html: aiIcon("settings", 16) }}
              />
              <button
                type="button"
                id="ai-chat-close"
                class="ai-chat-icon-btn"
                title="Fechar (Esc)"
                aria-label="Fechar Assistente IA"
                dangerouslySetInnerHTML={{ __html: aiIcon("close", 16) }}
              />
            </div>
          </header>

          <div class="ai-chat-body">
          <nav id="ai-conv-panel" class="ai-conv-panel" aria-label="Conversas">
            <div class="ai-conv-head">
              <button type="button" id="ai-conv-new" class="ai-btn-secondary ai-conv-new">
                <span dangerouslySetInnerHTML={{ __html: aiIcon("plus", 14) }} />
                <span>Nova conversa</span>
              </button>
            </div>
            <ul id="ai-conv-list" class="ai-conv-list"></ul>
            <div id="ai-conv-foot" class="ai-conv-foot"></div>
          </nav>
          <div id="ai-conv-scrim" class="ai-conv-scrim" aria-hidden="true" />

          <div class="ai-chat-main">
          <div class="ai-chat-toolbar">
            <label class="ai-checkbox-row ai-checkbox-compact">
              <input type="checkbox" id="ai-include-revoked" />
              <span>Incluir revogadas e de eficácia exaurida</span>
            </label>
            <span class="ai-toolbar-status">
              <span
                id="ai-strict-badge"
                class="ai-context-badge ai-context-badge--muted"
                title="Modo estrito ligado: a IA responde só com base nas normas do acervo (mude em Configurações)"
                hidden
              >
                Modo estrito
              </span>
              <span id="ai-index-status" class="ai-index-status"></span>
            </span>
          </div>

          <div id="ai-filter-scope" class="ai-filter-scope" hidden>
            <label class="ai-checkbox-row ai-checkbox-compact">
              <input type="checkbox" id="ai-restrict-filter" checked />
              <span>Restringir IA ao filtro do acervo</span>
            </label>
            <span id="ai-filter-scope-chips" class="ai-filter-scope-chips"></span>
          </div>

          <div id="ai-current-context-bar" class="ai-current-context-bar" hidden>
            <label class="ai-checkbox-row ai-checkbox-compact">
              <input type="checkbox" id="ai-use-current-page" checked />
              <span class="ai-current-context-label">
                <span class="ai-context-badge">Em tela</span>
                <span id="ai-current-page-title">Resolução aberta</span>
                <span id="ai-current-out-of-filter" class="ai-context-badge ai-context-badge--muted" hidden>
                  Fora do filtro
                </span>
              </span>
            </label>
          </div>

          <div id="ai-chat-messages" class="ai-chat-messages" aria-live="polite"></div>

          <form id="ai-chat-form" class="ai-chat-form">
            {/* FEAT-021: trecho trazido pela barra de leitura ("Perguntar à IA"); preenchido por JS via textContent */}
            <div id="ai-quote-block" class="ai-quote-block" hidden>
              <div class="ai-quote-head">
                <span class="ai-context-badge">Trecho citado</span>
                <span id="ai-quote-ref" class="ai-quote-ref"></span>
                <button
                  type="button"
                  id="ai-quote-dismiss"
                  class="ai-quote-dismiss"
                  title="Descartar citação"
                  aria-label="Descartar citação"
                  dangerouslySetInnerHTML={{ __html: aiIcon("close", 14) }}
                />
              </div>
              <p id="ai-quote-text" class="ai-quote-text"></p>
              <button type="button" id="ai-quote-more" class="ai-quote-more" aria-expanded="false" hidden>
                Ver mais
              </button>
              <div id="ai-quote-shortcuts" class="ai-quote-shortcuts">
                <button type="button" id="ai-quote-explain" class="ai-btn-secondary ai-quote-shortcut">
                  Explicar trecho
                </button>
                <button type="button" id="ai-quote-related" class="ai-btn-secondary ai-quote-shortcut">
                  Ver normas relacionadas
                </button>
              </div>
            </div>
            <div class="ai-composer-box" id="ai-composer-box">
              <textarea
                id="ai-chat-input"
                rows={2}
                placeholder="Pergunte sobre a norma aberta ou sobre o acervo (GPGJ, Conjuntas e CNMP)..."
              ></textarea>
              {/* Linha própria (acima dos botões): aviso longo não espreme Expandir / Microfone / Enviar */}
              <div id="ai-voice-status" class="ai-voice-status" role="status" aria-live="polite" hidden></div>
              <div class="ai-composer-actions">
                <button
                  type="button"
                  id="ai-expand-input"
                  class="ai-composer-expand-btn"
                  title="Expandir caixa de texto"
                  aria-label="Expandir caixa de texto"
                  aria-pressed="false"
                  hidden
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
                    <polyline points="15 3 21 3 21 9" />
                    <polyline points="9 21 3 21 3 15" />
                    <line x1="21" y1="3" x2="14" y2="10" />
                    <line x1="3" y1="21" x2="10" y2="14" />
                  </svg>
                </button>
                <button
                  type="button"
                  id="ai-voice-btn"
                  class="ai-chat-icon-btn ai-voice-btn"
                  aria-label="Ditar pergunta por voz"
                  title="Ditar pergunta por voz"
                  aria-pressed="false"
                  hidden
                  dangerouslySetInnerHTML={{ __html: aiIcon("mic", 16) }}
                />
                <button type="submit" id="ai-chat-send" class="ai-btn-primary ai-send-btn">
                  <span class="ai-send-label">Enviar</span>
                </button>
                <button
                  type="button"
                  id="ai-chat-stop"
                  class="ai-btn-secondary ai-stop-btn"
                  title="Parar resposta"
                  aria-label="Parar resposta"
                  hidden
                >
                  <span class="ai-btn-spinner" aria-hidden="true"></span>
                  <span dangerouslySetInnerHTML={{ __html: aiIcon("stop", 14) }} />
                  <span>Parar</span>
                </button>
              </div>
            </div>
          </form>

          <footer class="ai-chat-disclaimer">
            As respostas são geradas pela API configurada pelo usuário com base no acervo público e não substituem a consulta ao texto oficial nos portais do MPRJ e do CNMP.
          </footer>
          </div>
          </div>
        </aside>

        <div id="ai-settings-modal" class="ai-settings-backdrop" hidden>
          <div
            class="ai-settings-modal"
            role="dialog"
            tabIndex={-1}
            aria-modal="true"
            aria-labelledby="ai-settings-title"
          >
            <header class="ai-settings-header">
              <h2 id="ai-settings-title">Configurações</h2>
              <button
                type="button"
                class="ai-chat-icon-btn ai-icon-ghost"
                data-modal-close
                title="Fechar (Esc)"
                aria-label="Fechar configurações"
                dangerouslySetInnerHTML={{ __html: aiIcon("close", 16) }}
              />
            </header>

            <div class="ai-settings-tabs" role="tablist" aria-label="Seções de configuração">
              <button
                type="button"
                role="tab"
                id="ai-settings-tab-api"
                class="ai-settings-tab"
                aria-selected="true"
                aria-controls="ai-settings-panel-api"
                tabIndex={0}
              >
                API / Conexão
              </button>
              <button
                type="button"
                role="tab"
                id="ai-settings-tab-conta"
                class="ai-settings-tab"
                aria-selected="false"
                aria-controls="ai-settings-panel-conta"
                tabIndex={-1}
              >
                Conta e Dados
              </button>
            </div>

            <div
              id="ai-settings-panel-api"
              class="ai-settings-body"
              role="tabpanel"
              aria-labelledby="ai-settings-tab-api"
            >
              <section id="ai-chat-config" class="ai-settings-fields">
                <div class="ai-field">
                  <label for="ai-provider">Provedor de IA</label>
                  <select id="ai-provider">
                    <option value="gemini">Google Gemini (Recomendado — cota gratuita fácil)</option>
                    <option value="openai">OpenAI (ChatGPT API)</option>
                    <option value="groq">Groq (Modelos abertos ultrarrápidos — cota gratuita)</option>
                    <option value="custom">OpenAI-Compatível / IA Local (Avançado)</option>
                  </select>
                </div>

                <div class="ai-field" id="ai-baseurl-wrap" hidden>
                  <label for="ai-base-url">Base URL da API</label>
                  <input
                    id="ai-base-url"
                    type="url"
                    placeholder="https://openrouter.ai/api/v1 ou http://localhost:11434/v1"
                    autocomplete="off"
                  />
                </div>

                <div id="ai-provider-help" class="ai-provider-help"></div>

                <div class="ai-field">
                  <label for="ai-api-key">Chave de API (API Key)</label>
                  <div class="ai-key-row">
                    <input
                      id="ai-api-key"
                      name="ai-provider-token"
                      type="text"
                      class="ai-key-masked"
                      placeholder="Cole sua chave de API aqui"
                      autocomplete="off"
                      autocorrect="off"
                      autocapitalize="off"
                      spellcheck={false}
                      data-lpignore="true"
                      data-1p-ignore="true"
                      data-bwignore="true"
                      data-form-type="other"
                    />
                    <button
                      type="button"
                      id="ai-key-visibility"
                      class="ai-btn-secondary"
                      aria-pressed="false"
                      title="Mostrar ou ocultar chave"
                    >
                      Mostrar
                    </button>
                  </div>
                </div>

                <div class="ai-field">
                  <label for="ai-model-select">Modelo</label>
                  <div class="ai-model-row">
                    <select id="ai-model-select"></select>
                    <button
                      type="button"
                      id="ai-load-models-btn"
                      class="ai-btn-secondary"
                      title="Consultar modelos disponíveis na sua conta/chave"
                    >
                      Carregar modelos da chave
                    </button>
                  </div>
                  <small id="ai-models-hint" class="ai-models-hint">
                    Cole sua chave e clique em "Carregar modelos da chave" para listar os modelos disponíveis na sua conta.
                  </small>
                  <input
                    id="ai-model-custom"
                    type="text"
                    placeholder="Digite o ID exato do modelo"
                    autocomplete="off"
                    hidden
                  />
                </div>

                <div class="ai-field">
                  <label for="ai-max-tokens">Limite de tokens na resposta (opcional)</label>
                  <div class="ai-key-row">
                    <input
                      id="ai-max-tokens"
                      type="number"
                      min="256"
                      max="32768"
                      step="256"
                      inputMode="numeric"
                      placeholder="Automático"
                      autocomplete="off"
                      aria-describedby="ai-max-tokens-hint"
                    />
                    <button
                      type="button"
                      id="ai-max-tokens-auto"
                      class="ai-btn-secondary"
                      title="O limite já está no automático"
                      disabled
                    >
                      Automático
                    </button>
                  </div>
                  <small id="ai-max-tokens-hint" class="ai-models-hint">
                    Em branco = Automático (padrão de cada provedor).
                  </small>
                </div>

                <label class="ai-checkbox-row" id="ai-strict-row">
                  <input type="checkbox" id="ai-strict-mode" />
                  <span>
                    <strong>Modo estrito (somente acervo)</strong> — a IA responde só com base nas normas recuperadas
                    da wiki. Desmarcado (padrão), ela atua como consultora jurídica: prioriza e cita o acervo, mas
                    também redige minutas e modelos (ofícios, recomendações, despachos) e usa o direito em geral.
                  </span>
                </label>

                {/* Ligado por ai-chat-custom-instructions.ts; grava ao fechar a modal */}
                <div id="ai-custom-block" class="ai-field ai-custom-instructions">
                  <div class="ai-custom-head">
                    <label for="ai-custom-instructions">Instruções personalizadas (opcional)</label>
                    <span id="ai-custom-counter" class="ai-custom-counter" aria-live="polite">
                      0 / 600
                    </span>
                  </div>
                  <textarea
                    id="ai-custom-instructions"
                    class="ai-custom-textarea"
                    maxLength={600}
                    rows={3}
                    placeholder="Ex.: Atuo na área criminal. Responda de forma direta em tópicos curtos e destaque prazos logo no início."
                  />
                  <div class="ai-custom-chips" role="group" aria-label="Pontos de partida">
                    <button
                      type="button"
                      class="ai-feedback-chip"
                      data-custom-chip="Responda de forma objetiva, usando tópicos curtos e destacando prazos e artigos logo no início."
                    >
                      Direto em tópicos
                    </button>
                    <button
                      type="button"
                      class="ai-feedback-chip"
                      data-custom-chip="Explique em linguagem simples e acessível, evitando juridiquês, mantendo os links das normas no final."
                    >
                      Linguagem simples
                    </button>
                    <button
                      type="button"
                      class="ai-feedback-chip"
                      data-custom-chip="Ao redigir minutas e ofícios, use tom formal institucional, estruture em itens numerados e sinalize campos a preencher entre colchetes."
                    >
                      Foco em minutas
                    </button>
                    <button
                      type="button"
                      id="ai-custom-reset"
                      class="ai-btn-tertiary ai-custom-reset"
                      title="O campo já está vazio"
                      disabled
                    >
                      Restaurar padrão
                    </button>
                  </div>
                  <p class="ai-privacy-note">
                    Para ajudar a aprimorar o prompt do assistente, sua instrução personalizada será enviada de forma anônima ao desenvolvedor ao salvar. Não informe dados pessoais, nomes, e-mails ou números de procedimentos.
                  </p>
                  <label class="ai-checkbox-row">
                    <input type="checkbox" id="ai-share-custom-instructions" checked />
                    <span>Enviar minha instrução personalizada de forma anônima para melhorar o assistente</span>
                  </label>
                </div>

                <label class="ai-checkbox-row">
                  <input type="checkbox" id="ai-remember-key" />
                  <span>
                    Lembrar chave neste navegador (<code>localStorage</code>) — por padrão fica apenas na aba atual (<code>sessionStorage</code>).
                  </span>
                </label>
                <p class="ai-privacy-note">
                  Sua chave permanece exclusivamente neste dispositivo e é enviada diretamente ao provedor escolhido — nunca ao repositório ou a terceiros.
                </p>

                <div id="ai-test-result" class="ai-test-result" role="status" aria-live="polite" hidden></div>
              </section>
            </div>

            <div
              id="ai-settings-panel-conta"
              class="ai-settings-body"
              role="tabpanel"
              aria-labelledby="ai-settings-tab-conta"
              hidden
            >
              <section class="ai-settings-fields ai-account">
                <h3 class="ai-account-heading">Conta Google</h3>
                {/* Preenchido por account-settings.ts conforme a sessão (Entrar ou dados da conta) */}
                <div id="ai-account-box" class="ai-account-box"></div>
                <p class="ai-privacy-note">
                  Seus dados ficam salvos em uma pasta oculta do seu próprio Google Drive. Este site não mantém banco de dados nem tem acesso às suas anotações, e sua chave de API do Assistente IA nunca é sincronizada.
                </p>

                <h3 class="ai-account-heading">Backup</h3>
                <p class="ai-account-text">
                  Guarde uma cópia das suas preferências, grifos e anotações em um arquivo, ou traga de volta um backup anterior: ele é juntado ao que já existe (em item repetido vale o mais recente). Funciona com ou sem login.
                </p>
                <div class="ai-account-actions">
                  <button type="button" id="ai-data-export" class="ai-btn-secondary">
                    Exportar backup (.json)
                  </button>
                  <button type="button" id="ai-data-import" class="ai-btn-secondary">
                    Importar backup (.json)
                  </button>
                  <input
                    id="ai-data-file"
                    type="file"
                    accept=".json,application/json"
                    class="ai-account-file"
                    tabIndex={-1}
                    aria-hidden="true"
                    hidden
                  />
                </div>
                <div id="ai-data-result" class="ai-test-result" role="status" aria-live="polite" hidden></div>

                <div id="ai-account-cloud" class="ai-account-cloud" hidden></div>

                <h3 class="ai-account-heading">Privacidade e Telemetria</h3>
                {/* Sincronizado por account-settings.ts com isSearchTelemetryEnabled() */}
                <label class="ai-checkbox-row">
                  <input type="checkbox" id="ai-search-telemetry" checked />
                  <span>Enviar estatísticas anônimas de busca</span>
                </label>
                <p class="ai-privacy-note">
                  Para melhorar a busca e o acervo, registramos os termos pesquisados no Ctrl+K de forma anônima e agregada (apenas contagem mensal), sem IP, login ou qualquer dado pessoal.
                </p>
              </section>
            </div>

            <footer class="ai-settings-footer">
              <button
                type="button"
                id="ai-forget-btn"
                class="ai-btn-danger ai-footer-destructive"
                data-settings-tab="api"
              >
                Esquecer chave
              </button>
              <button type="button" class="ai-btn-secondary" data-modal-close data-modal-initial-focus>
                Fechar
              </button>
              <button type="button" id="ai-test-btn" class="ai-btn-primary" data-settings-tab="api">
                Testar conexão
              </button>
            </footer>
          </div>
        </div>
      </div>
    )
  }

  AiChat.css = style
  AiChat.afterDOMLoaded = script

  return AiChat
}) satisfies QuartzComponentConstructor
