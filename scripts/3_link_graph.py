"""Constrói o grafo bidirecional multi-acervo de alterações/revogações, atualiza frontmatters e gera graph/*.

Regras de desambiguação por coleção (zero falsos positivos entre acervos):
  - "Resolução CNMP nº X[/AAAA]" -> resolve exclusivamente em cnmp/ (cnmp-res-*), casando por (numero, ano)
    ou por numero único na ausência do ano.
  - "Resolução Conjunta [CNJ-]CNMP nº X[/AAAA]" -> resolve exclusivamente em cnmp/ (cnmp-conj-*).
  - "Resolução Conjunta GPGJ/CGMP nº X" (ou "Resolução Conjunta nº X" em atos do MPRJ) -> resolve
    exclusivamente em conjuntas/ (conj-*).
  - "Resolução GPGJ nº X" (ou "Resolução nº X" sem qualificador dentro de resolucoes/ ou conjuntas/) ->
    resolve exclusivamente em resolucoes/ (res-*).
  - Dentro de cnmp/, "Resolução nº X[/AAAA]" sem qualificador externo resolve exclusivamente em cnmp/ (cnmp-res-*),
    e "Resolução Conjunta nº X[/AAAA]" resolve exclusivamente em cnmp/ (cnmp-conj-*).
"""

from __future__ import annotations

import re
import sys
from collections import Counter
from pathlib import Path
from typing import Any

from common import (
    COLLECTIONS,
    INDICE_PATH,
    RELACOES_PATH,
    ROOT_DIR,
    active_collections,
    collection_dir,
    dump_frontmatter,
    ensure_dirs,
    format_numero_br,
    iter_collection_md_files,
    load_json,
    map_portal_situacao,
    normalize_numero,
    parse_frontmatter,
    sort_key_numero,
    state_path_for,
    write_json_if_changed,
    write_text_if_changed,
)

# Órgãos externos que NÃO pertencem às coleções GPGJ/Conjuntas/CNMP
OTHER_EXTERNAL_ORG_RE = re.compile(
    r"^\s*(?:,\s*de\s+[^,;.\n]{3,45})?\s*(?:do|da|dos|das)?\s*"
    r"(?:CONAMA|TSE|TRE|TJ|TJRJ|STF|STJ|CSMP|OECPJ|PGJ/[A-Z]{2}|ANVISA|BCB|CMN|CFM|OAB|"
    r"SENADO|C[ÂA]MARA|CONGRESSO|CONSUNI|CONANDA|CNAS|CONTRAN|ANS|ANEEL|ANATEL|CVM)\b",
    flags=re.IGNORECASE,
)

# Menção genérica a Resolução / Resolução Conjunta (captura qualificadores, número e data/ano opcional)
GENERIC_RES_RE = re.compile(
    r"(?P<full>(?:Resolu[çc](?:[ãa]o|[õo]es)|Res\.)"
    r"(?P<qual>(?:\s+(?:Conjunta|GPGJ|PGJ|CGMP|CNMP|CNJ|PRESI|CN|CSMP|OECPJ|GPGJ/CGMP|CNJ-CNMP|CNJ/CNMP|CNMP/CNJ|PRESI-CN|PRESI/CN|GPGJ/PRE)){0,4})"
    r"(?:\s+(?:do|da)\s+(?:CNMP|CNJ|GPGJ|PGJ|MPRJ))?"
    r"\s+n[º°o\.]*\s*(?P<num1>[\d\.]+(?:-[A-Za-z])?)"
    r"(?P<date1>(?:\s*/\s*(?P<yr1>\d{2,4})|\s*,?\s*de\s+\d{1,2}[º°]?\s+de\s+[a-zçãõáéíóú]+\s+de\s+(?P<yr1_ext>\d{4})|\s*,?\s*de\s+\d{2}/\d{2}/(?P<yr1_br>\d{4}))?)"
    r"(?P<tail>(?:(?:\s*,\s*|\s+e\s+)(?:(?:Resolu[çc](?:[ãa]o|[õo]es)|Res\.)\s*(?:(?:Conjunta|GPGJ|PGJ|CGMP|CNMP|CNJ|GPGJ/CGMP|CNJ-CNMP)\s*){0,3})?"
    r"n[º°o\.]*\s*[\d\.]+(?:-[A-Za-z])?"
    r"(?:\s*/\s*\d{2,4}|\s*,?\s*de\s+\d{1,2}[º°]?\s+de\s+[a-zçãõáéíóú]+\s+de\s+\d{4}|\s*,?\s*de\s+\d{2}/\d{2}/\d{4})?)*))",
    flags=re.IGNORECASE,
)

CHAIN_ITEM_RE = re.compile(
    r"n[º°o\.]*\s*(?P<num>[\d\.]+(?:-[A-Za-z])?)"
    r"(?:\s*/\s*(?P<yr>\d{2,4})|\s*,?\s*de\s+\d{1,2}[º°]?\s+de\s+[a-zçãõáéíóú]+\s+de\s+(?P<yr_ext>\d{4})|\s*,?\s*de\s+\d{2}/\d{2}/(?P<yr_br>\d{4}))?",
    flags=re.IGNORECASE,
)

