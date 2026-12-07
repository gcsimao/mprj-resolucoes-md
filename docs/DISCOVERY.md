# Diagnóstico Técnico — Portal de Resoluções do MPRJ (Fase 1)

## 1. Alvo Inspecionado

- **URL oficial:** `https://www.mprj.mp.br/servicos/consulta-juridica/resolucoes/consulta-de-resolucoes`
- **Data da inspeção:** 2026-12-06
- **Plataforma:** Liferay Digital Experience Platform 7.2.10 GA1 (Mueller / Build 7210) sobre JBoss-EAP/7 (`companyId: 20157`).

---

## 2. Arquitetura de Carregamento e API Descoberta

A página institucional carrega o portlet client-side React `mprj-resolucoes-web@0.0.1` (`/o/mprj-resolucoes-web`), instanciado com a configuração:

```json
{
  "origem": "gpgj",
  "tipoDeAto": "[]"
}
```

A inspeção dos módulos JS públicos (`AppComponent.js`, `services/api.js`, `context/FiltrosProvider.js`, `components/listagem/Resolucao.js`) revelou que o frontend consome diretamente a **API REST Liferay JSONWS**, dispensando completamente o uso de navegador headless (Playwright).

### Fluxo de Autenticação de Sessão Pública (`httpx` puro)

1. `GET /servicos/consulta-juridica/resolucoes/consulta-de-resolucoes`
   - Define o cookie de sessão `JSESSIONID` (e `MPRJCOOKIE`).
   - Expõe no HTML `Liferay.authToken = "<p_auth>"` e `getCompanyId: function() { return '20157'; }`.
2. Chamadas `POST` para `/api/jsonws/...?p_auth=<p_auth>` com `Content-Type: application/x-www-form-urlencoded; charset=UTF-8` e cabeçalho `X-Requested-With: XMLHttpRequest`.

### Endpoints Identificados

| Endpoint JSONWS | Uso |
|---|---|
| `/api/jsonws/resolucoes.resolucao/get-resolucoes-busca-avancada` | Listagem paginada das resoluções (`start`, `end`, `origem=["gpgj"]`, `tipoDoAto=[]`, `filtros=[]`, `regraCorrespondencia="all"`, `companyId=20157`). Testado com `delta=100` (29 requisições cobrem todo o acervo). |
| `/api/jsonws/resolucoes.resolucao/get-distinct-filters-by-fields` | Valores distintos de `origem`, `situacao`, `area`, `tema`, `assunto`. |
| `/api/jsonws/resolucoes.resolucao/get-menor-anos-das-datas-do-ato` | Ano mais antigo de publicação e do ato (`1975`). |

---

## 3. Escopo, Faixa Numérica e Séries

- **Escopo oficial da página (`origem=["gpgj"]`):** **2.811 resoluções**.
  - **Mais antiga:** `Resolução GPGJ nº 01, de 15/03/1975`
  - **Mais recente (na data da inspeção):** `Resolução GPGJ nº 2.814, de 01/12/2026`
- **Outras séries presentes no portal (fora do filtro padrão da página):** com `origem=[]`, existem `3.050` atos no total, incluindo `gpgjCgmp` (Resoluções Conjuntas GPGJ/CGMP), `gpgjPre`, `portariaGpgjPre`, `recomendacaoGpgj`, `1JornadaInstitucional`, `2JornadaInstitucional`, `3JornadaInstitucional`, `consultaSumariaEleitoral2024` e `outrasInstituicoes`.
- **Decisão de escopo:** manter `origem=["gpgj"]` por padrão, refletindo fielmente a página `consulta-de-resolucoes`.

---

## 4. Schema de Metadados e Formato dos Documentos

Cada item retornado no campo JSON `result` contém metadados estruturados ricos:

- **Identificação:** `id` / `idResolucao`, `titulo`, `origemFormatada`, `tipoDoAto`
- **Conteúdo / Ementa:** `resumo`
- **Classificação temática:** `area`, `tema`, `assunto`
- **Vigência oficial:** `situacao` — valores observados: `"Vigente"`, `"Revogada / Eficácia Exaurida"` (e `"Ato Inexistente"` tratado pelo componente React)
- **Datas:** `dataDaPublicacao`, `createDate`, `modified` (útil para detecção incremental de alterações/republicações)
- **Arquivos (todos `application/pdf` sob `/documents/20184/...`):**
  1. `textoConsolidado` (ex.: `/documents/20184/8919819/consolidado_2814.pdf` — presente inclusive em resoluções históricas como `consolidado_1.pdf`)
  2. `normaOriginal` (ex.: `/documents/20184/8919824/resolucao_2814.pdf`, `res01.pdf`)
  3. `publicacaoOficial` (DOe-MPRJ, ex.: `/documents/20184/8887328/02.12.2026.pdf`)
  4. `arquivoDeAudio` (opcional `.mp3`)

