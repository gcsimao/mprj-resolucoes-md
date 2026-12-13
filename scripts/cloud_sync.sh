#!/usr/bin/env bash
# Entrypoint do Google Cloud Run Job (southamerica-east1) para o sync diário.
# Paridade com .github/workflows/sync.yml e sincronizar.bat:
#   1_sync.py --collection all --incremental -> 2_build_md.py --collection all
#   -> 3_link_graph.py -> 4_build_ai_index.py (só validação, fora do Git)
#   -> validate.py -> commit/push apenas dos caminhos do acervo.
# O repositório é clonado da main a cada execução: mudanças nos scripts Python
# não exigem rebuild da imagem (só requirements.txt ou este arquivo).
#
# Variáveis de ambiente:
#   GITHUB_TOKEN    (obrigatória) Fine-grained PAT com Contents: read/write no repo.
#   GITHUB_REPO     (opcional) owner/nome; padrão gcsimao/mprj-resolucoes-md.
#   MPRJ_PROXY_URL  (opcional) repassada ao 1_sync.py, como no sync.yml.

set -euo pipefail
set +x  # nunca ecoar comandos (proteção do token)

if [ -z "${GITHUB_TOKEN:-}" ]; then
  echo "ERRO: variável GITHUB_TOKEN não definida." >&2
  exit 1
fi

REPO="${GITHUB_REPO:-gcsimao/mprj-resolucoes-md}"
WORKDIR="/tmp/repo"
LOG="/tmp/sync.log"

# O token nunca entra na URL nem em arquivo: o git pede a credencial a este
# helper, que a lê do ambiente no momento do uso.
ASKPASS="$(mktemp /tmp/git-askpass.XXXXXX)"
trap 'rm -f "$ASKPASS"' EXIT
cat > "$ASKPASS" <<'EOF'
#!/bin/sh
case "$1" in
  Username*) echo "x-access-token" ;;
  *) echo "$GITHUB_TOKEN" ;;
esac
EOF
chmod 700 "$ASKPASS"
export GIT_ASKPASS="$ASKPASS"
export GIT_TERMINAL_PROMPT=0

# Scripts Python não precisam do token: roda-os sem ele no ambiente.
py() { env -u GITHUB_TOKEN python "$@"; }

echo "Clonando ${REPO} (main, depth=1)..."
rm -rf "$WORKDIR"
git -c credential.helper= clone --quiet --depth=1 --branch main \
  "https://github.com/${REPO}.git" "$WORKDIR"
cd "$WORKDIR"
git config credential.helper ""

# [1/5] Sync incremental com o mesmo tratamento de rede do sync.yml
echo "[1/5] Sincronização incremental multi-acervo (GPGJ, Conjuntas MPRJ e CNMP)..."
set +e
py scripts/1_sync.py --collection all --incremental 2>&1 | tee "$LOG"
rc=${PIPESTATUS[0]}
set -e
if [ "$rc" -eq 2 ]; then
  echo "AVISO: timeout de conexão em todas as fontes. O site publicado permanece intacto."
  exit 0
elif [ "$rc" -ne 0 ]; then
  if grep -qE "ConnectTimeout|timed out" "$LOG"; then
    echo "AVISO: timeout de conexão detectado durante o sync. O site publicado permanece intacto."
    exit 0
  fi
  exit "$rc"
fi
if grep -q "failed_network=[1-9]" "$LOG"; then
  echo "AVISO: uma ou mais coleções sofreram timeout de rede; as demais foram sincronizadas (isolamento de falhas)."
fi

echo "[2/5] Convertendo documentos novos ou alterados para Markdown..."
py scripts/2_build_md.py --collection all

echo "[3/5] Atualizando grafo bidirecional e índices..."
py scripts/3_link_graph.py

echo "[4/5] Gerando índice IA (validação, mantido fora do Git)..."
py scripts/4_build_ai_index.py

echo "[5/5] Validando integridade do repositório..."
py scripts/validate.py

# Mesmos caminhos do sync.yml / sincronizar.bat (nunca data/raw/ nem ai-index.json)
PATHS="resolucoes/ conjuntas/ cnmp/ graph/ data/state.json data/state_conjuntas.json data/state_cnmp.json data/erros.json referencia-base/ data/state_referencia.json"
# shellcheck disable=SC2086
git add -- $PATHS

if git diff --staged --quiet; then
  echo "Sem novidades no acervo."
  exit 0
fi

git config user.name "mprj-sync-bot"
git config user.email "mprj-sync-bot@users.noreply.github.com"
git commit --quiet -m "chore(sync): sincroniza resolucoes ($(TZ=America/Sao_Paulo date +%Y-%m-%d))"

if ! git push --quiet origin main; then
  # A main andou durante a execução: aprofunda o histórico, rebaseia e tenta de novo.
  echo "Push recusado; atualizando a main e tentando novamente..."
  git fetch --quiet --deepen=50 origin main
  git rebase --quiet origin/main
  git push --quiet origin main
fi

echo "Sincronização concluída e enviada ao GitHub."