# Verbos de alteração legislativa (ativa e passiva)
ALTER_VERB_RE = re.compile(
    r"\b(?:"
    r"altera(?:m|ndo|r|-se)?|"
    r"d[áa](?:o)?\s+nova\s+reda[çc][ãa]o|"
    r"acrescenta(?:m|ndo|r|-se)?|"
    r"inclui(?:m|ndo|r|-se)?|"
    r"modifica(?:m|ndo|r|-se)?|"
    r"substitui(?:m|ndo|r|-se)?|"
    r"prorroga(?:m|ndo|r|-se)?|"
    r"suprime(?:m|ndo|r|-se)?|"
    r"renumera(?:m|ndo|r|-se)?|"
    r"reformula(?:m|ndo|r|-se)?|"
    r"passa(?:m)?\s+a\s+vigorar|"
    r"fica(?:m)?\s+(?:alterad[oa]s?|acrescid[oa]s?|modificad[oa]s?|inclu[íi]d[oa]s?|suprimid[oa]s?|prorrogad[oa]s?|substitu[íi]d[oa]s?)"
    r")\b",
    flags=re.IGNORECASE,
)

# Verbos de revogação legislativa
REVOKE_VERB_RE = re.compile(
    r"\b(?:fica(?:m)?\s+revogad[oa]s?|revoga(?:m-se|-se|m|ndo-se|ndo|r)?)\b",
    flags=re.IGNORECASE,
)

# Indica que a revogação recai apenas sobre dispositivo específico (art., §, inciso, alínea, anexo)
PARTIAL_DEVICE_RE = re.compile(
    r"\b(?:art\.?|artigos?|par[áa]grafos?|§+|incisos?|al[íi]neas?|itens?|item|caput|anexos?|dispositivos?)\b",
    flags=re.IGNORECASE,
)


def parse_year_token(yr: str | None) -> int | None:
    if not yr:
        return None
    s = yr.strip()
    if len(s) == 4 and s.isdigit():
        val = int(s)
        return val if 1970 <= val <= 2035 else None
    if len(s) == 2 and s.isdigit():
        v = int(s)
        return (1900 + v) if v >= 70 else (2000 + v)
    return None


def normalize_for_matching(text: str) -> str:
    """Remove marcação Markdown inline e junta quebras de linha simples dentro de parágrafos."""
    cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    cleaned = cleaned.replace("**", "").replace("__", "").replace("_", "")
    paragraphs = re.split(r"\n{2,}", cleaned)
    joined = [re.sub(r"\s+", " ", p).strip() for p in paragraphs if p.strip()]
    return "\n\n".join(joined)


def split_clauses(text: str) -> list[str]:
    """Divide o texto em sentenças/cláusulas sem quebrar em abreviações (Res., art., nº) ou milhares (2.538)."""
    clauses: list[str] = []
    for para in text.split("\n\n"):
        parts = re.split(
            r";|(?<!\bRes)(?<!\bart)(?<!\barts)(?<!\bn)(?<!\binc)(?<!\bpar)(?<!\bDr)(?<!\bSr)(?<!\d)\.(?=\s+[A-ZÁÉÍÓÚÀÂÊÔÃÕ0-9]|\s*$)",
            para,
            flags=re.IGNORECASE,
        )
        for part in parts:
            p = part.strip()
            if p:
                clauses.append(p)
    return clauses


def strip_situacao_blockquote(body: str) -> str:
    return re.sub(r"^>\s*\*\*Situação normativa:\*\*.*$", "", body, flags=re.MULTILINE)


def has_eficacia_exaurida_note(body: str) -> bool:
    """Detecta se o cabeçalho editorial do PDF oficial classifica a norma como 'Eficácia Exaurida'."""
    body_pdf = strip_situacao_blockquote(body)
    body_pdf = re.sub(r"^#\s+.+$", "", body_pdf, count=1, flags=re.MULTILINE)
    head = re.sub(r"[*_~]+", " ", body_pdf.lstrip()[:800])
    head = re.sub(r"\s+", " ", head)
    return bool(re.search(r"\befic[áa]cia\s+exaurida\b", head, flags=re.IGNORECASE))