---

## 5. Estratégia de Coleta Adotada

- **Cliente HTTP leve:** `httpx` síncrono (sem Playwright), com `User-Agent: MPRJ-Resolucoes-MD-Bot/1.0`, intervalo fixo de `0.7s` entre requisições e retry com backoff exponencial em `429`/`5xx`.
- **Prioridade de documento:** `textoConsolidado` (`texto_compilado: true`) → fallback `normaOriginal` (`texto_compilado: false`) → fallback `publicacaoOficial`.
- **Incremental sem ponto cego:** como o índice JSON completo exige apenas ~29 requisições (`delta=100`), o modo `--incremental` varre todo o catálogo de metadados e baixa PDFs apenas de resoluções novas ou cujo campo `modified` ou URL do documento tenha mudado em relação a `data/state.json`.
- **Checkpoint e idempotência:** `data/state.json` é salvo a cada download e não registra timestamps voláteis de execução quando nada muda.
- **Restrição de GeoIP / Firewall (validada em GitHub Actions):** `www.mprj.mp.br` (`177.47.117.39`, IPv4 apenas) descarta conexões TCP vindas de runners `ubuntu-latest` do GitHub (Azure EUA — `httpx.ConnectTimeout`). Por isso `1_sync.py` suporta a variável de ambiente opcional `MPRJ_PROXY_URL` (mapeada via secret no `sync.yml`) e o repositório inclui `sincronizar.bat` para execução direta a partir de IP brasileiro com push automático.

---

## 6. Expansão v3 — Resoluções Conjuntas MPRJ (`conjuntas/`)

- **URL oficial:** `https://www.mprj.mp.br/servicos/consulta-juridica/resolucoes/resolucoes-conjuntas-gpgj-cgmp`
- **Data da inspeção:** 2026-12-06
- **Plataforma:** Mesmo portal Liferay DXP 7.2 (`companyId: 20157`) e mesma API REST JSONWS `/api/jsonws/resolucoes.resolucao/get-resolucoes-busca-avancada`.
- **Configuração do portlet React:**
  ```json
  {
    "origem": "gpgjCgmp",
    "tipoDeAto": "resolucoesConjuntas"
  }
  ```
- **Escopo e volume:** **56 resoluções conjuntas** (cabe em 1 única requisição com `delta=100`), variando da **Resolução Conjunta GPGJ/CGMP nº 01/2009** até a **nº 56/2025**.
- **Distribuição de vigência na descoberta:** `21` Vigentes e `35` Revogadas / Eficácia Exaurida.
- **Formato e documentos:** `56/56 (100%)` possuem `textoConsolidado` em PDF (`/documents/20184/...`), além de `normaOriginal`, `publicacaoOficial`, `area`, `tema`, `assunto` e `modified`.
- **Numeração e slug:** numeração sequencial única (`56` números distintos, `0` duplicidades). Slug adotado: `conj-0001.md` .. `conj-0056.md` (com fallback `-id-<id>` caso ocorra duplicidade futura).
- **Estado e cache bruto:** `data/state_conjuntas.json` e `data/raw/conjuntas/`.

---

## 7. Expansão v3 — Atos e Normas do CNMP (`cnmp/`)

- **URL oficial:** `https://www.cnmp.mp.br/portal/atos-e-normas-separador/atos-e-normas-resultados?o=l.start_date&w1=after&d1=&w2=before&d2=&t[0]=2758&t[1]=2761`
- **Data da inspeção:** 2026-12-06
- **Plataforma:** Portal Joomla com Smart Search server-side HTML (dispensa Playwright; 100% compatível com `httpx` + `BeautifulSoup`).
- **Parâmetro `hash=`:** validado empiricamente que **não é obrigatório** — requisições GET sem `hash=` retornam `HTTP 200` com os mesmos resultados e paginação íntegra.
- **Filtros de taxonomia (`t[]`):**
  - `t[]=2758` → **Resoluções** (`344` atos, da Resolução nº 1/2005 até a Resolução nº 342/2026).
  - `t[]=2761` → **Resoluções Conjuntas** (`19` atos, ex.: Resolução Conjunta CNJ-CNMP nº 17/2026, Resolução Conjunta PRESI-CN nº 1..3/2026).
  - **Total combinado:** **363 atos**.
