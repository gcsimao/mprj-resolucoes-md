# Resoluções GPGJ do MPRJ em Markdown

> **AVISO LEGAL:** Este repositório é uma **iniciativa independente** de organização de dados públicos em formato aberto, **sem qualquer vínculo oficial com o Ministério Público do Estado do Rio de Janeiro (MPRJ)**. O texto oficial com validade jurídica é **sempre** o publicado no [portal institucional do MPRJ](https://www.mprj.mp.br/servicos/consulta-juridica/resolucoes/consulta-de-resolucoes) e no Diário Oficial Eletrônico do Ministério Público (DOe-MPRJ). Os textos das resoluções são atos oficiais de domínio público (Lei nº 9.610/1998, art. 8º, IV); a licença [MIT](./LICENSE) aplica-se exclusivamente aos scripts e à infraestrutura de automação deste projeto.

Base pública, estruturada e autoatualizável das **Resoluções da Procuradoria-Geral de Justiça (GPGJ) do MPRJ** em arquivos Markdown individuais com frontmatter YAML, grafo bidirecional de alterações/revogações, **wiki interativa em Quartz 4** e sincronização automática diária via GitHub Actions.

- **Wiki navegável (GitHub Pages):** https://gcsimao.github.io/mprj-resolucoes-md/ *(busca full-text, grafo interativo de alterações/revogações, backlinks e filtros por status/área/tema/ano)*

---

## Estrutura do Repositório

```text
.
├── .github/workflows/sync.yml   # Atualização automática (seg–sex às 09:00 BRT)
├── docs/DISCOVERY.md            # Diagnóstico técnico da API Liferay JSONWS do MPRJ
├── data/
│   ├── state.json               # Índice mestre (metadados, URLs, SHA-256, checkpoint)
│   └── erros.json               # Registro de falhas de download ou PDFs que exigem OCR
├── resolucoes/
│   ├── res-0001.md              # 1 arquivo Markdown por resolução (zero-padding 4 dígitos)
│   └── ...
├── graph/
│   ├── INDICE.md                # Tabela única (mais recente → mais antiga) com taxonomia
│   └── relacoes.json            # Grafo completo (nós e arestas altera/revoga)
└── scripts/
    ├── common.py                # Utilitários compartilhados (YAML, slugs, normalização)
    ├── 1_sync.py                # Coleta via API JSONWS + download de PDFs (httpx)
    ├── 2_build_md.py            # Conversão PDF/HTML → Markdown estruturado (pymupdf4llm)
    ├── 3_link_graph.py          # Grafo bidirecional de vigência + geração de graph/*
    └── validate.py              # Validação de YAML, corpo, bidirecionalidade e idempotência
```

### Frontmatter e Grafo de Vigência

Cada arquivo em `resolucoes/res-XXXX.md` contém frontmatter YAML padronizado:

- `numero`, `ano`, `data_publicacao`, `ementa`
- `area`, `tema`, `assunto` (taxonomia oficial retornada pela API do MPRJ)
- `status`: `vigente` | `alterada` | `revogada` | `inexistente` (a situação oficial da API tem precedência soberana; quando a API informa `Vigente`, revogações parciais de dispositivos são classificadas como `alterada`)
- `altera` / `alterada_por` e `revoga` / `revogada_por` (mantidos **bidirecionalmente** entre todas as resoluções e refletidos no aviso `> **Situação normativa:**` no topo de cada arquivo)
- `texto_compilado` (`true` quando extraído do PDF de Texto Consolidado), `precisa_ocr`, `fonte_url` e `hash_origem` (SHA-256)

---

## Como Consultar esta Base usando IA

Para obter respostas jurídicas precisas e verificar a vigência atual de qualquer norma com um assistente de IA:

1. **Comece por [`graph/INDICE.md`](./graph/INDICE.md):** filtre por **Área**, **Tema**, **Assunto** ou palavras-chave da **Ementa** para localizar rapidamente as resoluções candidatas.
2. **Abra o arquivo da resolução (`resolucoes/res-XXXX.md`):** verifique logo no topo o campo `status` e o bloco `> **Situação normativa:**`.
3. **Siga os links de `alterada_por` e `revogada_por`:** se a norma tiver sido alterada ou revogada, abra os arquivos vinculados (`./res-YYYY.md`) para conferir a redação vigente ou a norma substituta.
4. **Use [`graph/relacoes.json`](./graph/relacoes.json)** para consultas programáticas, análises de impacto normativo ou visualizações de rede.

---

## Como Outros Ministérios Públicos Podem Adaptar este Projeto

Este pipeline foi desenhado para ser reaproveitado por qualquer Ministério Público ou órgão público:

1. Faça um **fork** deste repositório.
2. Adapte apenas o arquivo [`scripts/1_sync.py`](./scripts/1_sync.py) para consultar a API ou listagem HTML do portal da sua instituição, populando o mesmo formato de registros em `data/state.json` e salvando os PDFs/HTMLs em `data/raw/`.
3. Os scripts `2_build_md.py`, `3_link_graph.py`, `validate.py` e o workflow `.github/workflows/sync.yml` funcionam de forma agnóstica à fonte (basta ajustar o padrão de órgão em `EXTERNAL_ORG_RE` / `RES_MENTION_RE` em `3_link_graph.py`, se necessário).

---

## Execução Local e Automação

### Rodar localmente

```bash
python -m venv .venv
# Windows: .venv\Scripts\activate | Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt

# Teste rápido (15 resoluções)
python scripts/1_sync.py --pilot

# Sincronização incremental (varre índice JSON completo e baixa apenas novidades/alterações)
python scripts/1_sync.py --incremental

# Carga histórica completa (retomável via data/state.json)
python scripts/1_sync.py --full

# Conversão, grafo e validação
python scripts/2_build_md.py
python scripts/3_link_graph.py
python scripts/validate.py --check-idempotency

# Gerar e visualizar a Wiki Quartz 4 localmente
python scripts/4_build_wiki.py
cd site && npm ci && node ./quartz/bootstrap-cli.mjs build --serve
```

### Atalhos no Windows (`.bat`)

- **`iniciar.bat`**: gera `site/content/` atualizado e abre a wiki Quartz 4 localmente em `http://localhost:8080`.
- **`sincronizar.bat`**: executa a sincronização incremental (`1_sync.py --incremental` → `2_build_md.py` → `3_link_graph.py` → `validate.py`) a partir da sua máquina no Brasil e faz `git commit` + `git push` apenas se houver alterações (o push dispara automaticamente o rebuild da wiki no GitHub Pages).

### GitHub Actions e GitHub Pages

- **Publicação da Wiki ([`pages.yml`](./.github/workflows/pages.yml)):** o GitHub Pages está configurado em modo **GitHub Actions** (`build_type: workflow`). A cada push na `main` (ou execução manual em **Actions → Publicar Wiki no GitHub Pages**), o site estático é reconstruído e publicado em https://gcsimao.github.io/mprj-resolucoes-md/.
- **Sincronização automática ([`sync.yml`](./.github/workflows/sync.yml)):** configurado para rodar de segunda a sexta às **09:00 BRT** (`cron: "0 12 * * 1-5"`) e manualmente via `workflow_dispatch`.
  > **Nota operacional (bloqueio de GeoIP do MPRJ):** o firewall do portal `www.mprj.mp.br` (`177.47.117.39`) bloqueia conexões TCP oriundas dos runners padrão `ubuntu-latest` do GitHub (hospedados em datacenters da Azure fora do Brasil), resultando em `ConnectTimeout`. Para manter o acervo atualizado:
  > 1. **Mais simples:** execute `sincronizar.bat` localmente (ou agende-o no Agendador de Tarefas do Windows) — o push atualiza a wiki automaticamente.
  > 2. **Na nuvem via proxy BR:** adicione o secret `MPRJ_PROXY_URL` em **Settings → Secrets and variables → Actions** (ex.: `http://usuario:senha@ip-br:porta`), que já é lido automaticamente por `scripts/1_sync.py` e `sync.yml`.
  > 3. **Runner próprio no Brasil:** configure um GitHub Actions self-hosted runner em uma máquina brasileira.