class CollectionResolver:
    """Resolve menções normativas para slugs inequívocos sem falsos positivos entre acervos."""

    def __init__(self, docs: dict[str, dict[str, Any]]) -> None:
        self.docs = docs
        self.gpgj_by_num: dict[str, str] = {}
        self.conj_by_num: dict[str, str] = {}
        self.cnmp_res_by_num_year: dict[tuple[str, int], str] = {}
        self.cnmp_res_by_num: dict[str, list[str]] = {}
        self.cnmp_conj_by_num_year: dict[tuple[str, int], str] = {}
        self.cnmp_conj_by_num: dict[str, list[str]] = {}

        for slug, doc in docs.items():
            col = doc["colecao"]
            num = doc["numero"]
            ano = doc["fm"].get("ano")
            ano_int = int(ano) if str(ano or "").isdigit() else None

            if not num:
                continue
            if col == "gpgj":
                self.gpgj_by_num.setdefault(num, slug)
            elif col == "conjuntas":
                self.conj_by_num.setdefault(num, slug)
            elif col == "cnmp":
                is_conj = slug.startswith("cnmp-conj-") or "conjunt" in str(doc["fm"].get("tipo_ato") or "").lower()
                if is_conj:
                    if ano_int is not None:
                        self.cnmp_conj_by_num_year.setdefault((num, ano_int), slug)
                    self.cnmp_conj_by_num.setdefault(num, []).append(slug)
                else:
                    if ano_int is not None:
                        self.cnmp_res_by_num_year.setdefault((num, ano_int), slug)
                    self.cnmp_res_by_num.setdefault(num, []).append(slug)

    def resolve_cnmp(self, num: str, year: int | None, is_conjunta: bool) -> str | None:
        if is_conjunta:
            if year is not None and (num, year) in self.cnmp_conj_by_num_year:
                return self.cnmp_conj_by_num_year[(num, year)]
            cands = self.cnmp_conj_by_num.get(num, [])
            if len(cands) == 1:
                return cands[0]
            return None

        if year is not None and (num, year) in self.cnmp_res_by_num_year:
            return self.cnmp_res_by_num_year[(num, year)]
        cands = self.cnmp_res_by_num.get(num, [])
        if len(cands) == 1:
            return cands[0]
        return None

    def extract_targets_from_window(self, window: str, src_col: str) -> list[tuple[str, str]]:
        """Extrai lista de alvos resolvidos como (target_col, target_slug_or_gpgj_num)."""
        found: list[tuple[str, str]] = []
        for m in GENERIC_RES_RE.finditer(window):
            full = m.group("full")
            qual = (m.group("qual") or "").strip().lower()
            trailing = window[m.end() : m.end() + 45]
            trailing_low = trailing.lower()

            # Ignora órgãos externos fora do nosso escopo (CONAMA, TSE, TJ, CSMP, OECPJ, etc.)
            if re.search(r"\b(?:csmp|oecpj|cgmp)\b", qual) and not re.search(r"gpgj", qual):
                continue
            if re.match(r"^\s*(?:do|da)?\s*(?:cnj)\b", qual) and "cnmp" not in qual and "cnmp" not in trailing_low:
                continue
            if not re.search(r"\b(?:gpgj|pgj|cnmp)\b", qual) and OTHER_EXTERNAL_ORG_RE.match(trailing):
                continue

            has_cnmp = bool(
                "cnmp" in qual
                or re.match(r"^\s*(?:do|da)?\s*cnmp\b", trailing_low)
                or re.match(r"^\s*(?:,\s*de\s+[^,;.\n]{3,45})?\s*(?:do|da)?\s*cnmp\b", trailing_low)
                or "presi-cn" in qual
                or "presi/cn" in qual
            )
            has_gpgj = bool(re.search(r"\b(?:gpgj|pgj)\b", qual))
            has_conj = "conjunt" in qual
            has_cgmp = "cgmp" in qual or "gpgj/cgmp" in qual

            # Determina a coleção alvo de forma estrita
            target_kind: str | None = None  # "gpgj" | "conjuntas" | "cnmp_res" | "cnmp_conj"
            if has_cnmp:
                target_kind = "cnmp_conj" if has_conj else "cnmp_res"
            elif has_conj:
                if has_gpgj or has_cgmp or src_col in ("gpgj", "conjuntas"):
                    # Evita confundir "Resolução Conjunta GPGJ/PRE" (eleitoral) com GPGJ/CGMP
                    if "pre" in qual and "cgmp" not in qual:
                        continue
                    target_kind = "conjuntas"
                elif src_col == "cnmp":
                    target_kind = "cnmp_conj"
            elif has_gpgj:
                target_kind = "gpgj"
            else:
                # Sem qualificador de órgão: resolve exclusivamente dentro do universo do documento de origem
                if src_col == "cnmp":
                    target_kind = "cnmp_res"
                else:
                    target_kind = "gpgj"

            if not target_kind:
                continue

            for item_m in CHAIN_ITEM_RE.finditer(full):
                norm = normalize_numero(item_m.group("num"))
                digits_m = re.match(r"^(\d+)", norm)
                if not digits_m:
                    continue
                num_int = int(digits_m.group(1))
                if not (1 <= num_int <= 9999):
                    continue
                yr = parse_year_token(item_m.group("yr") or item_m.group("yr_ext") or item_m.group("yr_br"))

                if target_kind == "gpgj":
                    slug = self.gpgj_by_num.get(norm)
                    if slug:
                        found.append(("gpgj", slug))
                    elif src_col == "gpgj":
                        # Preserva referências GPGJ históricas fora do catálogo apenas para atos GPGJ
                        found.append(("gpgj_ext", norm))
                elif target_kind == "conjuntas":
                    slug = self.conj_by_num.get(norm)
                    if slug:
                        found.append(("conjuntas", slug))
                elif target_kind == "cnmp_res":
                    slug = self.resolve_cnmp(norm, yr, is_conjunta=False)
                    if slug:
                        found.append(("cnmp", slug))
                elif target_kind == "cnmp_conj":
                    slug = self.resolve_cnmp(norm, yr, is_conjunta=True)
                    if slug:
                        found.append(("cnmp", slug))

        return found