- **Paginação:** 20 itens por página via `&start=0, 20, 40, ..., 360` (**19 páginas**). Cada item na listagem contém `<h3 class="result-title"><a href="/portal/atos-e-normas/norma/<id>/">...</a></h3>` e `<div class="descricao">`.
- **Página de detalhe (`/portal/atos-e-normas/norma/<id>/`):**
  - Título em `#norma h2[itemprop="name"]`, ementa em `#norma .infoDado`, campos textuais `Publicação:`, `Categoria:`, `Status:`, `Situacao:` e tabela `<table class="documentos">` (`Nome`, `Tipo`, `Formato`, `Tamanho`, `Arquivo`).
  - **Prioridade de PDF:** (1) texto compilado/consolidado/atualizado (`texto_compilado: true`), (2) texto original da resolução (`texto_compilado: false`), evitando selecionar arquivos cujo rótulo/nome indique apenas Anexo, Tabela, Quadro, Extrato ou Publicação quando houver o texto principal da norma.
- **Numeração e slug livre de colisão:** como `Resoluções` e `Resoluções Conjuntas` repetem números entre si e entre órgãos/anos:
  - Resoluções CNMP: `cnmp-res-<num4>-<ano>.md` (ex.: `cnmp-res-0342-2026.md`).
  - Resoluções Conjuntas CNMP: `cnmp-conj-<num4>-<ano>.md` (ex.: `cnmp-conj-0017-2026.md`), com fallback `-id-<cnmp_id>` se houver colisão no mesmo ano.
- **Incremental inteligente:** varre as páginas da listagem (19 requisições leves, ~15s), baixa detalhes de atos novos ou alterados e revalida páginas de detalhe de normas CNMP já existentes quando citadas em alteração/revogação por atos recém-publicados (capturando PDFs compilados atualizados in-place ou mudança de status para `Revogado`).
- **Estado e cache bruto:** `data/state_cnmp.json` e `data/raw/cnmp/`.


---

## 8. Expansão v4 — Legislação Estruturante (`referencia-base/`, FEAT-004 Etapa 1)

- **Data da inspeção:** 2026-12-07 (UTC-3), via `httpx` com intervalo ≥ 1 s entre requisições.
- **Escopo:** 24 diplomas vigentes (Blocos A, B e C). A **Constituição do Estado do RJ (1989)** ficou para o Lote 2 (ver abaixo).

### 8.1 Achados críticos
1. **WAF do Planalto x User-Agent:** com `MPRJ-Resolucoes-MD-Bot/1.0 (+url)` a conexão é derrubada (`ReadError` / `ReadTimeout`), e o mesmo acontece com `python-httpx`. Com `Mozilla/5.0 (compatible; MPRJ-Resolucoes-MD-Bot/1.0; +https://github.com/gcsimao/mprj-resolucoes-md)` responde `HTTP 200`. Por isso a coleção `referencia` usa um UA próprio (`REFERENCIA_USER_AGENT`), que mantém a identificação do bot dentro do formato `compatible`.
2. **Encoding:**
   - **Planalto:** não declara charset (nem no header, nem em `<meta>`) e serve **cp1252**.
   - **Lei nº 11.340/2006** (`l11340.htm`): chega em **UTF-16LE com BOM** (`FF FE`).
   - **ALERJ:** `ISO-8859-1`, declarado no header.
   - **Ordem de detecção:** BOM → charset do header → `<meta charset>` → UTF-8 estrito → cp1252.
3. **Sem `*compilado.htm` (HTTP 404) para 11 leis do Planalto:** 8.625, LC 75, LC 101, 12.527, 14.133, 11.788, 8.159, 11.340, 13.146, 14.344 e 13.431. Nessas leis o `.htm` simples já é o texto atualizado: o Planalto edita o arquivo no lugar, com notas "(Redação dada…)" e "(Revogado…)".
4. **Tachados:**
   - **ALERJ:** abundantes, marcados com `<s>` (LC 106 = 322, DL 220 = 110, Dec. 2.479 = 51).
   - **Planalto:** raros, marcados com `<strike>` ou `line-through`. A CF compilada tem só 3, porque a redação antiga costuma ser substituída pela nota "(Revogado pela EC…)".
5. **Artigos duplicados na ALERJ:** o mesmo `Art. N` aparece primeiro com a redação antiga tachada e depois com a vigente (ex.: `Art. 99` da LC 106/2003). A âncora `art-N` vai na **primeira ocorrência não tachada**; se todas estiverem tachadas, vai na primeira.
6. **Estrutura HTML:**
   - **Planalto (FrontPage):** `<p>` + `<font>`. TÍTULO e CAPÍTULO ficam em `<p align=center>`. Os artigos aparecem como `Art.&nbsp;126.`, `Art. 126-A.` e `Art. 1o`/`1º`. A CF traz a seção "ATO DAS DISPOSIÇÕES CONSTITUCIONAIS TRANSITÓRIAS", que gera as âncoras `adct-art-N`.
   - **ALERJ (Lotus Notes):** o texto útil começa na âncora `_Section1` ("Texto da Lei … [Em Vigor]"). Os artigos vêm em `<br>` + `<b>Art. 1º - </b>`. As tabelas de metadados anteriores são descartadas.
