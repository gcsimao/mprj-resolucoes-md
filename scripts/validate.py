"""Validador de integridade do repositório de resoluções do MPRJ.

Verifica:
  1. Frontmatter YAML válido e campos obrigatórios em 100% dos .md.
  2. Nenhum .md com corpo vazio (exceto precisa_ocr: true ou status: inexistente).
  3. Consistência bidirecional entre altera <-> alterada_por e revoga <-> revogada_por.
  4. Integridade de graph/relacoes.json e graph/INDICE.md (incluindo links relativos).
  5. Idempotência opcional (--check-idempotency): reexecutar build_md + link_graph não gera diffs.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

from common import (
    COLLECTIONS,
    ERROS_PATH,
    INDICE_PATH,
    RELACOES_PATH,
    REQUIRED_FRONTMATTER_KEYS,
    RESOLUCOES_DIR,
    ROOT_DIR,
    STATE_PATH,
    iter_collection_md_files,
    load_json,
    normalize_numero,
    parse_frontmatter,
    sha256_file,
)

VALID_STATUSES = {"vigente", "alterada", "revogada", "parcial", "inexistente"}


def snapshot_hashes() -> dict[str, str]:
    targets: list[Path] = []
    targets.extend(sorted(RESOLUCOES_DIR.glob("*.md")))
    for p in (RELACOES_PATH, INDICE_PATH, STATE_PATH, ERROS_PATH):
        if p.exists():
            targets.append(p)
    return {str(p.relative_to(ROOT_DIR)): sha256_file(p) for p in targets}


def validate_repo() -> list[str]:
    errors: list[str] = []
    collection_files = iter_collection_md_files()
    md_files = [p for _, _, p in collection_files]
    if not md_files:
        return ["Nenhum arquivo .md encontrado nas coleções configuradas."]

    docs_by_num: dict[str, dict[str, Any]] = {}
    slugs_set: set[str] = set()

    for path in md_files:
        slug = path.stem
        slugs_set.add(slug)
        try:
            content = path.read_text(encoding="utf-8")
            fm, body = parse_frontmatter(content)
        except Exception as exc:
            errors.append(f"[{slug}] Frontmatter YAML inválido: {exc}")
            continue

        # 1. Campos obrigatórios
        for key in REQUIRED_FRONTMATTER_KEYS:
            if key not in fm:
                errors.append(f"[{slug}] Campo obrigatório ausente no frontmatter: '{key}'")

        status = str(fm.get("status") or "")
        if status not in VALID_STATUSES:
            errors.append(f"[{slug}] Status inválido: '{status}'")

        for list_key in ("altera", "alterada_por", "revoga", "revogada_por"):
            if list_key in fm and not isinstance(fm[list_key], list):
                errors.append(f"[{slug}] Campo '{list_key}' deve ser lista")

        # 2. Corpo não vazio (exceto precisa_ocr: true ou status: inexistente)
        precisa_ocr = bool(fm.get("precisa_ocr", False))
        if not precisa_ocr and status != "inexistente":
            # Remove título H1 e blockquote de situação para verificar corpo efetivo
            body_stripped = re.sub(r"^# .+$", "", body, count=1, flags=re.MULTILINE)
            body_stripped = re.sub(r"^>\s*\*\*Situação normativa:\*\*.*$", "", body_stripped, flags=re.MULTILINE)
            if len(body_stripped.strip()) < 30:
                errors.append(f"[{slug}] Corpo Markdown vazio ou curto demais sem precisa_ocr=true")

        # Verifica links relativos ./res-*.md no corpo
        for link_m in re.finditer(r"\(\./(res-[^)]+\.md)\)", body):
            target_md = RESOLUCOES_DIR / link_m.group(1)
            if not target_md.exists():
                errors.append(f"[{slug}] Link relativo quebrado: ./{link_m.group(1)}")

        num = normalize_numero(str(fm.get("numero") or ""))
        if num and num not in docs_by_num:
            docs_by_num[num] = {"slug": slug, "fm": fm}

    # 3. Consistência bidirecional
    for num, info in docs_by_num.items():
        fm = info["fm"]
        slug = info["slug"]

        for target in fm.get("altera", []):
            t = normalize_numero(str(target))
            if t in docs_by_num:
                t_alt_by = {normalize_numero(str(x)) for x in docs_by_num[t]["fm"].get("alterada_por", [])}
                if num not in t_alt_by:
                    errors.append(f"[{slug}] Inconsistência bidirecional: {num} está em altera->{t}, mas {num} não está em alterada_por de {t}")

        for src in fm.get("alterada_por", []):
            s = normalize_numero(str(src))
            if s not in docs_by_num:
                errors.append(f"[{slug}] alterada_por referencia norma inexistente na base: {s}")
            else:
                s_alt = {normalize_numero(str(x)) for x in docs_by_num[s]["fm"].get("altera", [])}
                if num not in s_alt:
                    errors.append(f"[{slug}] Inconsistência bidirecional: {s} está em alterada_por de {num}, mas {num} não está em altera de {s}")

        for target in fm.get("revoga", []):
            t = normalize_numero(str(target))
            if t in docs_by_num:
                t_rev_by = {normalize_numero(str(x)) for x in docs_by_num[t]["fm"].get("revogada_por", [])}
                if num not in t_rev_by:
                    errors.append(f"[{slug}] Inconsistência bidirecional: {num} está em revoga->{t}, mas {num} não está em revogada_por de {t}")

        for src in fm.get("revogada_por", []):
            s = normalize_numero(str(src))
            if s not in docs_by_num:
                errors.append(f"[{slug}] revogada_por referencia norma inexistente na base: {s}")
            else:
                s_rev = {normalize_numero(str(x)) for x in docs_by_num[s]["fm"].get("revoga", [])}
                if num not in s_rev:
                    errors.append(f"[{slug}] Inconsistência bidirecional: {s} está em revogada_por de {num}, mas {num} não está em revoga de {s}")

    # 4. Integridade de graph/relacoes.json e graph/INDICE.md
    if not RELACOES_PATH.exists():
        errors.append("graph/relacoes.json não encontrado.")
    else:
        rel = load_json(RELACOES_PATH, {})
        if rel.get("total_resolucoes") != len(md_files):
            errors.append(f"graph/relacoes.json reporta {rel.get('total_resolucoes')} resoluções, mas existem {len(md_files)} arquivos .md.")

    if not INDICE_PATH.exists():
        errors.append("graph/INDICE.md não encontrado.")
    else:
        indice_text = INDICE_PATH.read_text(encoding="utf-8")
        indice_links = re.findall(r"\(\.\./resolucoes/([^)]+\.md)\)", indice_text)
        if len(indice_links) != len(md_files):
            errors.append(f"graph/INDICE.md contém {len(indice_links)} links, esperado {len(md_files)}.")
        for fname in indice_links:
            if not (RESOLUCOES_DIR / fname).exists():
                errors.append(f"graph/INDICE.md aponta para arquivo inexistente: ../resolucoes/{fname}")

    return errors


def check_idempotency(include_sync: bool = False) -> list[str]:
    before = snapshot_hashes()
    py = sys.executable
    cmds = []
    if include_sync:
        cmds.append([py, str(ROOT_DIR / "scripts" / "1_sync.py"), "--incremental"])
    cmds.append([py, str(ROOT_DIR / "scripts" / "2_build_md.py")])
    cmds.append([py, str(ROOT_DIR / "scripts" / "3_link_graph.py")])

    for cmd in cmds:
        proc = subprocess.run(cmd, cwd=str(ROOT_DIR), capture_output=True, text=True)
        if proc.returncode != 0:
            return [f"Falha ao executar {' '.join(cmd)} no teste de idempotência:\n{proc.stderr or proc.stdout}"]

    after = snapshot_hashes()
    diffs: list[str] = []
    all_keys = sorted(set(before.keys()) | set(after.keys()))
    for k in all_keys:
        if before.get(k) != after.get(k):
            diffs.append(f"Arquivo modificado na segunda execução (não idempotente): {k}")
    return diffs


def main() -> int:
    parser = argparse.ArgumentParser(description="Valida integridade e idempotência do repositório.")
    parser.add_argument(
        "--check-idempotency",
        action="store_true",
        help="Reexecuta build_md + link_graph e falha se qualquer arquivo mudar.",
    )
    parser.add_argument(
        "--check-idempotency-with-sync",
        action="store_true",
        help="Reexecuta 1_sync.py --incremental + build_md + link_graph e falha se qualquer arquivo mudar.",
    )
    args = parser.parse_args()

    errors = validate_repo()
    if not errors and (args.check_idempotency or args.check_idempotency_with_sync):
        errors.extend(check_idempotency(include_sync=args.check_idempotency_with_sync))

    md_count = len(list(RESOLUCOES_DIR.glob("*.md")))
    if errors:
        print(f"VALIDAÇÃO FALHOU ({len(errors)} erro(s) em {md_count} resoluções):", flush=True)
        for err in errors[:50]:
            print(f"  - {err}", flush=True)
        if len(errors) > 50:
            print(f"  ... e mais {len(errors) - 50} erro(s).", flush=True)
        return 1

    print(f"VALIDAÇÃO OK! {md_count} resoluções verificadas com 0 erros.", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
