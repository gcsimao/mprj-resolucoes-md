"""Constrói o grafo bidirecional de alterações/revogações, atualiza frontmatters e gera graph/*."""

from __future__ import annotations

import re
import sys
from pathlib import Path
from typing import Any

from common import (
    COLLECTIONS,
    INDICE_PATH,
    RELACOES_PATH,
    RESOLUCOES_DIR,
    STATE_PATH,
    dump_frontmatter,
    ensure_dirs,
    format_numero_br,
    iter_collection_md_files,
    load_json,
    map_portal_situacao,
    normalize_numero,
    parse_frontmatter,
    slug_for_numero,
    sort_key_numero,
    write_json_if_changed,
    write_text_if_changed,
)

# Padrão para capturar números de resoluções GPGJ (ou Resoluções sem qualificador de outro órgão)
# Evita falsos positivos de Resoluções CNMP, CONAMA, TSE, TJ, CSMP, OECPJ, etc.
EXTERNAL_ORG_RE = re.compile(
    r"^\s*(?:do|da|dos|das)?\s*(?:CNMP|CNJ|CONAMA|TSE|TRE|TJ|STF|STJ|CSMP|OECPJ|CGMP|PGJ/[A-Z]{2}|ANVISA|BCB|CMN|CFM|OAB|SENADO|C[ÂA]MARA|CONGRESSO|CONSUNI)\b",
    flags=re.IGNORECASE,
)

# Captura menções a resoluções dentro de uma cláusula (suportando múltiplas resoluções na mesma frase)
RES_MENTION_RE = re.compile(
    r"(?:Resolu[çc](?:[ãa]o|[õo]es)|Res\.)"
    r"(?:\s+(?:GPGJ|PGJ))?"
    r"(?:\s+n[º°o\.]*|\s+n\.)"
    r"\s*([\d\.]+(?:-[A-Za-z])?)"
    r"(?:\s*/\s*\d{2,4}|\s*,\s*de\s+\d{1,2}\s+de\s+[a-zçãõáéíóú]+\s+de\s+\d{4}|\s*,\s*de\s+\d{2}/\d{2}/\d{4})?"
    r"(?:(?:\s*,\s*|\s+e\s+)(?:(?:Resolu[çc](?:[ãa]o|[õo]es)|Res\.)\s*(?:(?:GPGJ|PGJ)\s*)?)?(?:n[º°o\.]*\s*)([\d\.]+(?:-[A-Za-z])?)"
    r"(?:\s*/\s*\d{2,4}|\s*,\s*de\s+\d{1,2}\s+de\s+[a-zçãõáéíóú]+\s+de\s+\d{4}|\s*,\s*de\s+\d{2}/\d{2}/\d{4})?)*",
    flags=re.IGNORECASE,
)

# Extrai todos os números dentro de um trecho já identificado como referência a Resoluções GPGJ
NUM_EXTRACT_RE = re.compile(r"n[º°o\.]*\s*([\d\.]+(?:-[A-Za-z])?)", flags=re.IGNORECASE)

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


def normalize_for_matching(text: str) -> str:
    """Remove marcação Markdown inline e junta quebras de linha simples dentro de parágrafos."""
    # Converte links Markdown [texto](url) para apenas texto
    cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    # Remove negrito/itálico
    cleaned = cleaned.replace("**", "").replace("__", "").replace("_", "")
    # Preserva parágrafos (\n\n), mas colapsa quebras de linha simples em espaço
    paragraphs = re.split(r"\n{2,}", cleaned)
    joined = [re.sub(r"\s+", " ", p).strip() for p in paragraphs if p.strip()]
    return "\n\n".join(joined)


def split_clauses(text: str) -> list[str]:
    """Divide o texto em sentenças/cláusulas sem quebrar em abreviações (Res., art., nº) ou milhares (2.538)."""
    clauses: list[str] = []
    for para in text.split("\n\n"):
        # Divide em ';' ou em '.' seguido de espaço/fim, exceto após abreviações comuns ou entre dígitos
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