7. **Detecção de mudança:**
   - **ALERJ:** `Last-Modified` é sempre o horário atual e não há `ETag`, por isso vale apenas o **SHA-256 do texto útil normalizado**.
   - **Planalto:** há `ETag` estável.
8. **CE-RJ/1989 (adiada para o Lote 2, `FEAT-009`):** `constest.nsf/PageConsEst` é apenas um menu. O texto está em cerca de 100 documentos Lotus, um por capítulo (`constest.nsf/1171c5bc55cc861b032568f50070cfb6/<id>?OpenDocument`). As views `IndiceInt` com `ExpandView`/`Count` derrubam a conexão. O PDF oficial (`www2.alerj.rj.gov.br/.../Constituicao_1989.pdf`) é de 14/06/2023.

### 8.2 URLs oficiais validadas (HTTP 200)
| Bloco | slug | URL |
|---|---|---|
| A | `ref-cf-1988` | `https://www.planalto.gov.br/ccivil_03/constituicao/constituicaocompilado.htm` |
| A | `ref-lc-rj-106-2003` | `http://alerjln1.alerj.rj.gov.br/contlei.nsf/01017f90ba503d61032564fe0066ea5b/1f29578c748b110883256cc90049373b?OpenDocument` |
| A | `ref-lei-8625-1993` | `https://www.planalto.gov.br/ccivil_03/leis/l8625.htm` |
| A | `ref-lc-75-1993` | `https://www.planalto.gov.br/ccivil_03/leis/lcp/lcp75.htm` |
| B | `ref-lc-101-2000` | `https://www.planalto.gov.br/ccivil_03/leis/lcp/lcp101.htm` |
| B | `ref-lei-12527-2011` | `https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2011/lei/l12527.htm` |
| B | `ref-lei-13709-2018` | `https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709compilado.htm` |
| B | `ref-lei-4320-1964` | `https://www.planalto.gov.br/ccivil_03/leis/l4320compilado.htm` |
| B | `ref-lei-rj-5891-2011` | `http://alerjln1.alerj.rj.gov.br/contlei.nsf/0/70a000aa12e1a2508325783e005a5425?OpenDocument` |
| B | `ref-lei-8112-1990` | `https://www.planalto.gov.br/ccivil_03/leis/l8112compilado.htm` |
| B | `ref-lei-14133-2021` | `https://www.planalto.gov.br/ccivil_03/_ato2019-2022/2021/lei/l14133.htm` |
| B | `ref-lei-11788-2008` | `https://www.planalto.gov.br/ccivil_03/_ato2007-2010/2008/lei/l11788.htm` |
| B | `ref-dl-rj-220-1975` | `http://alerjln1.alerj.rj.gov.br/decest.nsf/13a8832c3ad51674832569d0006c75a4/cb7fc6f032ee6e5683256eb40054bd0e?OpenDocument` |
| B | `ref-dec-rj-2479-1979` | `http://alerjln1.alerj.rj.gov.br/decest.nsf/968d5212a901f75f0325654c00612d5c/2caa8a7c2265c33b0325698a0068e8fb?OpenDocument` |
| B | `ref-lei-8159-1991` | `https://www.planalto.gov.br/ccivil_03/leis/l8159.htm` |
| C | `ref-lei-8069-1990` | `https://www.planalto.gov.br/ccivil_03/leis/l8069compilado.htm` |
| C | `ref-lei-11340-2006` | `https://www.planalto.gov.br/ccivil_03/_ato2004-2006/2006/lei/l11340.htm` (UTF-16LE) |
| C | `ref-lei-13146-2015` | `https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2015/lei/l13146.htm` |
| C | `ref-lei-8429-1992` | `https://www.planalto.gov.br/ccivil_03/leis/l8429compilada.htm` |
| C | `ref-lei-7347-1985` | `https://www.planalto.gov.br/ccivil_03/leis/l7347compilada.htm` |
| C | `ref-lei-10741-2003` | `https://www.planalto.gov.br/ccivil_03/leis/2003/l10.741compilado.htm` |
| C | `ref-lei-14344-2022` | `https://www.planalto.gov.br/ccivil_03/_ato2019-2022/2022/lei/l14344.htm` |
| C | `ref-lei-13431-2017` | `https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2017/lei/l13431.htm` |
| C | `ref-lei-7210-1984` | `https://www.planalto.gov.br/ccivil_03/leis/l7210compilado.htm` |

- **Estado e cache bruto:** `data/state_referencia.json` e `data/raw/referencia/` (fora do Git).
