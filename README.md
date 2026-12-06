# Acervo Normativo MPRJ + CNMP em Markdown

> **AVISO LEGAL:** Este repositório é uma **iniciativa independente** de organização de dados públicos em formato aberto, **sem qualquer vínculo oficial com o Ministério Público do Estado do Rio de Janeiro (MPRJ) nem com o Conselho Nacional do Ministério Público (CNMP)**, desenvolvido por **Gustavo C. Simão**. O texto oficial com validade jurídica é **sempre** o publicado nos portais oficiais do [MPRJ](https://www.mprj.mp.br/servicos/consulta-juridica/resolucoes/consulta-de-resolucoes), do [CNMP](https://www.cnmp.mp.br/portal/atos-e-normas-separador/atos-e-normas) e nos respectivos Diários Oficiais. Os textos das normas são atos oficiais de domínio público (Lei nº 9.610/1998, art. 8º, IV); a licença [MIT](./LICENSE) aplica-se exclusivamente aos scripts e à infraestrutura de automação deste projeto.

Base pública, estruturada e autoatualizável reunindo **três acervos oficiais integrados** em arquivos Markdown individuais com frontmatter YAML, grafo bidirecional de alterações/revogações sem falsos positivos entre coleções, **wiki interativa em Quartz 4 com links internos cruzados e Assistente IA (BYOK)** e pipelines de atualização diária via GitHub Actions:

- **Wiki navegável (GitHub Pages):** https://gcsimao.github.io/mprj-resolucoes-md/ *(busca full-text, grafo local otimizado, backlinks limpos, filtros por acervo/status/área/tema/ano e Chat IA com chave própria)*

### Acervos Integrados

| Acervo | Pasta | Padrão de Slug | Fonte Oficial |
|---|---|---|---|
| **Resoluções GPGJ (MPRJ)** | `resolucoes/` | `res-0001.md` .. `res-2814.md` | [Consulta de Resoluções MPRJ](https://www.mprj.mp.br/servicos/consulta-juridica/resolucoes/consulta-de-resolucoes) |
| **Resoluções Conjuntas GPGJ/CGMP (MPRJ)** | `conjuntas/` | `conj-0001.md` .. `conj-0056.md` | [Resoluções Conjuntas MPRJ](https://www.mprj.mp.br/servicos/consulta-juridica/resolucoes/resolucoes-conjuntas-gpgj-cgmp) |
| **Atos e Normas do CNMP** *(Resoluções e Resoluções Conjuntas)* | `cnmp/` | `cnmp-res-XXXX-AAAA.md` / `cnmp-conj-XXXX-AAAA.md` | [Atos e Normas do CNMP](https://www.cnmp.mp.br/portal/atos-e-normas-separador/atos-e-normas) |
| **Legislação Estruturante** *(em preparação)* | `referencia-base/` | `ref-*.md` | CF/88, Lei 8.625/93, LC 106/03 |

---

## Estrutura do Repositório (Arquitetura Multi-Acervo)

```text
.
├── .github/workflows/
│   ├── sync.yml                 # Sincronização diária unificada (seg–sex às 09:00 BRT, --collection all)
│   └── deploy.yml               # Build otimizado do Quartz 4 + deploy no GitHub Pages
├── docs/DISCOVERY.md            # Diagnóstico técnico das APIs/portais do MPRJ e do CNMP
├── data/
│   ├── state.json               # Índice mestre GPGJ (metadados, URLs, SHA-256, checkpoint)
│   ├── state_conjuntas.json     # Índice mestre Resoluções Conjuntas MPRJ
│   ├── state_cnmp.json          # Índice mestre Atos e Normas do CNMP
│   └── erros.json               # Registro de falhas de download ou PDFs que exigem OCR
├── resolucoes/                  # Resoluções GPGJ (res-0001.md .. res-2814.md)
├── conjuntas/                   # Resoluções Conjuntas GPGJ/CGMP (conj-0001.md .. conj-0056.md)
├── cnmp/                        # Resoluções e Resoluções Conjuntas do CNMP (cnmp-res-*/cnmp-conj-*)
├── referencia-base/             # Legislação estruturante (em preparação)
├── graph/
│   ├── INDICE.md                # Tabela unificada multi-acervo com taxonomia
│   └── relacoes.json            # Grafo completo (nós por slug e arestas altera/revoga)
├── site/                        # Quartz 4 (Design System MGP Pro, Graph Local, Chat IA BYOK)
├── iniciar.bat                  # Atalho Windows para abrir a wiki em http://localhost:8080
├── sincronizar.bat              # Atalho Windows para sincronizar os 3 acervos e fazer push
└── scripts/
    ├── common.py                # Registro central COLLECTIONS, YAML, slugs e parsers de datas
    ├── 1_sync.py                # Coleta multi-acervo (--collection gpgj|conjuntas|cnmp|all)
    ├── 2_build_md.py            # Conversão PDF/HTML → Markdown estruturado (pymupdf4llm)
    ├── 3_link_graph.py          # Grafo bidirecional consciente da coleção + geração de graph/*
    ├── 4_build_ai_index.py      # Gera static/ai-index.json (gitignored) para o Chat IA (RAG)
    ├── 4_build_wiki.py          # Gera site/content/ com links cruzados internos, pílulas e callouts
    └── validate.py              # Validação multi-acervo de YAML, corpo, bidirecionalidade e idempotência
```

### Frontmatter, Grafo Local e Desambiguação entre Coleções

Cada arquivo contém frontmatter YAML padronizado (`colecao`, `tipo_ato`, `numero`, `ano`, `data_publicacao`, `status`, `ementa`, `area`, `tema`, `assunto`, `altera`, `alterada_por`, `revoga`, `revogada_por`, `texto_compilado`, `precisa_ocr`, `fonte_url`, `hash_origem`).

- **Precedência oficial de vigência:** a situação retornada pelos portais oficiais do MPRJ e do CNMP tem precedência soberana (`vigente`, `alterada`, `revogada`, `inexistente`) — revogações parciais de dispositivos em normas vigentes nunca sobrescrevem o status para `revogada`.
- **Zero falsos positivos entre acervos:** referências sem qualificador de órgão são resolvidas exclusivamente dentro do universo do ato de origem; menções explícitas (`Resolução CNMP nº X`, `Resolução Conjunta GPGJ/CGMP nº X`, `Resolução GPGJ nº X`) geram links cruzados reais entre coleções na wiki e no grafo.
- **Grafo Local otimizado:** na wiki Quartz, o grafo global está desativado (`enableGlobalGraph: false`) e páginas-índice (`index`, `indice`, `areas/*`, índices anuais de `resolucoes/`, `conjuntas/` e `cnmp/`) são excluídas do Grafo Local (`depth: 1`) e dos Backlinks.

---

## Assistente IA (Chat BYOK — 100% no Navegador)

A wiki conta com um botão flutuante **Assistente IA** (canto inferior direito) que funciona **100% client-side**, sem servidor backend:

- **Provedores suportados (com descoberta dinâmica de modelos direto da sua chave):**
  - **Google Gemini (Recomendado — cota gratuita):** lista automaticamente todos os modelos `generateContent` ativos na sua chave via [Google AI Studio](https://aistudio.google.com/apikey)
  - **OpenAI:** consulta `/v1/models` dinamicamente ([OpenAI Platform](https://platform.openai.com/api-keys))
  - **Groq (cota gratuita):** consulta `/openai/v1/models` ([Groq Console](https://console.groq.com/keys))
  - **OpenAI-Compatível / IA Local:** OpenRouter, Ollama (`http://localhost:11434/v1`) ou qualquer servidor compatível, além de entrada manual do ID do modelo.
- **Privacidade da chave:** armazenada apenas em `sessionStorage` por padrão (apagada ao fechar a aba), com opção explícita para `localStorage` e botão **Esquecer chave**.
- **RAG multi-acervo consciente de vigência e página em tela:** carrega `static/ai-index.json` sob demanda (mantido fora do Git), identifica explicitamente o tipo/acervo de cada fonte (`Resolução GPGJ`, `Resolução Conjunta GPGJ/CGMP`, `Resolução CNMP`, `Resolução Conjunta CNMP`), permite perguntar diretamente sobre a norma aberta na tela (**Em tela**), prioriza normas vigentes/alteradas e gera links internos clicáveis.

---

## Execução Local e Plano de Atualização Diária

### Atalhos no Windows (`.bat`)

- **`iniciar.bat`**: gera `ai-index.json` + `site/content/` atualizados e abre a wiki Quartz 4 localmente em `http://localhost:8080`.
- **`sincronizar.bat`**: executa o sync incremental unificado dos 3 acervos (`1_sync.py --collection all --incremental` → `2_build_md.py --collection all` → `3_link_graph.py` → `4_build_ai_index.py` → `validate.py`) e faz `git commit` + `git push` apenas se houver alterações reais.

### Rodar manualmente via terminal

```bash
python -m venv .venv
# Windows: .venv\Scripts\activate | Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt

# Coleta (--pilot | --incremental | --full) e coleção (--collection gpgj|conjuntas|cnmp|all)
python scripts/1_sync.py --collection all --incremental
python scripts/2_build_md.py --collection all
python scripts/3_link_graph.py
python scripts/4_build_ai_index.py
python scripts/validate.py --check-idempotency

# Build e preview local da Wiki Quartz 4
python scripts/4_build_wiki.py
cd site && npm ci && NODE_OPTIONS="--max-old-space-size=4096" node ./quartz/bootstrap-cli.mjs build --serve
```

### Workflows no GitHub Actions

- **Sincronização diária unificada ([`sync.yml`](./.github/workflows/sync.yml)):** agendado de segunda a sexta às **09:00 BRT** (`cron: "0 12 * * 1-5"`) + `workflow_dispatch`. Executa `--collection all --incremental` com **isolamento de falhas**:
  > **Nota operacional (GeoIP do MPRJ):** o firewall de `www.mprj.mp.br` (`177.47.117.39`) bloqueia conexões TCP dos runners padrão `ubuntu-latest` do GitHub (Azure EUA). Com o isolamento de falhas ativo, o **CNMP sincroniza diariamente na nuvem automaticamente** mesmo quando o MPRJ dá timeout no runner. Para manter também os acervos do MPRJ 100% atualizados diariamente: execute **`sincronizar.bat`** localmente (ou via Agendador de Tarefas do Windows) ou configure o secret opcional **`MPRJ_PROXY_URL`** com um proxy brasileiro.
- **Publicação da Wiki ([`deploy.yml`](./.github/workflows/deploy.yml)):** disparado em `push` na `main`, `workflow_dispatch` e após conclusão bem-sucedida de `Sincronizar Resoluções MPRJ`. Gera `ai-index.json`, constrói o Quartz com `NODE_OPTIONS="--max-old-space-size=4096"` e publica no GitHub Pages (`https://gcsimao.github.io/mprj-resolucoes-md/`).