def extract_res_numbers_from_clause(clause: str) -> list[str]:
    """Extrai números normalizados de resoluções GPGJ mencionados em uma cláusula."""
    found: list[str] = []
    for m in RES_MENTION_RE.finditer(clause):
        span_text = m.group(0)
        # Ignora se logo após "Resolução" vier órgão externo (ex.: "Resolução CNMP nº ...")
        after_res = re.sub(r"^(?:Resolu[çc](?:[ãa]o|[õo]es)|Res\.)\s*", "", span_text, flags=re.IGNORECASE)
        if EXTERNAL_ORG_RE.match(after_res):
            continue
        # Verifica também o contexto imediatamente anterior/posterior para evitar "Resolução Conjunta" de outro órgão
        trailing = clause[m.end() : m.end() + 30]
        if EXTERNAL_ORG_RE.match(trailing):
            continue
        for num_m in NUM_EXTRACT_RE.finditer(span_text):
            norm = normalize_numero(num_m.group(1))
            # Filtra anos acidentais ou números absurdos (resoluções MPRJ estão em 1..9999)
            digits_m = re.match(r"^(\d+)", norm)
            if not digits_m:
                continue
            num_int = int(digits_m.group(1))
            if 1 <= num_int <= 9999:
                found.append(norm)
    return found


def strip_situacao_blockquote(body: str) -> str:
    """Remove o bloco '> **Situação normativa:** ...' para não re-capturar links gerados pelo próprio script."""
    return re.sub(r"^>\s*\*\*Situação normativa:\*\*.*$", "", body, flags=re.MULTILINE)


def detect_relations(source_num: str, ementa: str, body: str) -> tuple[set[str], set[str]]:
    """Detecta resoluções alteradas e revogadas por `source_num` via regex de técnica legislativa."""
    clean_body = strip_situacao_blockquote(body)
    # Remove a seção 'Detalhes do Ato Normativo' ao final dos PDFs consolidados (evita ruído)
    clean_body = re.split(r"\n\*\*Detalhes do Ato Normativo\*\*", clean_body, maxsplit=1)[0]
    norm_text = normalize_for_matching(f"{ementa}\n\n{clean_body}")

    altera: set[str] = set()
    revoga: set[str] = set()

    for clause in split_clauses(norm_text):
        # Procura verbos de alteração e analisa o trecho a partir do verbo (até 350 chars)
        for vm in ALTER_VERB_RE.finditer(clause):
            window = clause[vm.start() : vm.start() + 350]
            # Interrompe janela se houver outro verbo de revogação posterior para não misturar
            rev_pos = REVOKE_VERB_RE.search(window[1:])
            if rev_pos:
                window = window[: rev_pos.start() + 1]
            for target in extract_res_numbers_from_clause(window):
                if target != source_num:
                    altera.add(target)

        # Procura verbos de revogação e analisa o trecho a partir do verbo (até 350 chars)
        for vm in REVOKE_VERB_RE.finditer(clause):
            window = clause[vm.start() : vm.start() + 350]
            targets = extract_res_numbers_from_clause(window)
            if not targets:
                continue
            first_res = RES_MENTION_RE.search(window)
            prefix = window[: first_res.start()] if first_res else window
            is_partial_device = bool(PARTIAL_DEVICE_RE.search(prefix))
            for target in targets:
                if target == source_num:
                    continue
                if is_partial_device:
                    altera.add(target)
                else:
                    revoga.add(target)

    # Se uma mesma norma aparece em revoga e altera, prevalece revoga na saída direta
    altera -= revoga
    return altera, revoga


def format_res_link(num: str, num_to_slug: dict[str, str]) -> str:
    label = f"Resolução nº {format_numero_br(num)}"
    slug = num_to_slug.get(num)
    if slug:
        return f"[{label}](./{slug}.md)"
    return label


def build_situacao_blockquote(
    status: str,
    situacao_portal: str,
    alterada_por: list[str],
    revogada_por: list[str],
    num_to_slug: dict[str, str],
) -> str:
    if status == "inexistente":
        return "> **Situação normativa:** Ato inexistente no portal oficial do MPRJ."

    parts: list[str] = []
    if status == "revogada":
        if revogada_por:
            links = ", ".join(format_res_link(n, num_to_slug) for n in revogada_por)
            parts.append(f"Revogada por {links}.")
        else:
            parts.append("Revogada / Eficácia exaurida (conforme portal oficial do MPRJ).")
        if alterada_por:
            links = ", ".join(format_res_link(n, num_to_slug) for n in alterada_por)
            parts.append(f"Alterada anteriormente por {links}.")
    elif status == "alterada":
        parts.append("Vigente (com alterações).")
        if alterada_por:
            links = ", ".join(format_res_link(n, num_to_slug) for n in alterada_por)
            parts.append(f"Alterada por {links}.")
        if revogada_por:
            links = ", ".join(format_res_link(n, num_to_slug) for n in revogada_por)
            parts.append(f"Dispositivos afetados por {links}.")
    else:
        parts.append("Vigente.")

    return f"> **Situação normativa:** {' '.join(parts)}"


