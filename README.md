# Resoluções GPGJ do MPRJ em Markdown

> **AVISO LEGAL:** Este repositório é uma **iniciativa independente** de organização de dados públicos em formato aberto, **sem qualquer vínculo oficial com o Ministério Público do Estado do Rio de Janeiro (MPRJ)**, desenvolvido por **Gustavo C. Simão**. O texto oficial com validade jurídica é **sempre** o publicado no [portal institucional do MPRJ](https://www.mprj.mp.br/servicos/consulta-juridica/resolucoes/consulta-de-resolucoes) e no Diário Oficial Eletrônico do Ministério Público (DOe-MPRJ). Os textos das resoluções são atos oficiais de domínio público (Lei nº 9.610/1998, art. 8º, IV); a licença [MIT](./LICENSE) aplica-se exclusivamente aos scripts e à infraestrutura de automação deste projeto.

Base pública, estruturada e autoatualizável das **Resoluções da Procuradoria-Geral de Justiça (GPGJ) do MPRJ** em arquivos Markdown individuais com frontmatter YAML, grafo bidirecional de alterações/revogações, **wiki interativa em Quartz 4 com Assistente IA (BYOK)** e pipelines automatizados via GitHub Actions.

- **Wiki navegável (GitHub Pages):** https://gcsimao.github.io/mprj-resolucoes-md/ *(busca full-text, grafo local otimizado de alterações/revogações, backlinks limpos, filtros por status/área/tema/ano e Chat IA com chave própria)*

---

## Estrutura do Repositório (Arquitetura Multi-Acervo)

```text
.
├── .github/workflows/
│   ├── sync.yml                 # Sincronização diária (seg–sex às 09:00 BRT)
│   └── deploy.yml               # Build otimizado do Quartz 4 + deploy no GitHub Pages
├── docs/DISCOVERY.md            # Diagnóstico técnico da API Liferay JSONWS do MPRJ
├── data/
│   ├── state.json               # Índice mestre (metadados, URLs, SHA-256, checkpoint)
│   └── erros.json               # Registro de falhas de download ou PDFs que exigem OCR
├── resolucoes/                  # Resoluções GPGJ (res-0001.md .. res-2814.md)
├── conjuntas/                   # Resoluções Conjuntas GPGJ/CGMP, GPGJ/PRE (em preparação: conj-XXXX.md)
├── cnmp/                        # Resoluções do CNMP (em preparação: cnmp-XXXX.md)
├── referencia-base/             # Legislação estruturante — CF/88, Lei 8.625/93, LC 106/03 (em preparação)
├── graph/
│   ├── INDICE.md                # Tabela única (mais recente → mais antiga) com taxonomia
│   └── relacoes.json            # Grafo completo (nós e arestas altera/revoga)
├── site/                        # Quartz 4 (Design System MGP Pro, Graph Local, Chat IA BYOK)
├── iniciar.bat                  # Atalho Windows para abrir a wiki em http://localhost:8080
├── sincronizar.bat              # Atalho Windows para sincronizar localmente e fazer push
└── scripts/
    ├── common.py                # Registro central COLLECTIONS, YAML, slugs e normalização
    ├── 1_sync.py                # Coleta via API JSONWS (--collection gpgj|conjuntas)
    ├── 2_build_md.py            # Conversão PDF/HTML → Markdown estruturado (pymupdf4llm)
    ├── 3_link_graph.py          # Grafo bidirecional de vigência + geração de graph/*
    ├── 4_build_ai_index.py      # Gera static/ai-index.json compacto para o Chat IA (RAG)
    ├── 4_build_wiki.py          # Gera site/content/ com links internos, pílulas e callouts
    └── validate.py              # Validação de YAML, corpo, bidirecionalidade e idempotência
```

### Frontmatter, Grafo Local e Backlinks

Cada arquivo em `resolucoes/res-XXXX.md` contém frontmatter YAML padronizado (`numero`, `ano`, `data_publicacao`, `status`, `ementa`, `area`, `tema`, `assunto`, `altera`, `alterada_por`, `revoga`, `revogada_por`, `texto_compilado`, `precisa_ocr`, `fonte_url`, `hash_origem`).

- **Precedência oficial de vigência:** a situação retornada pela API do MPRJ tem precedência soberana (`vigente`, `alterada`, `revogada`, `inexistente`).
- **Grafo Local otimizado:** na wiki Quartz, o grafo global está desativado (`enableGlobalGraph: false`) e páginas-índice (`index`, `indice`, `areas/*`, índices anuais) são excluídas tanto do Grafo Local (`depth: 1`) quanto dos Backlinks — exibindo apenas as conexões diretas entre normas.

---

## Assistente IA (Chat BYOK — 100% no Navegador)

A wiki conta com um botão flutuante **Assistente IA** (canto inferior direito) que funciona **100% client-side**, sem servidor backend:

- **Provedores prontos (com passo a passo para gerar chave):**
  - **Google Gemini (Recomendado — cota gratuita):** `gemini-2.5-flash`, `gemini-2.5-pro`, `gemini-2.5-flash-lite` ([Google AI Studio](https://aistudio.google.com/apikey))
  - **OpenAI:** `gpt-4o-mini`, `gpt-4.1-mini`, `gpt-4.1` ([OpenAI Platform](https://platform.openai.com/api-keys))
  - **Groq (cota gratuita):** `llama-3.3-70b-versatile`, `openai/gpt-oss-20b` ([Groq Console](https://console.groq.com/keys))
  - **OpenAI-Compatível / IA Local:** OpenRouter, Ollama (`http://localhost:11434/v1`) ou qualquer servidor compatível, além da opção **"Outro modelo"** em todos os provedores.
- **Privacidade da chave:** armazenada apenas em `sessionStorage` por padrão (apagada ao fechar a aba), com opção explícita para `localStorage` e botão **Esquecer chave**. A chave nunca sai do dispositivo além da chamada direta à API escolhida.
- **RAG consciente de vigência:** ao abrir o chat pela primeira vez, carrega sob demanda `static/ai-index.json`, aplica busca léxica ponderada (ignorando revogadas por padrão, com checkbox para incluí-las), expande automaticamente normas em `alterada_por` / `revogada_por`, busca o texto integral das top 4 normas no próprio site e retorna respostas fundamentadas com links clicáveis internos.

---

## Como Consultar esta Base usando IA Externa (CLI / Editor)

1. Comece por [`graph/INDICE.md`](./graph/INDICE.md) filtrando por **Área**, **Tema**, **Assunto** ou **Ementa**.
2. Abra a resolução desejada (`resolucoes/res-XXXX.md`) e verifique o campo `status` e o bloco `> **Situação normativa:**`.
3. Siga os links de `alterada_por` e `revogada_por` para conferir redações posteriores ou revogações.
4. Use [`graph/relacoes.json`](./graph/relacoes.json) para consultas programáticas e análises de impacto normativo.

---

## Como Outros Ministérios Públicos Podem Adaptar este Projeto

1. Faça um **fork** deste repositório.
2. Adapte `scripts/1_sync.py` (e o registro `COLLECTIONS` em `scripts/common.py`) para a API ou listagem HTML do portal da sua instituição.
3. Os demais scripts (`2_build_md.py`, `3_link_graph.py`, `4_build_ai_index.py`, `4_build_wiki.py`, `validate.py`) e os workflows funcionam de forma agnóstica à fonte.

---

## Execução Local e Automação

### Atalhos no Windows (`.bat`)

- **`iniciar.bat`**: gera `ai-index.json` + `site/content/` atualizados e abre a wiki Quartz 4 localmente em `http://localhost:8080`.
- **`sincronizar.bat`**: executa a sincronização incremental (`1_sync.py --incremental` → `2_build_md.py` → `3_link_graph.py` → `validate.py`) a partir da sua máquina no Brasil e faz `git commit` + `git push` apenas se houver alterações (o push dispara automaticamente o `deploy.yml` no GitHub Pages).

### Rodar manualmente via terminal

```bash
python -m venv .venv
# Windows: .venv\Scripts\activate | Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt

# Coleta (--pilot | --incremental | --full) e coleção (--collection gpgj)
python scripts/1_sync.py --incremental
python scripts/2_build_md.py
python scripts/3_link_graph.py
python scripts/4_build_ai_index.py
python scripts/validate.py --check-idempotency

# Build e preview local da Wiki Quartz 4
python scripts/4_build_wiki.py
cd site && npm ci && NODE_OPTIONS="--max-old-space-size=4096" node ./quartz/bootstrap-cli.mjs build --serve
```

### Workflows no GitHub Actions

- **Publicação da Wiki ([`deploy.yml`](./.github/workflows/deploy.yml)):** disparado em `push` na `main`, `workflow_dispatch` e após conclusão bem-sucedida de `Sincronizar Resoluções MPRJ`. Gera `ai-index.json`, constrói o Quartz com `NODE_OPTIONS="--max-old-space-size=4096"` e publica no GitHub Pages (`https://gcsimao.github.io/mprj-resolucoes-md/`).
- **Sincronização diária ([`sync.yml`](./.github/workflows/sync.yml)):** agendado de segunda a sexta às **09:00 BRT** (`cron: "0 12 * * 1-5"`) + `workflow_dispatch`.
  > **Nota operacional (GeoIP do MPRJ):** o firewall de `www.mprj.mp.br` (`177.47.117.39`) bloqueia conexões TCP dos runners padrão `ubuntu-latest` do GitHub (Azure EUA). Caso ocorra timeout de rede no runner, o workflow encerra com aviso diagnóstico sem quebrar o site já publicado. Para manter a sincronização 100% ativa: execute **`sincronizar.bat`** localmente (ou via Agendador de Tarefas do Windows), configure o secret opcional **`MPRJ_PROXY_URL`** com um proxy brasileiro, ou utilize um self-hosted runner no Brasil.