def detect_relations_for_doc(
    doc: dict[str, Any],
    resolver: CollectionResolver,
) -> tuple[set[str], set[str], set[str], set[str]]:
    """Retorna (altera_slugs, revoga_slugs, altera_ext_gpgj_nums, revoga_ext_gpgj_nums)."""
    src_slug = doc["slug"]
    src_col = doc["colecao"]
    src_num = doc["numero"]
    src_ano_raw = doc["fm"].get("ano")
    src_ano = int(src_ano_raw) if str(src_ano_raw or "").isdigit() else None
    ementa = str(doc["fm"].get("ementa") or "")
    body = doc["body"]

    clean_body = strip_situacao_blockquote(body)
    clean_body = re.split(r"\n\*\*Detalhes do Ato Normativo\*\*", clean_body, maxsplit=1)[0]
    # Remove linhas de tabelas Markdown (anexos/quadros como CODANP) que não são cláusulas revogadoras/alteradoras
    clean_body = "\n".join(line for line in clean_body.split("\n") if not line.lstrip().startswith("|"))
    norm_text = normalize_for_matching(f"{ementa}\n\n{clean_body}")

    def _is_valid_target(target_slug: str) -> bool:
        tgt_doc = resolver.docs[target_slug]
        # Fronteira jurisdicional: atos do MPRJ (gpgj/conjuntas) não alteram/revogam atos do CNMP e vice-versa
        if (src_col == "cnmp") != (tgt_doc["colecao"] == "cnmp"):
            return False
        if src_ano is not None:
            tgt_ano_raw = tgt_doc["fm"].get("ano")
            tgt_ano = int(tgt_ano_raw) if str(tgt_ano_raw or "").isdigit() else None
            if tgt_ano is not None and tgt_ano > src_ano:
                return False
        return True

    alt_slugs: set[str] = set()
    rev_slugs: set[str] = set()
    alt_ext_nums: set[str] = set()
    rev_ext_nums: set[str] = set()

    for clause in split_clauses(norm_text):
        for vm in ALTER_VERB_RE.finditer(clause):
            window = clause[vm.start() : vm.start() + 350]
            rev_pos = REVOKE_VERB_RE.search(window[1:])
            if rev_pos:
                window = window[: rev_pos.start() + 1]
            for kind, val in resolver.extract_targets_from_window(window, src_col):
                if kind == "gpgj_ext":
                    if val != src_num:
                        alt_ext_nums.add(val)
                elif (
                    val != src_slug
                    and not (src_col == "gpgj" and kind == "gpgj" and resolver.docs[val]["numero"] == src_num)
                    and _is_valid_target(val)
                ):
                    alt_slugs.add(val)

        for vm in REVOKE_VERB_RE.finditer(clause):
            window = clause[vm.start() : vm.start() + 350]
            targets = resolver.extract_targets_from_window(window, src_col)
            if not targets:
                continue
            first_res = GENERIC_RES_RE.search(window)
            prefix = window[: first_res.start()] if first_res else window
            is_partial_device = bool(PARTIAL_DEVICE_RE.search(prefix))
            for kind, val in targets:
                if kind == "gpgj_ext":
                    if val == src_num:
                        continue
                    if is_partial_device:
                        alt_ext_nums.add(val)
                    else:
                        rev_ext_nums.add(val)
                else:
                    if (
                        val == src_slug
                        or (src_col == "gpgj" and kind == "gpgj" and resolver.docs[val]["numero"] == src_num)
                        or not _is_valid_target(val)
                    ):
                        continue
                    if is_partial_device:
                        alt_slugs.add(val)
                    else:
                        rev_slugs.add(val)

    alt_slugs -= rev_slugs
    alt_ext_nums -= rev_ext_nums
    return alt_slugs, rev_slugs, alt_ext_nums, rev_ext_nums


def format_doc_link(target_slug: str, src_dir: str, docs: dict[str, dict[str, Any]]) -> str:
    tgt = docs.get(target_slug)
    if not tgt:
        return target_slug
    col = tgt["colecao"]
    num = tgt["numero"]
    ano = tgt["fm"].get("ano")
    num_br = format_numero_br(num) if num else target_slug

    if col == "gpgj":
        label = f"Resolução nº {num_br}" if src_dir == tgt["colecao_dir"] else f"Resolução GPGJ nº {num_br}"
    elif col == "conjuntas":
        label = f"Resolução Conjunta GPGJ/CGMP nº {num_br}"
    elif col == "cnmp":
        tipo_ato = str(tgt["fm"].get("tipo_ato") or "Resolução CNMP")
        label = f"{tipo_ato} nº {num_br}/{ano}" if ano else f"{tipo_ato} nº {num_br}"
    else:
        label = target_slug

    if src_dir == tgt["colecao_dir"]:
        return f"[{label}](./{target_slug}.md)"
    return f"[{label}](../{tgt['colecao_dir']}/{target_slug}.md)"


