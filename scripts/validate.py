"""Validador de integridade multi-acervo do repositório MPRJ + CNMP.

Verifica:
  1. Frontmatter YAML válido e campos obrigatórios em 100% dos .md de todas as coleções ativas.
  2. Nenhum .md com corpo vazio (exceto precisa_ocr: true ou status: inexistente).
  3. Consistência bidirecional estrita (intra e inter-coleções) entre altera <-> alterada_por
     e revoga <-> revogada_por, sem falsos positivos entre acervos.
  4. Links relativos válidos (./slug.md e ../<colecao>/slug.md) no corpo dos .md.
  5. Integridade de graph/relacoes.json e graph/INDICE.md.
  6. Idempotência opcional (--check-idempotency / --check-idempotency-with-sync).
  7. Legislação Estruturante (referencia-base/): catálogo, YAML, âncoras #art-X, encoding e HTML residual.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import unicodedata
from collections import Counter
from pathlib import Path
from typing import Any

from common import (
    COLLECTIONS,
    DATA_DIR,
    ERROS_PATH,
    INDICE_PATH,
    RELACOES_PATH,
    REQUIRED_FRONTMATTER_KEYS,
    ROOT_DIR,
    REFERENCIA_CATALOG_PATH,
    active_collections,
    collection_dir,
    referencia_enabled,
    iter_collection_md_files,
    load_json,
    normalize_numero,
    parse_frontmatter,
    sha256_file,
    state_path_for,
)

VALID_STATUSES = {"vigente", "alterada", "exaurida", "revogada", "parcial", "inexistente"}
SYNONYMS_PATH = DATA_DIR / "synonyms.json"
SYNONYM_TERM_RE = re.compile(r"^[a-z0-9]+(?: [a-z0-9]+)*$")


def _normalize_synonym_check(text: str) -> str:
    stripped = "".join(
        ch for ch in unicodedata.normalize("NFD", text) if unicodedata.category(ch) != "Mn"
    )
    return re.sub(r"\s+", " ", stripped.lower()).strip()


def validate_synonyms() -> list[str]:
    """Valida integridade, ausência de chaves duplicadas e normalização de data/synonyms.json."""
    errors: list[str] = []
    if not SYNONYMS_PATH.exists():
        return ["data/synonyms.json não encontrado."]

    dup_keys: list[str] = []

    def detect_dups(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        obj: dict[str, Any] = {}
        for k, v in pairs:
            if k in obj:
                dup_keys.append(k)
            obj[k] = v
        return obj

    try:
        data = json.loads(SYNONYMS_PATH.read_text(encoding="utf-8"), object_pairs_hook=detect_dups)
    except Exception as exc:
        return [f"data/synonyms.json com JSON inválido: {exc}"]

    if dup_keys:
        errors.append(f"data/synonyms.json contém chave(s) duplicada(s): {', '.join(sorted(set(dup_keys)))}")
    if not isinstance(data, dict):
        return errors + ["data/synonyms.json deve ser um objeto JSON na raiz."]

    for section in ("acronyms", "phrases"):
        mapping = data.get(section)
        if not isinstance(mapping, dict) or not mapping:
            errors.append(f"data/synonyms.json: seção '{section}' ausente ou vazia.")
            continue
        for key, values in mapping.items():
            if not isinstance(key, str) or not key.strip():
                errors.append(f"data/synonyms.json [{section}]: chave vazia ou inválida.")
                continue
            if key != _normalize_synonym_check(key) or not SYNONYM_TERM_RE.match(key):
                errors.append(
                    f"data/synonyms.json [{section}]: chave '{key}' não está normalizada (minúsculas, sem acentos, espaços simples)."
                )
            if not isinstance(values, list) or not values:
                errors.append(f"data/synonyms.json [{section}.{key}]: valor deve ser lista não vazia de strings.")
                continue
            seen_vals: set[str] = set()
            for val in values:
                if not isinstance(val, str) or not val.strip():
                    errors.append(f"data/synonyms.json [{section}.{key}]: contém item vazio ou não-string.")
                    continue
                if val != _normalize_synonym_check(val) or not SYNONYM_TERM_RE.match(val):
                    errors.append(
                        f"data/synonyms.json [{section}.{key}]: termo '{val}' não está normalizado (minúsculas, sem acentos, espaços simples)."
                    )
                if val == key:
                    errors.append(f"data/synonyms.json [{section}.{key}]: termo autorreferente igual à chave '{val}'.")
                if val in seen_vals:
                    errors.append(f"data/synonyms.json [{section}.{key}]: termo duplicado '{val}'.")
                seen_vals.add(val)

    acronyms = data.get("acronyms")
    phrases = data.get("phrases")
    if isinstance(acronyms, dict) and isinstance(phrases, dict):
        overlap = sorted(set(acronyms.keys()) & set(phrases.keys()))
        if overlap:
            errors.append(
                f"data/synonyms.json: chaves presentes simultaneamente em 'acronyms' e 'phrases': {', '.join(overlap)}"
            )

    return errors


OFFICIAL_HOST_RE = re.compile(r"^https?://(?:[a-z0-9-]+\.)*(?:planalto\.gov\.br|alerj\.rj\.gov\.br|rj\.gov\.br)/", re.IGNORECASE)
REF_ANCHOR_SPAN_RE = re.compile(r'<span id="((?:adct-)?art-\d+(?:-[a-z])?)" class="mgp-ref-art-anchor"></span>')
REF_MIN_ANCHORS = 5


def validate_referencia() -> tuple[list[str], int]:
    """Valida data/referencia_catalog.json e os .md de referencia-base/."""
    errors: list[str] = []
    if not referencia_enabled():
        return errors, 0
    try:
        catalog = json.loads(REFERENCIA_CATALOG_PATH.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        return [f"data/referencia_catalog.json inválido: {exc}"], 0
    diplomas = catalog.get("diplomas") or []
    slugs = [str(d.get("slug") or "") for d in diplomas]
    dup = sorted({s for s in slugs if slugs.count(s) > 1})
    if dup:
        errors.append(f"referencia_catalog: slugs duplicados: {', '.join(dup)}")
    required = ("slug", "bloco", "esfera", "tipo_ato", "tipo_chave", "ano", "titulo", "apelido", "fonte_url", "fonte_orgao")
    for d in diplomas:
        missing = [k for k in required if d.get(k) in (None, "")]
        if missing:
            errors.append(f"referencia_catalog [{d.get('slug')}]: campos ausentes {missing}")
        if not OFFICIAL_HOST_RE.match(str(d.get("fonte_url") or "")):
            errors.append(f"referencia_catalog [{d.get('slug')}]: fonte_url fora de host oficial: {d.get('fonte_url')}")
        if d.get("bloco") not in ("A", "B", "C") or d.get("esfera") not in ("federal", "estadual"):
            errors.append(f"referencia_catalog [{d.get('slug')}]: bloco/esfera inválidos")
    by_slug = {d.get("slug"): d for d in diplomas}

    ref_dir = collection_dir("referencia")
    state = load_json(state_path_for("referencia"), {})
    n = 0
    for path in sorted(ref_dir.glob("*.md")) if ref_dir.exists() else []:
        if path.name.lower() == "index.md":
            continue
        n += 1
        rel = path.relative_to(ROOT_DIR).as_posix()
        text = path.read_text(encoding="utf-8")
        try:
            fm, body = parse_frontmatter(text)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{rel}: YAML inválido: {exc}")
            continue
        if path.stem not in by_slug:
            errors.append(f"{rel}: slug ausente do catálogo")
        if path.stem not in state:
            errors.append(f"{rel}: slug ausente de data/state_referencia.json")
        if fm.get("colecao") != "referencia":
            errors.append(f"{rel}: colecao deve ser 'referencia'")
        for k in ("titulo", "ementa", "fonte_url", "hash_origem", "status"):
            if not fm.get(k):
                errors.append(f"{rel}: campo '{k}' ausente/vazio")
        if not body.strip():
            errors.append(f"{rel}: corpo vazio")
        ids = REF_ANCHOR_SPAN_RE.findall(body)
        if len(ids) < REF_MIN_ANCHORS:
            errors.append(f"{rel}: apenas {len(ids)} âncoras id=\"art-\" (mínimo {REF_MIN_ANCHORS})")
        dups = sorted({i for i in ids if ids.count(i) > 1})
        if dups:
            errors.append(f"{rel}: âncoras duplicadas: {', '.join(dups[:10])}")
        residual = re.findall(r"<[a-zA-Z/][^>]*>", REF_ANCHOR_SPAN_RE.sub("", body))
        if residual:
            errors.append(f"{rel}: HTML residual no corpo: {residual[:3]}")
        if "\ufffd" in body or re.search(r"Ã[§£¡©³ºª]|Â[º°ª§]", body):
            errors.append(f"{rel}: encoding quebrado (U+FFFD ou mojibake)")
    return errors, n


def snapshot_hashes() -> dict[str, str]:
    targets: list[Path] = []
    if referencia_enabled():
        ref_dir = collection_dir("referencia")
        if ref_dir.exists():
            targets.extend(sorted(ref_dir.glob("*.md")))
        for p in (state_path_for("referencia"), REFERENCIA_CATALOG_PATH):
            if p.exists():
                targets.append(p)
    for col_key in active_collections():
        col_dir = collection_dir(col_key)
        if col_dir.exists():
            targets.extend(sorted(col_dir.glob("*.md")))
        st_path = state_path_for(col_key)
        if st_path.exists():
            targets.append(st_path)
    for p in (RELACOES_PATH, INDICE_PATH, ERROS_PATH, SYNONYMS_PATH):
        if p.exists():
            targets.append(p)
    return {str(p.relative_to(ROOT_DIR)): sha256_file(p) for p in targets}


def validate_repo() -> tuple[list[str], Counter[str]]:
    errors: list[str] = []
    counts: Counter[str] = Counter()
    collection_files = iter_collection_md_files(active_collections())
    if not collection_files:
        return ["Nenhum arquivo .md encontrado nas coleções ativas."], counts

    docs_by_slug: dict[str, dict[str, Any]] = {}
    gpgj_by_num: dict[str, str] = {}

    for col_key, col_cfg, path in collection_files:
        slug = path.stem
        counts[col_key] += 1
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
        if col_key != "gpgj":
            if fm.get("colecao") != col_key:
                errors.append(f"[{slug}] Campo 'colecao' esperado '{col_key}', encontrado '{fm.get('colecao')}'")
            if not fm.get("tipo_ato"):
                errors.append(f"[{slug}] Campo 'tipo_ato' ausente no frontmatter")

        status = str(fm.get("status") or "")
        if status not in VALID_STATUSES:
            errors.append(f"[{slug}] Status inválido: '{status}'")

        for list_key in ("altera", "alterada_por", "revoga", "revogada_por"):
            if list_key in fm and not isinstance(fm[list_key], list):
                errors.append(f"[{slug}] Campo '{list_key}' deve ser lista")

        # 2. Corpo não vazio (exceto precisa_ocr: true ou status: inexistente)
        precisa_ocr = bool(fm.get("precisa_ocr", False))
        if not precisa_ocr and status != "inexistente":
            body_stripped = re.sub(r"^# .+$", "", body, count=1, flags=re.MULTILINE)
            body_stripped = re.sub(r"^>\s*\*\*Situação normativa:\*\*.*$", "", body_stripped, flags=re.MULTILINE)
            if len(body_stripped.strip()) < 30:
                errors.append(f"[{slug}] Corpo Markdown vazio ou curto demais sem precisa_ocr=true")

        # Verifica links relativos ./slug.md e ../<dir>/slug.md no corpo
        for link_m in re.finditer(r"\((\./[a-z0-9-]+\.md|\.\./(?:resolucoes|conjuntas|cnmp)/[a-z0-9-]+\.md)\)", body):
            target_md = (path.parent / link_m.group(1)).resolve()
            if not target_md.exists():
                errors.append(f"[{slug}] Link relativo quebrado: {link_m.group(1)}")

        num = normalize_numero(str(fm.get("numero") or ""))
        docs_by_slug[slug] = {"slug": slug, "colecao": col_key, "numero": num, "fm": fm}
        if col_key == "gpgj" and num and num not in gpgj_by_num:
            gpgj_by_num[num] = slug

    def resolve_ref(ref: str, src_col: str) -> str | None:
        if ref in docs_by_slug:
            return ref
        if src_col == "gpgj":
            return gpgj_by_num.get(normalize_numero(ref))
        return None

    def expected_backref(src_slug: str, tgt_slug: str) -> str:
        src_doc = docs_by_slug[src_slug]
        tgt_doc = docs_by_slug[tgt_slug]
        if tgt_doc["colecao"] == "gpgj" and src_doc["colecao"] == "gpgj":
            return src_doc["numero"]
        return src_slug

    # 3. Consistência bidirecional estrita (intra e inter-coleções)
    for slug, info in docs_by_slug.items():
        col = info["colecao"]
        num = info["numero"]
        fm = info["fm"]
        # Evita checar duplicatas históricas secundárias de GPGJ como origem distinta
        if col == "gpgj" and num and gpgj_by_num.get(num) != slug:
            continue

        for target_ref in fm.get("altera", []):
            tgt_slug = resolve_ref(str(target_ref), col)
            if tgt_slug:
                tgt_fm = docs_by_slug[tgt_slug]["fm"]
                tgt_alt_by = {str(x) for x in tgt_fm.get("alterada_por", [])}
                exp = expected_backref(slug, tgt_slug)
                if exp not in tgt_alt_by:
                    errors.append(
                        f"[{slug}] Inconsistência bidirecional: altera->{tgt_slug}, mas '{exp}' não está em alterada_por de {tgt_slug}"
                    )

        for src_ref in fm.get("alterada_por", []):
            src_slug = resolve_ref(str(src_ref), col)
            if not src_slug:
                errors.append(f"[{slug}] alterada_por referencia norma inexistente na base: {src_ref}")
            else:
                src_fm = docs_by_slug[src_slug]["fm"]
                src_alt = {str(x) for x in src_fm.get("altera", [])}
                exp = expected_backref(slug, src_slug)
                if exp not in src_alt:
                    errors.append(
                        f"[{slug}] Inconsistência bidirecional: {src_slug} em alterada_por, mas '{exp}' não está em altera de {src_slug}"
                    )

        for target_ref in fm.get("revoga", []):
            tgt_slug = resolve_ref(str(target_ref), col)
            if tgt_slug:
                tgt_fm = docs_by_slug[tgt_slug]["fm"]
                tgt_rev_by = {str(x) for x in tgt_fm.get("revogada_por", [])}
                exp = expected_backref(slug, tgt_slug)
                if exp not in tgt_rev_by:
                    errors.append(
                        f"[{slug}] Inconsistência bidirecional: revoga->{tgt_slug}, mas '{exp}' não está em revogada_por de {tgt_slug}"
                    )

        for src_ref in fm.get("revogada_por", []):
            src_slug = resolve_ref(str(src_ref), col)
            if not src_slug:
                errors.append(f"[{slug}] revogada_por referencia norma inexistente na base: {src_ref}")
            else:
                src_fm = docs_by_slug[src_slug]["fm"]
                src_rev = {str(x) for x in src_fm.get("revoga", [])}
                exp = expected_backref(slug, src_slug)
                if exp not in src_rev:
                    errors.append(
                        f"[{slug}] Inconsistência bidirecional: {src_slug} em revogada_por, mas '{exp}' não está em revoga de {src_slug}"
                    )

    # 4. Integridade de graph/relacoes.json e graph/INDICE.md
    total_files = len(collection_files)
    if not RELACOES_PATH.exists():
        errors.append("graph/relacoes.json não encontrado.")
    else:
        rel = load_json(RELACOES_PATH, {})
        if rel.get("total_resolucoes") != total_files:
            errors.append(
                f"graph/relacoes.json reporta {rel.get('total_resolucoes')} atos, mas existem {total_files} arquivos .md."
            )

    if not INDICE_PATH.exists():
        errors.append("graph/INDICE.md não encontrado.")
    else:
        indice_text = INDICE_PATH.read_text(encoding="utf-8")
        indice_links = re.findall(r"\(\.\./((?:resolucoes|conjuntas|cnmp)/[^)]+\.md)\)", indice_text)
        if len(indice_links) != total_files:
            errors.append(f"graph/INDICE.md contém {len(indice_links)} links, esperado {total_files}.")
        for rel_path in indice_links:
            if not (ROOT_DIR / rel_path).exists():
                errors.append(f"graph/INDICE.md aponta para arquivo inexistente: ../{rel_path}")

    # 5. Integridade de data/synonyms.json
    errors.extend(validate_synonyms())

    return errors, counts


def check_idempotency(include_sync: bool = False) -> list[str]:
    before = snapshot_hashes()
    py = sys.executable
    cmds = []
    if include_sync:
        cmds.append([py, str(ROOT_DIR / "scripts" / "1_sync.py"), "--collection", "all", "--incremental"])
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
    parser = argparse.ArgumentParser(description="Valida integridade e idempotência do repositório multi-acervo.")
    parser.add_argument(
        "--check-idempotency",
        action="store_true",
        help="Reexecuta build_md + link_graph e falha se qualquer arquivo mudar.",
    )
    parser.add_argument(
        "--check-idempotency-with-sync",
        action="store_true",
        help="Reexecuta 1_sync.py --collection all --incremental + build_md + link_graph e falha se qualquer arquivo mudar.",
    )
    args = parser.parse_args()

    errors, counts = validate_repo()
    ref_errors, ref_count = validate_referencia()
    errors.extend(ref_errors)
    if not errors and (args.check_idempotency or args.check_idempotency_with_sync):
        errors.extend(check_idempotency(include_sync=args.check_idempotency_with_sync))

    total_md = sum(counts.values())
    breakdown = ", ".join(f"{k}={counts.get(k, 0)}" for k in active_collections())
    breakdown += f"; referencia-base={ref_count} diplomas"
    if errors:
        print(f"VALIDAÇÃO FALHOU ({len(errors)} erro(s) em {total_md} atos [{breakdown}]):", flush=True)
        for err in errors[:50]:
            print(f"  - {err}", flush=True)
        if len(errors) > 50:
            print(f"  ... e mais {len(errors) - 50} erro(s).", flush=True)
        return 1

    print(f"VALIDAÇÃO OK! {total_md} atos verificados ({breakdown}) com 0 erros.", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