def replace_situacao_blockquote(body: str, new_blockquote: str) -> str:
    pattern = re.compile(r"^>\s*\*\*Situação normativa:\*\*.*$", flags=re.MULTILINE)
    if pattern.search(body):
        return pattern.sub(new_blockquote, body, count=1)
    # Caso não exista, insere logo após o título H1
    lines = body.split("\n")
    for i, line in enumerate(lines):
        if line.startswith("# "):
            lines.insert(i + 1, "")
            lines.insert(i + 2, new_blockquote)
            return "\n".join(lines)
    return f"{new_blockquote}\n\n{body}"


def escape_md_cell(val: str) -> str:
    return re.sub(r"\s+", " ", (val or "")).strip().replace("|", "\\|")


def run_link_graph() -> int:
    ensure_dirs()
    state: dict[str, dict[str, Any]] = load_json(STATE_PATH, {})

    collection_files = iter_collection_md_files()
    if not collection_files:
        print("Nenhum arquivo .md encontrado nas coleções configuradas. Execute scripts/2_build_md.py primeiro.", flush=True)
        return 1

    # Carrega todos os arquivos .md de todas as coleções (resolucoes/, conjuntas/, cnmp/, referencia-base/)
    docs: dict[str, dict[str, Any]] = {}
    num_to_slug: dict[str, str] = {}

    for col_key, col_cfg, path in collection_files:
        slug = path.stem
        fm, body = parse_frontmatter(path.read_text(encoding="utf-8"))
        num = normalize_numero(str(fm.get("numero") or ""))
        docs[slug] = {
            "path": path,
            "slug": slug,
            "colecao": col_key,
            "colecao_dir": col_cfg["dir"],
            "numero": num,
            "fm": fm,
            "body": body,
            "situacao_portal": (state.get(slug, {}).get("situacao_portal") or "").strip(),
        }
        if col_key == "gpgj" and num and num not in num_to_slug:
            num_to_slug[num] = slug

    # 1. Detecta arestas diretas (altera / revoga) a partir do texto de cada resolução
    altera_map: dict[str, set[str]] = {num: set() for num in num_to_slug}
    revoga_map: dict[str, set[str]] = {num: set() for num in num_to_slug}
    alterada_por_map: dict[str, set[str]] = {num: set() for num in num_to_slug}
    revogada_por_map: dict[str, set[str]] = {num: set() for num in num_to_slug}

    for slug, doc in docs.items():
        src_num = doc["numero"]
        if not src_num:
            continue
        ementa = str(doc["fm"].get("ementa") or "")
        alt_targets, rev_targets = detect_relations(src_num, ementa, doc["body"])

        # Precedência de vigência (Ajuste 4): se o alvo existe e a API diz "Vigente",
        # uma detecção de revogação não deve derrubá-lo para revogada — reclassifica como alteração
        refined_alt = set(alt_targets)
        refined_rev: set[str] = set()
        for tgt in rev_targets:
            tgt_slug = num_to_slug.get(tgt)
            if tgt_slug:
                tgt_portal_status = map_portal_situacao(docs[tgt_slug]["situacao_portal"])
                if tgt_portal_status == "vigente":
                    refined_alt.add(tgt)
                    continue
            refined_rev.add(tgt)

        refined_alt -= refined_rev
        altera_map[src_num].update(refined_alt)
        revoga_map[src_num].update(refined_rev)

    # Garante disjunção (revoga prevalece sobre altera) e calcula arestas reversas de forma consistente
    for src_num in num_to_slug:
        altera_map[src_num] -= revoga_map[src_num]
        for tgt in altera_map[src_num]:
            if tgt in alterada_por_map:
                alterada_por_map[tgt].add(src_num)
        for tgt in revoga_map[src_num]:
            if tgt in revogada_por_map:
                revogada_por_map[tgt].add(src_num)

    # 2. Atualiza frontmatter e bloco de situação normativa de cada .md
    updated_files = 0
    total_altera_edges = 0
    total_revoga_edges = 0

    relacoes_nodes: dict[str, dict[str, Any]] = {}
    relacoes_edges: list[dict[str, str]] = []

    sorted_slugs = sorted(
        docs.keys(),
        key=lambda s: sort_key_numero(docs[s]["numero"]),
        reverse=True,
    )

    for slug in sorted_slugs:
        doc = docs[slug]
        num = doc["numero"]
        fm = dict(doc["fm"])

        alt_list = sorted(altera_map.get(num, set()), key=sort_key_numero)
        alt_by_list = sorted(alterada_por_map.get(num, set()), key=sort_key_numero)
        rev_list = sorted(revoga_map.get(num, set()), key=sort_key_numero)
        rev_by_list = sorted(revogada_por_map.get(num, set()), key=sort_key_numero)

        if slug == num_to_slug.get(num):
            total_altera_edges += len(alt_list)
            total_revoga_edges += len(rev_list)

        # Status soberano pela API (Ajuste 4)
        portal_status = map_portal_situacao(doc["situacao_portal"])
        if portal_status == "inexistente":
            final_status = "inexistente"
        elif portal_status == "revogada":
            final_status = "revogada"
        else:
            # API retornou "Vigente": nunca sobrescreve para "revogada"
            final_status = "alterada" if (alt_by_list or rev_by_list) else "vigente"

        fm["status"] = final_status
        fm["altera"] = alt_list
        fm["alterada_por"] = alt_by_list
        fm["revoga"] = rev_list
        fm["revogada_por"] = rev_by_list

        new_blockquote = build_situacao_blockquote(
            final_status,
            doc["situacao_portal"],
            alt_by_list,
            rev_by_list,
            num_to_slug,
        )
        new_body = replace_situacao_blockquote(doc["body"], new_blockquote)
        rendered = dump_frontmatter(fm, new_body)

        if write_text_if_changed(doc["path"], rendered):
            updated_files += 1

        # Atualiza cópia em memória para o índice
        doc["fm"] = fm

        relacoes_nodes[slug] = {
            "slug": slug,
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
        if slug == num_to_slug.get(num):
            for tgt in alt_list:
                relacoes_edges.append({"origem": num, "destino": tgt, "tipo": "altera"})
            for tgt in rev_list:
                relacoes_edges.append({"origem": num, "destino": tgt, "tipo": "revoga"})

    # 3. Gera graph/relacoes.json
    relacoes_payload = {
        "total_resolucoes": len(docs),
        "total_relacoes_altera": total_altera_edges,
        "total_relacoes_revoga": total_revoga_edges,
        "nos": relacoes_nodes,
        "arestas": relacoes_edges,
    }
    write_json_if_changed(RELACOES_PATH, relacoes_payload)

    # 4. Gera graph/INDICE.md (ordenado da mais recente para a mais antiga, com taxonomia da API)
    lines = [
        "# Índice de Resoluções GPGJ do MPRJ",
        "",
        f"Total de resoluções indexadas: **{len(docs)}** | "
        f"Relações mapeadas: **{total_altera_edges}** alterações e **{total_revoga_edges}** revogações.",
        "",
        "| Nº | Data | Status | Área | Tema | Assunto | Ementa | Arquivo |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for slug in sorted_slugs:
        fm = docs[slug]["fm"]
        num = str(fm.get("numero") or "")
        ano = fm.get("ano") or ""
        num_label = f"{format_numero_br(num)}/{ano}" if num and ano else (format_numero_br(num) or slug)
        data_pub = escape_md_cell(str(fm.get("data_publicacao") or ""))
        status = escape_md_cell(str(fm.get("status") or ""))
        area = escape_md_cell(str(fm.get("area") or "-"))
        tema = escape_md_cell(str(fm.get("tema") or "-"))
        assunto = escape_md_cell(str(fm.get("assunto") or "-"))
        ementa = escape_md_cell(str(fm.get("ementa") or ""))
        link = f"[{slug}.md](../resolucoes/{slug}.md)"
        lines.append(f"| {num_label} | {data_pub} | {status} | {area} | {tema} | {assunto} | {ementa} | {link} |")

    write_text_if_changed(INDICE_PATH, "\n".join(lines) + "\n")

    print(
        f"Resumo link_graph: resolucoes={len(docs)}, arquivos_atualizados={updated_files}, "
        f"altera={total_altera_edges}, revoga={total_revoga_edges}",
        flush=True,
    )
    return 0


def main() -> int:
    return run_link_graph()


if __name__ == "__main__":
    sys.exit(main())