def build_situacao_blockquote(
    col_key: str,
    src_dir: str,
    status: str,
    alterada_por_slugs: list[str],
    revogada_por_slugs: list[str],
    docs: dict[str, dict[str, Any]],
) -> str:
    org = "CNMP" if col_key == "cnmp" else "MPRJ"
    if status == "inexistente":
        return f"> **Situação normativa:** Ato inexistente no portal oficial do {org}."

    parts: list[str] = []
    if status == "exaurida":
        parts.append(f"Eficácia exaurida (conforme texto consolidado oficial do {org}).")
        if alterada_por_slugs:
            links = ", ".join(format_doc_link(s, src_dir, docs) for s in alterada_por_slugs)
            parts.append(f"Alterada anteriormente por {links}.")
    elif status == "revogada":
        if revogada_por_slugs:
            links = ", ".join(format_doc_link(s, src_dir, docs) for s in revogada_por_slugs)
            parts.append(f"Revogada por {links}.")
        else:
            if col_key == "cnmp":
                parts.append(f"Revogada (conforme portal oficial do {org}).")
            else:
                parts.append(f"Revogada / Eficácia exaurida (conforme portal oficial do {org}).")
        if alterada_por_slugs:
            links = ", ".join(format_doc_link(s, src_dir, docs) for s in alterada_por_slugs)
            parts.append(f"Alterada anteriormente por {links}.")
    elif status == "alterada":
        parts.append("Vigente (com alterações).")
        if alterada_por_slugs:
            links = ", ".join(format_doc_link(s, src_dir, docs) for s in alterada_por_slugs)
            parts.append(f"Alterada por {links}.")
        if revogada_por_slugs:
            links = ", ".join(format_doc_link(s, src_dir, docs) for s in revogada_por_slugs)
            parts.append(f"Dispositivos afetados por {links}.")
    else:
        parts.append("Vigente.")

    return f"> **Situação normativa:** {' '.join(parts)}"


def replace_situacao_blockquote(body: str, new_blockquote: str) -> str:
    pattern = re.compile(r"^>\s*\*\*Situação normativa:\*\*.*$", flags=re.MULTILINE)
    if pattern.search(body):
        return pattern.sub(new_blockquote, body, count=1)
    lines = body.split("\n")
    for i, line in enumerate(lines):
        if line.startswith("# "):
            lines.insert(i + 1, "")
            lines.insert(i + 2, new_blockquote)
            return "\n".join(lines)
    return f"{new_blockquote}\n\n{body}"


def escape_md_cell(val: str) -> str:
    return re.sub(r"\s+", " ", (val or "")).strip().replace("|", "\\|")


def ref_sort_key(ref: str, docs: dict[str, dict[str, Any]]) -> tuple[int, tuple[int, str], str]:
    if ref in docs:
        d = docs[ref]
        return (int(d["fm"].get("ano") or 0), sort_key_numero(d["numero"]), ref)
    return (0, sort_key_numero(ref), ref)


def encode_frontmatter_refs(
    src_col: str,
    target_slugs: set[str],
    ext_gpgj_nums: set[str],
    docs: dict[str, dict[str, Any]],
) -> list[str]:
    """Codifica referências no frontmatter:
    - Para pares intra-GPGJ, mantém número normalizado (retrocompatibilidade total com resolucoes/).
    - Para Conjuntas, CNMP ou links cruzados entre coleções, usa slug inequívoco.
    """
    encoded: set[str] = set()
    for s in target_slugs:
        if src_col == "gpgj" and docs[s]["colecao"] == "gpgj":
            encoded.add(docs[s]["numero"])
        else:
            encoded.add(s)
    if src_col == "gpgj":
        encoded.update(ext_gpgj_nums)
    return sorted(encoded, key=lambda r: ref_sort_key(r, docs))


