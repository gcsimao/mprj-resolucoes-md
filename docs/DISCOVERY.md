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