def write_collection_repo_index(col_key: str, col_docs: list[dict[str, Any]]) -> None:
    """Atualiza conjuntas/index.md ou cnmp/index.md no repositório Git quando houver documentos."""
    if col_key not in ("conjuntas", "cnmp") or not col_docs:
        return
    cfg = COLLECTIONS[col_key]
    idx_path = collection_dir(col_key) / "index.md"
    c = Counter(str(d["fm"].get("status") or "vigente") for d in col_docs)

    if col_key == "conjuntas":
        title = "Resoluções Conjuntas GPGJ/CGMP do MPRJ"
        desc = "Índice completo das Resoluções Conjuntas GPGJ/CGMP do MPRJ."
        intro = (
            f"Acervo das **{len(col_docs)}** Resoluções Conjuntas GPGJ/CGMP do MPRJ "
            f"({c['vigente']} vigentes, {c['alterada']} alteradas, {c['revogada']} revogadas)."
        )
    else:
        title = "Atos e Normas do CNMP"
        desc = "Índice completo das Resoluções e Resoluções Conjuntas do Conselho Nacional do Ministério Público (CNMP)."
        intro = (
            f"Acervo dos **{len(col_docs)}** atos do CNMP — Resoluções e Resoluções Conjuntas "
            f"({c['vigente']} vigentes, {c['alterada']} alteradas, {c['revogada']} revogadas)."
        )

    lines = [
        "---",
        f"title: {title}",
        f"description: {desc}",
        "---",
        "",
        f"# {title}",
        "",
        intro,
        "",
        "| Ato | Data | Status | Ementa | Arquivo |",
        "|---|---|---|---|---|",
    ]
    for d in col_docs:
        fm = d["fm"]
        num = d["numero"]
        ano = fm.get("ano") or ""
        tipo = str(fm.get("tipo_ato") or cfg["tipo_ato_default"])
        ato_lbl = f"{tipo} nº {format_numero_br(num)}/{ano}" if num and ano else (f"{tipo} nº {format_numero_br(num)}" if num else d["slug"])
        lines.append(
            f"| {escape_md_cell(ato_lbl)} | {escape_md_cell(str(fm.get('data_publicacao') or ''))} | "
            f"{escape_md_cell(str(fm.get('status') or ''))} | {escape_md_cell(str(fm.get('ementa') or ''))} | "
            f"[{d['slug']}.md](./{d['slug']}.md) |"
        )
    write_text_if_changed(idx_path, "\n".join(lines) + "\n")


def run_link_graph() -> int:
    ensure_dirs()

    # Carrega todos os states ativos para obter situacao_portal oficial de cada coleção
    states_by_col: dict[str, dict[str, dict[str, Any]]] = {}
    for col_key in active_collections():
        states_by_col[col_key] = load_json(state_path_for(col_key), {})

    collection_files = iter_collection_md_files(active_collections())
    if not collection_files:
        print("Nenhum arquivo .md encontrado nas coleções ativas. Execute scripts/2_build_md.py primeiro.", flush=True)
        return 1

    docs: dict[str, dict[str, Any]] = {}
    for col_key, col_cfg, path in collection_files:
        slug = path.stem
        fm, body = parse_frontmatter(path.read_text(encoding="utf-8"))
        num = normalize_numero(str(fm.get("numero") or ""))
        st_rec = states_by_col.get(col_key, {}).get(slug, {})
        docs[slug] = {
            "path": path,
            "slug": slug,
            "colecao": col_key,
            "colecao_dir": col_cfg["dir"],
            "numero": num,
            "fm": fm,
            "body": body,
            "situacao_portal": (st_rec.get("situacao_portal") or "").strip(),
        }

    resolver = CollectionResolver(docs)

    # 1. Detecta arestas diretas por slug (preservando união para eventuais duplicidades de número em GPGJ)
    altera_slugs_map: dict[str, set[str]] = {s: set() for s in docs}
    revoga_slugs_map: dict[str, set[str]] = {s: set() for s in docs}
    altera_ext_map: dict[str, set[str]] = {s: set() for s in docs}
    revoga_ext_map: dict[str, set[str]] = {s: set() for s in docs}

    for slug, doc in docs.items():
        if not doc["numero"]:
            continue
        alt_s, rev_s, alt_ext, rev_ext = detect_relations_for_doc(doc, resolver)

        # Precedência de vigência (Ajuste 2 / Ajuste 4):
        # Se o alvo existe e a API/portal oficial diz "Vigente", nunca rebaixa para revogada -> reclassifica como alteração
        refined_alt_s = set(alt_s)
        refined_rev_s: set[str] = set()
        for tgt_slug in rev_s:
            tgt_portal_status = map_portal_situacao(docs[tgt_slug]["situacao_portal"])
            if tgt_portal_status == "vigente":
                refined_alt_s.add(tgt_slug)
            else:
                refined_rev_s.add(tgt_slug)
        refined_alt_s -= refined_rev_s

        # Em GPGJ, se existir número duplicado histórico (ex.: res-0447 e res-0447-id-13418),
        # agrega arestas no slug canônico do número para manter compatibilidade com o grafo GPGJ
        owner_slug = resolver.gpgj_by_num.get(doc["numero"], slug) if doc["colecao"] == "gpgj" else slug
        altera_slugs_map[owner_slug].update(refined_alt_s)
        revoga_slugs_map[owner_slug].update(refined_rev_s)
        altera_ext_map[owner_slug].update(alt_ext)
        revoga_ext_map[owner_slug].update(rev_ext)

    # Propaga arestas do slug canônico para eventuais duplicados históricos de GPGJ
    for slug, doc in docs.items():
        if doc["colecao"] == "gpgj" and doc["numero"]:
            canon = resolver.gpgj_by_num.get(doc["numero"])
            if canon and canon != slug:
                altera_slugs_map[slug] = set(altera_slugs_map[canon])
                revoga_slugs_map[slug] = set(revoga_slugs_map[canon])
                altera_ext_map[slug] = set(altera_ext_map[canon])
                revoga_ext_map[slug] = set(revoga_ext_map[canon])

    # Calcula reversos de forma estritamente bidirecional
    alterada_por_slugs_map: dict[str, set[str]] = {s: set() for s in docs}
    revogada_por_slugs_map: dict[str, set[str]] = {s: set() for s in docs}

    for src_slug, doc in docs.items():
        # Evita contagem duplicada em duplicatas históricas GPGJ
        if doc["colecao"] == "gpgj" and doc["numero"] and src_slug != resolver.gpgj_by_num.get(doc["numero"]):
            continue
        altera_slugs_map[src_slug] -= revoga_slugs_map[src_slug]
        altera_ext_map[src_slug] -= revoga_ext_map[src_slug]
        for tgt_slug in altera_slugs_map[src_slug]:
            alterada_por_slugs_map[tgt_slug].add(src_slug)
        for tgt_slug in revoga_slugs_map[src_slug]:
            revogada_por_slugs_map[tgt_slug].add(src_slug)

    # Propaga reversos também para duplicatas históricas GPGJ
    for slug, doc in docs.items():
        if doc["colecao"] == "gpgj" and doc["numero"]:
            canon = resolver.gpgj_by_num.get(doc["numero"])
            if canon and canon != slug:
                alterada_por_slugs_map[slug] = set(alterada_por_slugs_map[canon])
                revogada_por_slugs_map[slug] = set(revogada_por_slugs_map[canon])

    # 2. Atualiza frontmatter e bloco de situação normativa de cada .md
    updated_files = 0
    total_altera_edges = 0
    total_revoga_edges = 0
    cross_edges = 0
    counts_by_col: Counter[str] = Counter()

    relacoes_nodes: dict[str, dict[str, Any]] = {}
    relacoes_edges: list[dict[str, str]] = []

    col_order = {k: i for i, k in enumerate(active_collections())}
    sorted_slugs = sorted(
        docs.keys(),
        key=lambda s: (
            col_order.get(docs[s]["colecao"], 99),
            -(int(docs[s]["fm"].get("ano") or 0)) if docs[s]["colecao"] == "cnmp" else 0,
            -sort_key_numero(docs[s]["numero"])[0],
            sort_key_numero(docs[s]["numero"])[1],
            s,
        ),
    )

    docs_by_col: dict[str, list[dict[str, Any]]] = {k: [] for k in active_collections()}

    for slug in sorted_slugs:
        doc = docs[slug]
        col = doc["colecao"]
        num = doc["numero"]
        fm = dict(doc["fm"])
        counts_by_col[col] += 1

        alt_s = altera_slugs_map[slug]
        rev_s = revoga_slugs_map[slug]
        alt_by_s = sorted(alterada_por_slugs_map[slug], key=lambda x: ref_sort_key(x, docs))
        rev_by_s = sorted(revogada_por_slugs_map[slug], key=lambda x: ref_sort_key(x, docs))

        alt_list = encode_frontmatter_refs(col, alt_s, altera_ext_map[slug], docs)
        rev_list = encode_frontmatter_refs(col, rev_s, revoga_ext_map[slug], docs)
        alt_by_list = encode_frontmatter_refs(col, set(alt_by_s), set(), docs)
        rev_by_list = encode_frontmatter_refs(col, set(rev_by_s), set(), docs)

        is_canonical = not (col == "gpgj" and num and slug != resolver.gpgj_by_num.get(num))
        if is_canonical:
            total_altera_edges += len(alt_list)
            total_revoga_edges += len(rev_list)

        portal_status = map_portal_situacao(doc["situacao_portal"])
        if portal_status == "inexistente":
            final_status = "inexistente"
        elif portal_status == "revogada":
            if not rev_by_s and has_eficacia_exaurida_note(doc["body"]):
                final_status = "exaurida"
            else:
                final_status = "revogada"
        else:
            final_status = "alterada" if (alt_by_s or rev_by_s) else "vigente"

        fm["status"] = final_status
        fm["altera"] = alt_list
        fm["alterada_por"] = alt_by_list
        fm["revoga"] = rev_list
        fm["revogada_por"] = rev_by_list

        new_blockquote = build_situacao_blockquote(
            col_key=col,
            src_dir=doc["colecao_dir"],
            status=final_status,
            alterada_por_slugs=alt_by_s,
            revogada_por_slugs=rev_by_s,
            docs=docs,
        )
        new_body = replace_situacao_blockquote(doc["body"], new_blockquote)
        rendered = dump_frontmatter(fm, new_body)

        if write_text_if_changed(doc["path"], rendered):
            updated_files += 1

        doc["fm"] = fm
        docs_by_col[col].append(doc)

        relacoes_nodes[slug] = {
            "slug": slug,
            "colecao": col,
            "tipo_ato": str(fm.get("tipo_ato") or COLLECTIONS[col]["tipo_ato_default"]),
            "numero": num,
            "ano": fm.get("ano"),
            "data_publicacao": fm.get("data_publicacao") or "",
            "status": final_status,
            "situacao_portal": doc["situacao_portal"],
            "area": fm.get("area") or "",
            "tema": fm.get("tema") or "",
            "assunto": fm.get("assunto") or "",
            "altera": alt_list,
            "alterada_por": alt_by_list,
            "revoga": rev_list,
            "revogada_por": rev_by_list,
        }

        if is_canonical:
            for tgt_slug in sorted(alt_s, key=lambda x: ref_sort_key(x, docs)):
                if docs[tgt_slug]["colecao"] != col:
                    cross_edges += 1
                relacoes_edges.append(
                    {
                        "origem_slug": slug,
                        "destino_slug": tgt_slug,
                        "origem_colecao": col,
                        "destino_colecao": docs[tgt_slug]["colecao"],
                        "origem": num,
                        "destino": docs[tgt_slug]["numero"],
                        "tipo": "altera",
                    }
                )
            for ext_n in sorted(altera_ext_map[slug], key=sort_key_numero):
                relacoes_edges.append(
                    {
                        "origem_slug": slug,
                        "destino_slug": "",
                        "origem_colecao": col,
                        "destino_colecao": "gpgj",
                        "origem": num,
                        "destino": ext_n,
                        "tipo": "altera",
                    }
                )
            for tgt_slug in sorted(rev_s, key=lambda x: ref_sort_key(x, docs)):
                if docs[tgt_slug]["colecao"] != col:
                    cross_edges += 1
                relacoes_edges.append(
                    {
                        "origem_slug": slug,
                        "destino_slug": tgt_slug,
                        "origem_colecao": col,
                        "destino_colecao": docs[tgt_slug]["colecao"],
                        "origem": num,
                        "destino": docs[tgt_slug]["numero"],
                        "tipo": "revoga",
                    }
                )
            for ext_n in sorted(revoga_ext_map[slug], key=sort_key_numero):
                relacoes_edges.append(
                    {
                        "origem_slug": slug,
                        "destino_slug": "",
                        "origem_colecao": col,
                        "destino_colecao": "gpgj",
                        "origem": num,
                        "destino": ext_n,
                        "tipo": "revoga",
                    }
                )

    # 3. Gera graph/relacoes.json
    relacoes_payload = {
        "total_resolucoes": len(docs),
        "por_colecao": {k: counts_by_col.get(k, 0) for k in active_collections()},
        "total_relacoes_altera": total_altera_edges,
        "total_relacoes_revoga": total_revoga_edges,
        "total_relacoes_cruzadas": cross_edges,
        "nos": relacoes_nodes,
        "arestas": relacoes_edges,
    }
    write_json_if_changed(RELACOES_PATH, relacoes_payload)

    # 4. Gera graph/INDICE.md unificado (todas as coleções ativas)
    resumo_cols = " · ".join(
        f"{COLLECTIONS[k]['label']}: **{counts_by_col.get(k, 0)}**" for k in active_collections()
    )
    lines = [
        "# Índice Geral do Acervo Normativo (MPRJ + CNMP)",
        "",
        f"Total de atos indexados: **{len(docs)}** ({resumo_cols}) | "
        f"Relações mapeadas: **{total_altera_edges}** alterações e **{total_revoga_edges}** revogações.",
        "",
        "| Coleção | Nº | Data | Status | Área | Tema | Assunto | Ementa | Arquivo |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for slug in sorted_slugs:
        doc = docs[slug]
        fm = doc["fm"]
        col = doc["colecao"]
        col_dir = doc["colecao_dir"]
        tipo_lbl = str(fm.get("tipo_ato") or COLLECTIONS[col]["tipo_ato_default"])
        num = str(fm.get("numero") or "")
        ano = fm.get("ano") or ""
        num_label = f"{format_numero_br(num)}/{ano}" if num and ano else (format_numero_br(num) or slug)
        data_pub = escape_md_cell(str(fm.get("data_publicacao") or ""))
        status = escape_md_cell(str(fm.get("status") or ""))
        area = escape_md_cell(str(fm.get("area") or "-"))
        tema = escape_md_cell(str(fm.get("tema") or "-"))
        assunto = escape_md_cell(str(fm.get("assunto") or "-"))
        ementa = escape_md_cell(str(fm.get("ementa") or ""))
        link = f"[{slug}.md](../{col_dir}/{slug}.md)"
        lines.append(
            f"| {escape_md_cell(tipo_lbl)} | {num_label} | {data_pub} | {status} | {area} | {tema} | {assunto} | {ementa} | {link} |"
        )

    write_text_if_changed(INDICE_PATH, "\n".join(lines) + "\n")

    # 5. Atualiza conjuntas/index.md e cnmp/index.md no repositório quando houver atos
    for col_key in ("conjuntas", "cnmp"):
        if docs_by_col.get(col_key):
            write_collection_repo_index(col_key, docs_by_col[col_key])

    print(
        f"Resumo link_graph: total={len(docs)} ({dict(counts_by_col)}), arquivos_atualizados={updated_files}, "
        f"altera={total_altera_edges}, revoga={total_revoga_edges}, cruzadas={cross_edges}",
        flush=True,
    )
    return 0


def main() -> int:
    return run_link_graph()


if __name__ == "__main__":
    sys.exit(main())
