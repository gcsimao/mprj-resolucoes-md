"""Gera o conteúdo da wiki Quartz 4 em site/content/ a partir de resolucoes/, conjuntas/, cnmp/ e graph/relacoes.json.

Funcionalidades:
- Não altera nenhum arquivo versionado no Git (site/content/ é gitignored).
- Mapeia os 3 acervos ativos com estrutura uniforme por ano:
    resolucoes/<ano>/res-XXXX.md
    conjuntas/<ano>/conj-XXXX.md
    cnmp/<ano>/cnmp-res-XXXX-AAAA.md | cnmp-conj-XXXX-AAAA.md
  e gera a Legislação Estruturante em páginas planas referencia-base/ref-*.md + índice por bloco
  (ver scripts/wiki_referencia.py), com auto-links das resoluções para os artigos citados
  (#art-X validado no diploma alvo; ver scripts/referencia_linker.py).
- Converte links de PDFs oficiais (MPRJ GPGJ, Resoluções Conjuntas e CNMP) e menções em texto puro
  em links internos navegáveis do Quartz (com Popovers, Backlinks e Grafo Local), inclusive links
  cruzados reais entre GPGJ, Conjuntas e CNMP, com zero falsos positivos entre acervos.
- Aplica pílulas coloridas de status normativo e callout de destaque (título + objeto/ementa)
  uniformemente nas 3 coleções.
"""

from __future__ import annotations

import html
import posixpath
import re
import shutil
import sys
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse, urlsplit

import yaml

from common import (
    COLLECTIONS,
    RELACOES_PATH,
    ROOT_DIR,
    active_collections,
    format_numero_br,
    iter_collection_md_files,
    load_json,
    normalize_numero,
    parse_frontmatter,
    sort_key_numero,
    referencia_enabled,
    state_path_for,
)
from referencia import fold_text, load_catalog
from link_reanchor import LinkReanchor
from referencia_linker import ART_PREFIX_RE, ReferenciaLinker
from wiki_referencia import build_referencia_pages
from wiki_art_anchors import inject_article_anchors, link_article_fragments
from wiki_areas import (
    GERAL,
    SEM_CLASSIFICACAO,
    AreaPageHelpers,
    AreaTemaTree,
    build_area_tema_pages,
    canonical_temas,
)

# Auto-linker da Legislação Estruturante (inicializado em build_wiki_content)
_REF_LINKER: ReferenciaLinker | None = None
_REANCHOR: LinkReanchor | None = None

WIKI_CONTENT_DIR = ROOT_DIR / "site" / "content"

STATUS_LABELS_LONG = {
    "vigente": "Vigente",
    "alterada": "Vigente (alterada)",
    "exaurida": "Eficácia exaurida",
    "revogada": "Revogada",
    "parcial": "Revogada parcialmente",
    "inexistente": "Ato inexistente",
}

STATUS_LABELS_SHORT = {
    "vigente": "Vigente",
    "alterada": "Alterada",
    "exaurida": "Exaurida",
    "revogada": "Revogada",
    "parcial": "Parcial",
    "inexistente": "Ato Inexistente",
}

MD_TOKEN_RE = re.compile(r"(\[[^\]]*\]\([^)]*\)|`[^`]*`)")
MD_LINK_RE = re.compile(r"\[([^\]]*)\]\(([^)]+)\)")

# Saneamento de links quebrados por linha e vazamento de span do pymupdf4llm
MERGE_STRIKE_RE = re.compile(r"~~\[([^\]]+)\]\(([^)\s]+)\)~~[ \t]*\n[ \t]*~~\[([^\]]+)\]\(\2\)~~")
MERGE_ITALIC_RE = re.compile(r"_\[([^\]]+)\]\(([^)\s]+)\)_[ \t]*\n[ \t]*_\[([^\]]+)\]\(\2\)_")
MERGE_BOLD_RE = re.compile(r"\*\*\[([^\]]+)\]\(([^)\s]+)\)\*\*[ \t]*\n[ \t]*\*\*\[([^\]]+)\]\(\2\)\*\*")
MERGE_PLAIN_RE = re.compile(r"\[([^\]]+)\]\(([^)\s]+)\)[ \t]*\n[ \t]*\[([^\]]+)\]\(\2\)")
MERGE_INLINE_RE = re.compile(r"\[([^\]]+)\]\(([^)\s]+)\)[ \t]+\[([^\]]+)\]\(\2\)")

_CIT_DATE_OPT = (
    r"(?:"
    r"\s*/\s*\d{2,4}"
    r"|\s*,?\s*de\s+\d{1,2}[º°]?\s+de\s+[a-zçãõáéíóú]+\s+de\s+\d{4}"
    r"|\s*,?\s*de\s+\d{1,2}[./]\d{1,2}[./]\d{2,4}"
    r")"
)
# Órgão/qualificador opcional entre o tipo do ato e o "nº". As siglas são sensíveis a maiúsculas
# ((?-i:…)) para não engolir palavras comuns ("Ato que dispõe…").
_CIT_ORG_OPT = (
    r"(?:\s+(?:Conjunt[ao]s?|Normativ[ao]|Executiv[ao]|Regulamentar|Administrativ[ao]|Vinculante"
    r"|(?-i:[A-Z][A-Z0-9]{1,9}(?:\s?[/-]\s?[A-Z][A-Z0-9]{1,9}){0,3}))){0,3}"
)
RES_CIT_TRIM_RE = re.compile(
    r"(?:Resolu[çc](?:[ãa]o|[õo]es)|Res\.?)"
    r"(?:\s+(?:Conjuntas?|GPGJ|PGJ|CGMP|CNMP|CNJ|CSMP|OECPJ|PRESI|CN|GPGJ\s*/\s*CGMP|CNJ[-/]CNMP|CNMP[-/]CNJ|PRESI[-/]CN|GPGJ[-/]PRE|d[oa]\s+(?:CNMP|CNJ|GPGJ|PGJ|MPRJ))){0,5}"
    r"\s+n[º°o\.]*\s*(?P<num>[\d\.]+(?:-[A-Za-z])?)"
    rf"{_CIT_DATE_OPT}?"
    r"(?:(?:\s*,\s*|\s+e\s+)(?:(?:Resolu[çc](?:[ãa]o|[õo]es)|Res\.?)\s*(?:(?:Conjuntas?|GPGJ|PGJ|CGMP|CNMP|CNJ|GPGJ\s*/\s*CGMP)\s*){0,3})?"
    rf"n[º°o\.]*\s*[\d\.]+(?:-[A-Za-z])?{_CIT_DATE_OPT}?)*",
    flags=re.IGNORECASE,
)
EXT_CIT_TRIM_RE = re.compile(
    r"(?:"
    r"Lei(?:\s+Complementar)?(?:\s+(?:Federal|Estadual|Est\.|Org[âa]nica(?:\s+d[oa]\s+(?:Minist[ée]rio\s+P[úu]blico|Assist[êe]ncia\s+Judici[áa]ria)(?:\s+do\s+Estado\s+do\s+Rio\s+de\s+Janeiro)?)?))?"
    r"|Decreto(?:-Lei)?(?:\s+(?:Federal|Estadual|Legislativo))?"
    r"|Medida\s+Provis[óo]ria"
    r"|Emenda\s+Constitucional"
    # Atos infralegais e judiciais, com órgão/qualificador opcional (CNJ, OE, TJ/OE, TJRJ, STF, TCE-RJ, CSMP…)
    r"|(?:(?<![\wÀ-ÿ])(?:Resolu[çc][ãa]o|Res\.|Recomenda[çc][ãa]o|Rec\.|Provimento|Prov\.|Portaria"
    r"|Delibera[çc][ãa]o|Ato|Instru[çc][ãa]o\s+Normativa|Ordem\s+de\s+Servi[çc]o|Enunciado|S[úu]mula)"
    rf"{_CIT_ORG_OPT})"
    r")"
    r"\s+n[º°o\.]*\s*(?P<num>\d+(?:\.\d+)*(?:-[A-Za-z]\b)?)"
    rf"{_CIT_DATE_OPT}?",
    flags=re.IGNORECASE,
)
# Diplomas legais propriamente ditos: têm preferência em links de portais de legislação (Planalto, ALERJ…)
EXT_LAW_KIND_RE = re.compile(r"^(?:Lei|Decreto|Medida|Emenda)", flags=re.IGNORECASE)
# Portais de legislação: o nome do arquivo costuma trazer o número do diploma (l8625.htm, lcp75.htm…)
EXT_LAW_URL_TOKENS = (
    "planalto.gov.br",
    "alerj.rj.gov.br",
    "pesquisaatosdoexecutivo",
    "camara.leg.br",
    "senado.leg.br",
    "lei_",
    "decreto_",
    "del",
    "/lcp",
)
# Demais portais jurídicos/institucionais (CNJ, TJRJ, STF, STJ, TCE, Imprensa Nacional, IOERJ, CNMP, MPs…)
EXT_INST_HOST_SUFFIXES = (".jus.br", ".gov.br", ".leg.br", ".mp.br", ".tc.br", ".def.br")
EXT_INST_HOSTS = ("ioerj.com.br", "atosoficiais.com.br")
STRAY_NUM_RE = re.compile(r"\bn[º°]\s*\d")
# Outro ato citado sem "nº" (ex.: "Resolução TJ/OE 16/2009"): pode ser o verdadeiro alvo do link
STRAY_ACT_RE = re.compile(
    r"(?:Resolu[çc]|\bRes\.|Recomenda[çc]|\bRec\.|Provimento|Portaria|Delibera[çc]|\bAto\b|\bLei\b|Decreto|Enunciado|S[úu]mula|Instru[çc])"
    r"[^,;.()]{0,30}?\d",
    flags=re.IGNORECASE,
)
# Data que a citação não absorveu por fugir do padrão (", DE 28 DE AGOSTO 2012", ", de 20 de junho de 2022" após "/2022")
DATE_TAIL_RE = re.compile(
    r"^\s*,?\s*de\s+\d{1,2}[º°]?\s+(?:de\s+)?[a-zçãõáéíóú]+\s+(?:de\s+)?\d{4}",
    flags=re.IGNORECASE,
)


def _is_inst_host(url: str) -> bool:
    try:
        host = (urlsplit(url).hostname or "").lower()
    except ValueError:
        return False
    if not host:
        return False
    if host.endswith(EXT_INST_HOST_SUFFIXES):
        return True
    return any(host == h or host.endswith("." + h) for h in EXT_INST_HOSTS)
YEAR_DOT_WORD_RE = re.compile(r"(\b(?:19|20)\d{2})\.([A-ZÀ-Ý][a-zà-ÿ]{2,})")

# Padrões de nomes de arquivos PDF no portal MPRJ e CNMP
MPRJ_GPGJ_PDF_RE = re.compile(
    r"^(?:consolidado_|resolu[cçaã]+o+_(?:g?pgj_)?|res)0*(\d+)(?:[-_]([a-z]))?(?:_\d+)?\.?pdf$",
    flags=re.IGNORECASE,
)
MPRJ_CONJ_PDF_RE = re.compile(
    r"^(?:consolidado_)?(?:res(?:olucao)?_?conj(?:unta)?(?:_?gpgj)?(?:_?cgmp)?_?(?:n[oº°]?_?)?)0*(\d+)(?:[-_](\d{4}))?.*\.pdf$",
    flags=re.IGNORECASE,
)
CNMP_PDF_RES_RE = re.compile(
    r"(?:resolu[cç][aã]o|resoluo|res)[-_. ]*(?:cnmp[-_. ]+)?(?:n[oº°]?[-_. ]*)?0*(\d{1,3})(?:[-_ ./]+(\d{2,4}))?",
    flags=re.IGNORECASE,
)
CNMP_PDF_CONJ_RE = re.compile(
    r"resolu[cç][aã]o[-_. ]+conjunta[-_. ]+(?:[a-z-]+[-_. ]+)?(?:n[oº°]?[-_. ]*)?0*(\d{1,3})(?:[-_ ./]+(\d{2,4}))?",
    flags=re.IGNORECASE,
)

# Menções em texto puro (suporta GPGJ, Conjuntas GPGJ/CGMP e CNMP)
TEXT_MENTION_RE = re.compile(
    r"(?P<head>(?:Resolu[çc](?:[ãa]o|[õo]es)|Res\.)"
    r"(?P<qual>(?:\s+(?:Conjunta|GPGJ|PGJ|CGMP|CNMP|CNJ|PRESI|CN|GPGJ/CGMP|CNJ-CNMP|CNJ/CNMP|CNMP/CNJ|PRESI-CN|PRESI/CN|GPGJ/PRE)){0,4})"
    r"(?P<org_do>\s+(?:do|da)\s+(?:CNMP|CNJ|GPGJ|PGJ|MPRJ))?"
    r"\s+n[º°o\.]*\s*(?P<num1>[\d\.]+(?:-[A-Za-z])?)"
    r"(?P<date1>(?:\s*/\s*(?P<yr1>\d{2,4})|\s*,?\s*de\s+\d{1,2}[º°]?\s+de\s+[a-zçãõáéíóú]+\s+de\s+(?P<yr1_ext>\d{4})|\s*,?\s*de\s+\d{2}/\d{2}/(?P<yr1_br>\d{4}))?))"
    r"(?P<tail>(?:(?:\s*,\s*|\s+e\s+)(?:(?:Resolu[çc](?:[ãa]o|[õo]es)|Res\.)\s*(?:(?:Conjunta|GPGJ|PGJ|CGMP|CNMP|CNJ|GPGJ/CGMP|CNJ-CNMP)\s*){0,3})?"
    r"n[º°o\.]*\s*[\d\.]+(?:-[A-Za-z])?"
    r"(?:\s*/\s*\d{2,4}|\s*,?\s*de\s+\d{1,2}[º°]?\s+de\s+[a-zçãõáéíóú]+\s+de\s+\d{4}|\s*,?\s*de\s+\d{2}/\d{2}/\d{4})?)*)",
    flags=re.IGNORECASE,
)

CHAINED_ITEM_RE = re.compile(
    r"(?P<item>(?:(?:Resolu[çc](?:[ãa]o|[õo]es)|Res\.)\s*(?:(?:Conjunta|GPGJ|PGJ|CGMP|CNMP|CNJ|GPGJ/CGMP|CNJ-CNMP)\s*){0,3})?"
    r"n[º°o\.]*\s*(?P<num>[\d\.]+(?:-[A-Za-z])?)"
    r"(?:\s*/\s*(?P<yr>\d{2,4})|\s*,?\s*de\s+\d{1,2}[º°]?\s+de\s+[a-zçãõáéíóú]+\s+de\s+(?P<yr_ext>\d{4})|\s*,?\s*de\s+\d{2}/\d{2}/(?P<yr_br>\d{4}))?)",
    flags=re.IGNORECASE,
)

OTHER_EXTERNAL_AFTER_RE = re.compile(
    r"^\s*(?:,\s*de\s+[^,;.\n]{3,40})?\s*,?\s*(?:do|da|dos|das)?\s*"
    r"(?:CONAMA|TSE|TRE|TJ|TJRJ|STF|STJ|CSMP|OECPJ|ANVISA|BCB|CMN|CFM|OAB|"
    r"SENADO|C[ÂA]MARA|CONGRESSO|CONSUNI|CONSELHO\s+SUPERIOR|CORREGEDORIA|CONANDA|CNAS)\b",
    flags=re.IGNORECASE,
)

# "Resolução nº 12, de 14 de fevereiro de 2006, do Conselho Nacional de Justiça": ato do CNJ, não do CNMP.
# Não vale para Resoluções Conjuntas (CNJ + CNMP) nem quando o CNMP/MP é citado logo em seguida.
CNJ_AFTER_RE = re.compile(
    r"^\s*(?:,\s*de\s+[^,;.\n]{3,40})?\s*,?\s*(?:do|da)?\s*(?:CNJ|CONSELHO\s+NACIONAL\s+DE\s+JUSTI[ÇC]A)\b",
    flags=re.IGNORECASE,
)
CNJ_WITH_MP_RE = re.compile(r"\bcnmp\b|minist[ée]rio\s+p[úu]blico", flags=re.IGNORECASE)

BODY_START_RE = re.compile(
    r"^(?:~~)?(?:O|A)\s+(?:~~)?\*\*(?:PROCURADOR|CONSELHO|PRESIDENTE|CORREGEDOR)|"
    r"^(?:~~)?\*\*CONSIDERANDO\*\*|"
    r"^(?:~~)?\*\*R\s*E\s*S\s*O\s*L\s*V\s*E|"
    r"^(?:~~)?\*\*Art\.\s*1",
    flags=re.IGNORECASE,
)


def slugify_tag(text: str) -> str:
    norm = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii")
    norm = re.sub(r"[^a-zA-Z0-9]+", "-", norm.lower()).strip("-")
    return norm


def escape_cell(val: str) -> str:
    return re.sub(r"\s+", " ", (val or "")).strip().replace("|", "\\|")


def format_date_br(raw_date: str) -> str:
    """Converte data ISO YYYY-MM-DD em DD/MM/AAAA para exibição em português brasileiro."""
    s = (raw_date or "").strip()
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})$", s)
    if m:
        return f"{m.group(3)}/{m.group(2)}/{m.group(1)}"
    return s


def md_href_to_html_href(href: str) -> str:
    """Converte href relativo .md (com âncora opcional) para .html respeitando prettyLinks: false."""
    clean = (href or "").strip()
    if clean.startswith(("http://", "https://", "#", "mailto:")):
        return clean
    if "#" in clean:
        base, frag = clean.split("#", 1)
        if base.endswith(".md"):
            base = base[:-3] + ".html"
        return f"{base}#{frag}"
    if clean.endswith(".md"):
        return clean[:-3] + ".html"
    return clean


def md_inline_to_html(text: str) -> str:
    """Converte texto inline com links Markdown em HTML escapado seguro."""
    parts = MD_TOKEN_RE.split(text or "")
    out: list[str] = []
    for idx, tok in enumerate(parts):
        if idx % 2 == 1 and tok.startswith("[") and "](" in tok:
            m = MD_LINK_RE.match(tok)
            if m:
                lbl = html.escape(m.group(1).strip())
                raw_href = m.group(2).strip()
                if raw_href.startswith(("http://", "https://")):
                    out.append(
                        f'<a href="{html.escape(raw_href, quote=True)}" class="external" '
                        f'target="_blank" rel="noopener noreferrer">{lbl}</a>'
                    )
                else:
                    href_html = md_href_to_html_href(raw_href)
                    out.append(f'<a href="{html.escape(href_html, quote=True)}" class="internal">{lbl}</a>')
                continue
        out.append(html.escape(tok))
    return "".join(out)


# =========================================================
# PROMOÇÃO ESTRUTURAL SEGURA DE HEADINGS LEGISLATIVOS (TOC)
# =========================================================
_RESOLVE_HEADING_RE = re.compile(r"^R\s*E\s*S\s*O\s*L\s*V\s*E(?P<m>\s*M)?\s*:?$", flags=re.IGNORECASE)
_TITULO_HEADING_RE = re.compile(
    r"^T[ÍI]TULO\s+(?:[IVXLCDM]+|\d+[º°]?|[ÚU]NICO)\b(?:\s*[-–—:.]?\s*.*)?$",
    flags=re.IGNORECASE,
)
_CAPITULO_HEADING_RE = re.compile(
    r"^CAP[ÍI]TULO\s+(?:[IVXLCDM]+|\d+[º°]?|[ÚU]NICO)\b(?:\s*[-–—:.]?\s*.*)?$",
    flags=re.IGNORECASE,
)
_SECAO_HEADING_RE = re.compile(
    r"^SE[ÇC][ÃA]O\s+(?:[IVXLCDM]+|\d+[º°]?|[ÚU]NICO)\b(?:\s*[-–—:.]?\s*.*)?$",
    flags=re.IGNORECASE,
)
_SUBSECAO_HEADING_RE = re.compile(
    r"^SUBSE[ÇC][ÃA]O\s+(?:[IVXLCDM]+|\d+[º°]?|[ÚU]NICO)\b(?:\s*[-–—:.]?\s*.*)?$",
    flags=re.IGNORECASE,
)
_ANEXO_HEADING_RE = re.compile(
    r"^ANEXO(?:\s+(?:[IVXLCDM]+|\d+[º°]?|[ÚU]NICO))?(?:\s*[-–—:]\s*.*)?$",
    flags=re.IGNORECASE,
)
_THEMATIC_HEADING_RE = re.compile(
    r"^(?:D[OA]S?|DISPOSI[ÇC][ÕO]ES)\s+[A-ZÀ-Ýa-zà-ÿ]",
    flags=re.IGNORECASE,
)
_HEADING_FORBIDDEN_START_RE = re.compile(
    r"^(?:"
    r"CONSIDERANDO\b"
    r"|Art\.?\s*\d"
    r"|Artigo\s+\d"
    r"|§"
    r"|Par[áa]grafo\s+[úu]nico\b"
    r"|[IVXLCDM]+\s*[-–—.]\s+"
    r"|[a-z]\s*[)\-–]\s+"
    r"|Rio\s+de\s+Janeiro\s*,"
    r"|Bras[íi]lia\s*,"
    r"|Procurador(?:-|\s+)Geral\b"
    r"|Corregedor(?:-|\s+)Geral\b"
    r"|Presidente\s+do\s+Conselho\b"
    r"|Esta\s+Resolu[çc][ãa]o\b"
    r"|Revogam-se\b"
    r")",
    flags=re.IGNORECASE,
)


_HEADING_ACRONYMS: frozenset[str] = frozenset({
    "MPRJ", "CNMP", "MP", "MPF", "PGJ", "GPGJ", "CGMP", "CSMP", "OECPJ",
    "CAO", "CAOP", "CRAAI", "CEAF", "GAECO", "GAESF", "GAESP", "DRH", "DTI",
    "SGMP", "STI", "CSI", "NAT", "GATE", "MGP", "SEI", "PIC", "IC", "PP",
    "PA", "NF", "TAC", "ANPP", "ANPD", "PGEA", "IP", "IPM", "TCE", "TCU",
    "STF", "STJ", "TRF", "TJRJ", "CNJ", "CPF", "CNPJ", "LGPD", "DOERJ",
    "INSS", "SUS", "ECA", "VEP", "RJ", "CADG", "OAB", "PROCON", "PRE",
    "PRESI", "CN", "CGJ", "PJE", "SNJ", "FUNEMP", "FEMP", "COAD", "CECOM",
    "GSI", "GTE", "CORE", "NUC", "NUPIA", "SGP", "DGP", "DMP", "DG",
})
_ROMAN_NUMERAL_RE = re.compile(r"^(?:X{0,3})(?:IX|IV|V?I{0,3})$")
_STRUCT_SEP_RE = re.compile(r"\s+[-–—]\s+")
_TOKEN_PUNCT_RE = re.compile(r"^([^\wÀ-ÿ]*)([\wÀ-ÿ/.-]+?)([^\wÀ-ÿ]*)$")


def normalize_heading_case(text: str) -> str:
    """Converte headings legislativos em CAIXA ALTA para sentence case jurídico limpo,
    uniformizando separadores estruturais (' — ') e preservando numerais romanos e siglas oficiais.
    """
    s = re.sub(r"\s+", " ", (text or "").strip())
    if not s:
        return s

    # Uniformiza separador estrutural (' - ' / ' – ' -> ' — ') em divisões legislativas (mistas ou caixa alta)
    if re.match(r"^(?:T[ÍI]TULO|CAP[ÍI]TULO|SE[ÇC][ÃA]O|SUBSE[ÇC][ÃA]O|ANEXO)\b", s, flags=re.IGNORECASE):
        s = _STRUCT_SEP_RE.sub(" — ", s)

    alpha_chars = [ch for ch in s if ch.isalpha()]
    if len(alpha_chars) < 3 or s != s.upper():
        return s

    if s in ("RESOLVE", "RESOLVEM"):
        return s.capitalize()

    tokens = s.split(" ")
    out: list[str] = []
    cap_next = True

    for idx, tok in enumerate(tokens):
        if tok in ("-", "–", "—"):
            out.append("—")
            cap_next = True
            continue
        if tok == ":":
            out.append(":")
            cap_next = True
            continue

        m = _TOKEN_PUNCT_RE.match(tok)
        if not m:
            out.append(tok)
            continue

        lead, core, trail = m.group(1), m.group(2), m.group(3)
        next_tok = tokens[idx + 1] if idx + 1 < len(tokens) else ""
        next_is_num = bool(re.match(r"^N\.?[º°O]\b", next_tok, flags=re.IGNORECASE))

        parts = re.split(r"([/-])", core)
        rebuilt_parts: list[str] = []
        for p_idx, part in enumerate(parts):
            if part in ("/", "-"):
                rebuilt_parts.append(part)
                continue
            if not part:
                continue
            part_upper = part.upper()
            if part_upper in _HEADING_ACRONYMS:
                rebuilt_parts.append(part_upper)
                if p_idx == 0:
                    cap_next = False
            elif part_upper and _ROMAN_NUMERAL_RE.fullmatch(part_upper):
                rebuilt_parts.append(part_upper)
                if p_idx == 0:
                    cap_next = False
            elif part_upper in ("Nº", "N.º", "N°", "N.°"):
                rebuilt_parts.append("nº")
                if p_idx == 0:
                    cap_next = False
            elif part_upper in ("RESOLUÇÃO", "RESOLUÇÕES") and next_is_num:
                rebuilt_parts.append(part.capitalize())
                if p_idx == 0:
                    cap_next = False
            elif cap_next and p_idx == 0:
                rebuilt_parts.append(part.capitalize())
                cap_next = False
            else:
                rebuilt_parts.append(part.lower())

        out.append(f"{lead}{''.join(rebuilt_parts)}{trail}")
        if trail.endswith(":"):
            cap_next = True

    return " ".join(out)


_TITLE_ASTERISK_RE = re.compile(r"^(.*?)(?:\s*(?:\(\*\)|\*+))$")
_TITLE_FN_LINE_RE = re.compile(
    r"^(?:~~)?(?:_)?(?:\[)?(?:\(\*\)|\\?\*(?!\*))\s*"
    r"(?:Republicad|Retific|Omitid|Texto|Publicad|Ementa|Alterad|Revogad|Vide|Nota|Compilad|Consolid|Anexo|Errata)",
    flags=re.IGNORECASE,
)


def extract_title_asterisk_footnote(
    callout_title: str,
    body: str,
) -> tuple[str, str | None, str | None, str]:
    """Se callout_title termina com '*' ou '(*)' e há nota correspondente no corpo,
    extrai a nota (removendo-a do fluxo bruto) e retorna (titulo_base, note_html, note_plain, body_limpo).
    Caso não exista nota correspondente, preserva o título original sem gerar âncora quebrada.
    """
    m_title = _TITLE_ASTERISK_RE.match((callout_title or "").strip())
    if not m_title or not body:
        return callout_title, None, None, body

    title_base = m_title.group(1).rstrip()
    paragraphs = re.split(r"\n{2,}", body.strip())

    found_p_idx: int | None = None
    found_l_start: int | None = None
    found_l_end: int | None = None

    for p_idx in range(len(paragraphs) - 1, -1, -1):
        lines = paragraphs[p_idx].splitlines()
        for l_idx, ln in enumerate(lines):
            if _TITLE_FN_LINE_RE.match(ln.strip()):
                end_idx = l_idx + 1
                while end_idx < len(lines):
                    nxt = lines[end_idx].strip()
                    if not nxt:
                        break
                    if re.match(r"^(?:_?\d+\s|#{1,6}\s|\*\*Art\.|\*\*CONSIDERANDO|\*\*R\s*E\s*S)", nxt, flags=re.IGNORECASE):
                        break
                    end_idx += 1
                found_p_idx = p_idx
                found_l_start = l_idx
                found_l_end = end_idx
                break
        if found_p_idx is not None:
            break

    if found_p_idx is None or found_l_start is None or found_l_end is None:
        return callout_title, None, None, body

    orig_lines = paragraphs[found_p_idx].splitlines()
    note_raw = "\n".join(orig_lines[found_l_start:found_l_end]).strip()
    remaining_lines = orig_lines[:found_l_start] + orig_lines[found_l_end:]
    if any(ln.strip() for ln in remaining_lines):
        paragraphs[found_p_idx] = "\n".join(remaining_lines).strip()
    else:
        paragraphs.pop(found_p_idx)

    # Limpa envoltórios de tachado/itálico e o asterisco inicial (inclusive dentro de link Markdown _[* ...](url)_)
    note_md = merge_split_same_url_links(note_raw, Counter())
    note_md = re.sub(r"\s*\n\s*", " ", note_md).strip()
    note_md = note_md.replace("↗️", "").replace("↗", "")

    # Remove envoltórios externos ~~...~~ e _..._ preservando links internos
    for _ in range(3):
        if note_md.startswith("~~") and note_md.endswith("~~") and len(note_md) > 4:
            note_md = note_md[2:-2].strip()
        if note_md.startswith("_") and note_md.endswith("_") and len(note_md) > 2:
            note_md = note_md[1:-1].strip()
    # Remove eventuais '_' soltos no início/fim de segmentos adjacentes a links (ex.: '_[...](url)_ _[...](url)_')
    note_md = re.sub(r"(?:^|(?<=\s))_(?=\[)", "", note_md)
    note_md = re.sub(r"(?<=\))_(?=\s|$)", "", note_md)
    note_md = re.sub(r"^\[(?:\(\*\)|\\?\*)\s*", "[", note_md)
    note_md = re.sub(r"^(?:\(\*\)|\\?\*)\s*", "", note_md).strip()

    note_html = md_inline_to_html(note_md)
    note_plain = MD_LINK_RE.sub(r"\1", note_md)
    note_plain = re.sub(r"[*_~`]+", "", note_plain)
    note_plain = re.sub(r"\s+", " ", note_plain).strip()

    if not note_plain:
        return callout_title, None, None, body

    return title_base, note_html, note_plain, "\n\n".join(paragraphs)


_PDF_PAGE_HEADER_RE = re.compile(
    r"^(?:~~)?(?:\*\*)?RESOLU[ÇC][ÃA]O\b.+\b\d+\s*/\s*\d+\s*(?:\*\*)?(?:~~)?$",
    flags=re.IGNORECASE,
)
_NEW_DEVICE_OR_BLOCK_RE = re.compile(
    r"^(?:~~)?(?:[_*]{0,3})(?:"
    r"Art\.?\s*\d"
    r"|Artigo\s+\d"
    r"|§\s*\d"
    r"|Par[áa]grafo\s+[úu]nico\b"
    r"|CONSIDERANDO\b"
    r"|R\s*E\s*S\s*O\s*L\s*V\s*E"
    r"|RESOLU[ÇC][ÃA]O\b"
    r"|T[ÍI]TULO\s+(?:[IVXLCDM]+|\d+[º°]?|[ÚU]NICO)\b"
    r"|CAP[ÍI]TULO\s+(?:[IVXLCDM]+|\d+[º°]?|[ÚU]NICO)\b"
    r"|SE[ÇC][ÃA]O\s+(?:[IVXLCDM]+|\d+[º°]?|[ÚU]NICO)\b"
    r"|SUBSE[ÇC][ÃA]O\s+(?:[IVXLCDM]+|\d+[º°]?|[ÚU]NICO)\b"
    r"|ANEXO\b"
    r"|DISPOSI[ÇC][ÕO]ES\b"
    r"|[IVXLCDM]+\s*[-–—.)]\s+"
    r"|\d+\s*[-–—.)]\s+"
    r"|[a-z]\s*\)\s+"
    r"|Bras[íi]lia\s*,"
    r"|Rio\s+de\s+Janeiro\s*,"
    r"|Presidente\s+do\s+Conselho\b"
    r"|Procurador(?:-|\s+)Geral\b"
    r"|Corregedor(?:-|\s+)Geral\b"
    r"|Secret[áa]rio(?:-|\s+)Geral\b"
    r"|Vers[ãa]o\s+compilada\b"
    r"|(?:\[)?(?:\(\*\)|\\?\*(?!\*))"
    r"|\d+\s+Ementa\b"
    r"|\d+\s+Erro\s+material\b"
    r")",
    flags=re.IGNORECASE,
)


def strip_pdf_page_headers(body: str, stats: Counter[str]) -> str:
    """Remove cabeçalhos/rodapés de paginação de PDFs (ex.: 'RESOLUÇÃO Nº 174, DE 4 DE JULHO DE 2017. 2/6')."""
    if not body:
        return body
    out_lines: list[str] = []
    for ln in body.splitlines():
        if _PDF_PAGE_HEADER_RE.match(ln.strip()):
            stats["pdf_page_headers_removed"] += 1
            continue
        out_lines.append(ln)
    return "\n".join(out_lines)


def _is_non_mergeable_prev(para: str) -> bool:
    s = para.strip()
    if not s or s.startswith((">", "#", "|", "- ", "* ", "<!--", "<div", "<aside", "<section", "<table", "---")):
        return True
    plain, _ = _strip_outer_md_emphasis(MD_LINK_RE.sub(r"\1", s))
    if not plain:
        return True
    # Não mescla cabeçalhos curtos em caixa alta, títulos ou divisões estruturais
    alpha = [c for c in plain if c.isalpha()]
    if len(plain) <= 100 and len(alpha) >= 3 and plain == plain.upper():
        return True
    if (
        _TITULO_HEADING_RE.match(plain)
        or _CAPITULO_HEADING_RE.match(plain)
        or _SECAO_HEADING_RE.match(plain)
        or _SUBSECAO_HEADING_RE.match(plain)
        or _ANEXO_HEADING_RE.match(plain)
        or _RESOLVE_HEADING_RE.match(plain)
        or re.match(r"^(?:RESOLU[ÇC][ÃA]O|Vers[ãa]o\s+compilada|Bras[íi]lia,|Rio\s+de\s+Janeiro,)\b", plain, flags=re.I)
    ):
        return True
    # Se termina com pontuação de fim de sentença/bloco, não mescla
    if plain.endswith((".", ":", ";", "!", "?", "”", '"', "»", ")")):
        return True
    return False


def rejoin_broken_pdf_paragraphs(body: str, stats: Counter[str]) -> str:
    """Reagrupa parágrafos quebrados no meio da frase pelo pymupdf4llm (muito comum em PDFs do CNMP),
    preservando rigorosamente artigos, parágrafos, incisos, alíneas, headings, listas, tabelas e assinaturas.
    """
    if not body or not body.strip():
        return body

    paragraphs = [p.strip() for p in re.split(r"\n{2,}", body.strip()) if p.strip()]
    if len(paragraphs) < 2:
        return body

    merged: list[str] = [paragraphs[0]]
    for curr in paragraphs[1:]:
        prev = merged[-1]
        if (
            not _is_non_mergeable_prev(prev)
            and not curr.startswith((">", "#", "|", "- ", "* ", "<!--", "<div", "<aside", "<section", "<table", "---"))
            and not _NEW_DEVICE_OR_BLOCK_RE.match(curr)
        ):
            curr_plain, _ = _strip_outer_md_emphasis(MD_LINK_RE.sub(r"\1", curr))
            curr_alpha = [c for c in curr_plain if c.isalpha()]
            curr_is_allcaps_heading = len(curr_plain) <= 95 and len(curr_alpha) >= 3 and curr_plain == curr_plain.upper()
            if not curr_is_allcaps_heading:
                # Une sem espaço se prev termina em hífen de hifenização (raro) ou com 1 espaço normal
                merged[-1] = f"{prev.rstrip()} {curr.lstrip()}"
                stats["broken_paragraphs_rejoined"] += 1
                continue
        merged.append(curr)

    return "\n\n".join(merged)


def _strip_outer_md_emphasis(line: str) -> tuple[str, bool]:
    """Remove envoltórios externos **...**, *...*, _..._, ~~...~~ preservando detecção de negrito puro."""
    s = line.strip()
    is_pure_bold = False
    for _ in range(4):
        changed = False
        if s.startswith("~~") and s.endswith("~~") and len(s) > 4:
            s = s[2:-2].strip()
            changed = True
        if s.startswith("**") and s.endswith("**") and len(s) > 4 and "**" not in s[2:-2]:
            s = s[2:-2].strip()
            is_pure_bold = True
            changed = True
        elif s.startswith("__") and s.endswith("__") and len(s) > 4 and "__" not in s[2:-2]:
            s = s[2:-2].strip()
            is_pure_bold = True
            changed = True
        elif s.startswith("*") and s.endswith("*") and len(s) > 2 and "*" not in s[1:-1]:
            s = s[1:-1].strip()
            changed = True
        elif s.startswith("_") and s.endswith("_") and len(s) > 2 and "_" not in s[1:-1]:
            s = s[1:-1].strip()
            changed = True
        if not changed:
            break
    # Remove eventuais restos internos de negrito/tachado quebrados pelo pymupdf4llm (ex.: '**CAPÍTULO** **I**')
    if "**" in s and re.fullmatch(r"(?:\*\*[^*]+\*\*\s*)+", line.strip().strip("~")):
        is_pure_bold = True
    plain = re.sub(r"\s+", " ", s.replace("**", "").replace("~~", "").replace("__", "")).strip()
    return plain, is_pure_bold


def promote_legislative_headings(body: str, stats: Counter[str]) -> str:
    """Promove divisões normativas legítimas para headings Markdown (## / ###) para o sumário 'Nesta página'.

    Regras de segurança:
    - Ignora linhas que já comecem com '#', '>', '|', listas ou HTML, ou contenham links Markdown.
    - Nunca promove CONSIDERANDO, Art., §, incisos, alíneas, assinaturas nem frases longas (> 120 chars).
    - Só promove títulos temáticos curtos (DO / DA / DOS / DAS / DISPOSIÇÕES) APÓS RESOLVE/RESOLVEM
      ou após TÍTULO/CAPÍTULO/ANEXO, evitando falsos positivos com cabeçalhos institucionais no preâmbulo.
    """
    if not body or not body.strip():
        return body

    paragraphs = re.split(r"\n{2,}", body.strip())
    out_paragraphs: list[str] = []
    seen_resolve_or_struct = False
    seen_titulo = False
    inside_chapter_or_title = False
    last_struct_level = 2

    existing_h_re = re.compile(r"^(#{1,6})\s+(.+)$")

    for para in paragraphs:
        stripped = para.strip()
        if not stripped:
            out_paragraphs.append(para)
            continue

        # Higieniza headings espúrios emitidos pelo pymupdf4llm no corpo (ex.: '# O PROCURADOR...', '## CONSIDERANDO...', '### § 2º...')
        m_ex = existing_h_re.match(stripped) if "\n" not in stripped else None
        if m_ex:
            hashes, h_body = m_ex.group(1), m_ex.group(2).strip()
            h_plain, _ = _strip_outer_md_emphasis(h_body)
            is_spurious = (
                len(h_plain) > 120
                or bool(_HEADING_FORBIDDEN_START_RE.match(h_plain))
                or bool(re.search(r"\bCONSIDERANDO\b|\bArt\.?\s*1[º°]|\bO\s+PROCURADOR-GERAL\b", h_plain, flags=re.IGNORECASE))
                or (h_plain.endswith((".", ";", ",")) and len(h_plain) > 55)
            )
            if is_spurious:
                out_paragraphs.append(h_body)
                continue
            # Nunca permite segundo H1 no corpo (rebaixa para H2 se for título legítimo curto)
            h_norm = normalize_heading_case(h_plain)
            if len(hashes) == 1:
                out_paragraphs.append(f"## {h_norm}")
                continue
            out_paragraphs.append(f"{hashes} {h_norm}")
            continue

        if "\n" in stripped:
            out_paragraphs.append(para)
            continue

        if stripped.startswith((">", "|", "- ", "* ", "<!--", "<div", "<section", "<table")):
            out_paragraphs.append(para)
            continue

        plain, is_pure_bold = _strip_outer_md_emphasis(stripped)
        if not plain or len(plain) < 3 or len(plain) > 120:
            out_paragraphs.append(para)
            continue

        if "](" in plain or "[" in plain or _HEADING_FORBIDDEN_START_RE.match(plain):
            out_paragraphs.append(para)
            continue

        # 1. RESOLVE / RESOLVEM (inclusive espaçado: 'R E S O L V E')
        m_res = _RESOLVE_HEADING_RE.match(plain)
        if m_res:
            label = "Resolvem" if m_res.group("m") else "Resolve"
            out_paragraphs.append(f"## {label}")
            seen_resolve_or_struct = True
            stats["headings_promoted"] += 1
            continue

        # Rejeita frases comuns terminadas em vírgula/ponto-e-vírgula ou contendo múltiplas frases
        if plain.endswith((",", ";")) or ". " in plain:
            out_paragraphs.append(para)
            continue

        # 2. Divisões legislativas estruturais: TÍTULO, CAPÍTULO, SEÇÃO, SUBSEÇÃO, ANEXO
        is_struct_clean = not (plain.endswith(".") and len(plain) > 55)
        if is_struct_clean and _TITULO_HEADING_RE.match(plain):
            title_clean = normalize_heading_case(plain.rstrip(".").strip())
            out_paragraphs.append(f"## {title_clean}")
            seen_resolve_or_struct = True
            seen_titulo = True
            inside_chapter_or_title = True
            last_struct_level = 2
            stats["headings_promoted"] += 1
            continue

        if is_struct_clean and _CAPITULO_HEADING_RE.match(plain):
            title_clean = normalize_heading_case(plain.rstrip(".").strip())
            lvl_num = 3 if seen_titulo else 2
            out_paragraphs.append(f"{'#' * lvl_num} {title_clean}")
            seen_resolve_or_struct = True
            inside_chapter_or_title = True
            last_struct_level = lvl_num
            stats["headings_promoted"] += 1
            continue

        if is_struct_clean and _ANEXO_HEADING_RE.match(plain):
            # Evita frases começando com 'Anexo' em texto corrido: exige negrito puro ou CAIXA ALTA
            alpha_chars = [ch for ch in plain if ch.isalpha()]
            is_upper = bool(alpha_chars) and plain == plain.upper()
            if is_pure_bold or is_upper:
                title_clean = normalize_heading_case(plain.rstrip(".").strip())
                out_paragraphs.append(f"## {title_clean}")
                seen_resolve_or_struct = True
                seen_titulo = False
                inside_chapter_or_title = False
                last_struct_level = 2
                stats["headings_promoted"] += 1
                continue

        if is_struct_clean and _SUBSECAO_HEADING_RE.match(plain):
            title_clean = normalize_heading_case(plain.rstrip(".").strip())
            lvl_num = 4 if last_struct_level >= 3 else 3
            out_paragraphs.append(f"{'#' * lvl_num} {title_clean}")
            seen_resolve_or_struct = True
            stats["headings_promoted"] += 1
            continue

        if is_struct_clean and _SECAO_HEADING_RE.match(plain):
            title_clean = normalize_heading_case(plain.rstrip(".").strip())
            lvl_num = 4 if last_struct_level >= 3 else (3 if inside_chapter_or_title else 2)
            out_paragraphs.append(f"{'#' * lvl_num} {title_clean}")
            seen_resolve_or_struct = True
            last_struct_level = lvl_num
            stats["headings_promoted"] += 1
            continue

        # 3. Títulos temáticos curtos isolados (DO / DA / DOS / DAS / DISPOSIÇÕES)
        #    Apenas APÓS RESOLVE/RESOLVEM ou divisão estrutural (proteção contra cabeçalhos de preâmbulo)
        if seen_resolve_or_struct and len(plain) <= 100 and not plain.endswith((".", ":", ";", ",")):
            alpha_chars = [ch for ch in plain if ch.isalpha()]
            is_upper = len(alpha_chars) >= 4 and plain == plain.upper()
            if (is_pure_bold or is_upper) and _THEMATIC_HEADING_RE.match(plain):
                if not re.search(r"\bArt\.?\s*\d|§", plain, flags=re.IGNORECASE):
                    lvl_num = 4 if last_struct_level >= 3 else (3 if inside_chapter_or_title else 2)
                    out_paragraphs.append(f"{'#' * lvl_num} {normalize_heading_case(plain)}")
                    stats["headings_promoted"] += 1
                    continue

        out_paragraphs.append(para)

    return "\n\n".join(out_paragraphs)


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


def status_pill_html(
    status: str,
    short: bool = False,
    count: int | None = None,
    href: str | None = None,
    title: str | None = None,
) -> str:
    key = (status or "vigente").strip().lower()
    if key not in STATUS_LABELS_SHORT:
        key = "vigente"
    label = STATUS_LABELS_SHORT[key] if short else STATUS_LABELS_LONG[key]
    inner = label
    if count is not None:
        formatted = f"{count:,}".replace(",", ".")
        inner = f'{label} <span class="res-status-count">{formatted}</span>'
    if href:
        tip = title or f"Filtrar atos com status {STATUS_LABELS_SHORT[key]}"
        return (
            f'<a href="{html.escape(href, quote=True)}" '
            f'class="internal res-status-badge res-status-{key} mgp-status-pill-link" '
            f'data-slug="tags/status/{html.escape(key, quote=True)}" '
            f'title="{html.escape(tip, quote=True)}">{inner}</a>'
        )
    return f'<span class="res-status-badge res-status-{key}">{inner}</span>'


def url_path_key(url: str) -> str:
    parsed = urlparse((url or "").strip())
    host = (parsed.netloc or "").lower().removeprefix("www.")
    path = (parsed.path or "").strip().lower().rstrip("/")
    return f"{host}{path}" if host else path


def rel_wiki_link(from_wiki_dir: str, to_wiki_rel: str) -> str:
    """Calcula caminho relativo POSIX entre um diretório da wiki e um arquivo alvo."""
    if not from_wiki_dir or from_wiki_dir == ".":
        return f"./{to_wiki_rel}"
    rel = posixpath.relpath(to_wiki_rel, from_wiki_dir)
    if not rel.startswith("."):
        rel = f"./{rel}"
    return rel


def render_md_with_frontmatter(fm: dict[str, Any], body: str) -> str:
    yaml_str = yaml.safe_dump(
        fm,
        allow_unicode=True,
        sort_keys=False,
        default_flow_style=False,
        width=1000,
    ).strip()
    return f"---\n{yaml_str}\n---\n\n{body.strip()}\n"


def format_doc_title(doc: dict[str, Any]) -> str:
    col = doc["colecao"]
    num = doc["numero"]
    ano = doc["ano"]
    slug = doc["slug"]
    tipo_ato = doc["tipo_ato"]

    if col == "gpgj":
        return f"Resolução GPGJ nº {format_numero_br(num)}/{ano}" if num and ano.isdigit() else f"Resolução GPGJ nº {format_numero_br(num) or slug}"
    if col == "conjuntas":
        return f"Resolução Conjunta GPGJ/CGMP nº {format_numero_br(num)}/{ano}" if num and ano.isdigit() else f"Resolução Conjunta GPGJ/CGMP nº {format_numero_br(num) or slug}"
    if col == "cnmp":
        return f"{tipo_ato} nº {format_numero_br(num)}/{ano}" if num and ano.isdigit() else (f"{tipo_ato} nº {format_numero_br(num)}" if num else slug)
    return slug


def format_short_table_label(doc: dict[str, Any], include_collection: bool = False) -> str:
    col = doc["colecao"]
    num = doc["numero"]
    ano = doc["ano"]
    num_lbl = f"{format_numero_br(num)}/{ano}" if num and ano.isdigit() else (format_numero_br(num) or doc["slug"])
    if not include_collection:
        if col == "conjuntas":
            return f"Res. Conjunta nº {num_lbl}"
        if col == "cnmp":
            prefix = "Res. Conj. CNMP" if "conjunt" in doc["tipo_ato"].lower() else "Res. CNMP"
            return f"{prefix} nº {num_lbl}"
        return f"Res. nº {num_lbl}"
    if col == "gpgj":
        return f"Res. GPGJ nº {num_lbl}"
    if col == "conjuntas":
        return f"Res. Conjunta GPGJ/CGMP nº {num_lbl}"
    prefix = "Res. Conjunta CNMP" if "conjunt" in doc["tipo_ato"].lower() else "Res. CNMP"
    return f"{prefix} nº {num_lbl}"


class WikiLinkResolver:
    """Resolve links PDF, links relativos do repositório e menções em texto puro para todas as coleções."""

    def __init__(self, docs_by_slug: dict[str, dict[str, Any]], states_by_col: dict[str, dict[str, dict[str, Any]]]) -> None:
        self.docs = docs_by_slug
        self.gpgj_by_num: dict[str, dict[str, Any]] = {}
        self.conj_by_num: dict[str, dict[str, Any]] = {}
        self.cnmp_res_by_num_year: dict[tuple[str, int], dict[str, Any]] = {}
        self.cnmp_res_by_num: dict[str, list[dict[str, Any]]] = defaultdict(list)
        self.cnmp_conj_by_num_year: dict[tuple[str, int], dict[str, Any]] = {}
        self.cnmp_conj_by_num: dict[str, list[dict[str, Any]]] = defaultdict(list)
        self.cnmp_by_id: dict[str, dict[str, Any]] = {}
        self.url_to_doc: dict[str, dict[str, Any]] = {}

        for slug, doc in docs_by_slug.items():
            col = doc["colecao"]
            num = doc["numero"]
            ano_int = int(doc["ano"]) if doc["ano"].isdigit() else None

            if col == "gpgj" and num:
                self.gpgj_by_num.setdefault(num, doc)
            elif col == "conjuntas" and num:
                self.conj_by_num.setdefault(num, doc)
            elif col == "cnmp" and num:
                is_conj = slug.startswith("cnmp-conj-") or "conjunt" in doc["tipo_ato"].lower()
                if is_conj:
                    if ano_int is not None:
                        self.cnmp_conj_by_num_year.setdefault((num, ano_int), doc)
                    self.cnmp_conj_by_num[num].append(doc)
                else:
                    if ano_int is not None:
                        self.cnmp_res_by_num_year.setdefault((num, ano_int), doc)
                    self.cnmp_res_by_num[num].append(doc)

            st = states_by_col.get(col, {}).get(slug, {})
            if col == "cnmp" and st.get("id"):
                self.cnmp_by_id[str(st["id"])] = doc

            for url_field in ("url_texto_consolidado", "url_norma_original", "fonte_url", "detail_url"):
                u = st.get(url_field) or ""
                if u:
                    pkey = url_path_key(u)
                    if pkey and not re.search(r"/\d{2}\.\d{2}\.\d{4}\.pdf$", pkey):
                        self.url_to_doc.setdefault(pkey, doc)
            for cdoc in st.get("documentos_cnmp") or []:
                u = cdoc.get("url") or ""
                if u:
                    pkey = url_path_key(u)
                    if pkey:
                        self.url_to_doc.setdefault(pkey, doc)

    def resolve_cnmp(self, num: str, year: int | None, is_conjunta: bool) -> dict[str, Any] | None:
        if is_conjunta:
            if year is not None and (num, year) in self.cnmp_conj_by_num_year:
                return self.cnmp_conj_by_num_year[(num, year)]
            cands = self.cnmp_conj_by_num.get(num, [])
            return cands[0] if len(cands) == 1 else None
        if year is not None and (num, year) in self.cnmp_res_by_num_year:
            return self.cnmp_res_by_num_year[(num, year)]
        cands = self.cnmp_res_by_num.get(num, [])
        return cands[0] if len(cands) == 1 else None

    def resolve_external_url(self, url: str) -> dict[str, Any] | None:
        low = url.strip().lower()
        pkey = url_path_key(url)
        if pkey in self.url_to_doc:
            return self.url_to_doc[pkey]

        if "mprj.mp.br/documents/" in low:
            # Alguns links do Liferay trazem UUID após '.pdf/' (ex.: '.../consolidado_2375.pdf/bd2f6fc6-...')
            m_pdf_seg = re.search(r"/([^/]+\.?pdf)(?:/|$)", pkey, flags=re.IGNORECASE)
            fname = m_pdf_seg.group(1) if m_pdf_seg else pkey.rsplit("/", 1)[-1]
            mc = MPRJ_CONJ_PDF_RE.match(fname)
            if mc:
                norm_num = normalize_numero(mc.group(1))
                return self.conj_by_num.get(norm_num)
            mg = MPRJ_GPGJ_PDF_RE.match(fname)
            if mg:
                raw_num = mg.group(1) + (f"-{mg.group(2).upper()}" if mg.group(2) else "")
                return self.gpgj_by_num.get(normalize_numero(raw_num))
            return None

        if "cnmp.mp.br/" in low:
            m_norma = re.search(r"/atos-e-normas(?:-busca)?/norma/(\d+)", low)
            if m_norma and m_norma.group(1) in self.cnmp_by_id:
                return self.cnmp_by_id[m_norma.group(1)]
            fname = unquote(pkey.rsplit("/", 1)[-1])
            if fname.endswith(".pdf"):
                mc = CNMP_PDF_CONJ_RE.search(fname)
                if mc:
                    return self.resolve_cnmp(normalize_numero(mc.group(1)), parse_year_token(mc.group(2)), is_conjunta=True)
                # Portal antigo do CNMP (Joomla) acrescentava sufixo '1'/'2' em arquivos revisados com 3 dígitos (ex.: 0891.pdf, 0671_Versão_atualizada.pdf, 0812novo.pdf)
                m_joomla = re.search(r"(?:resolu[cç][aã]o|resoluo|res)[-_. ]+(?:cnmp[-_. ]+)?0(\d{2})[12](?:[^0-9].*)?\.pdf$", fname, flags=re.IGNORECASE)
                if m_joomla:
                    res_j = self.resolve_cnmp(normalize_numero(m_joomla.group(1)), None, is_conjunta=False)
                    if res_j:
                        return res_j
                mr = CNMP_PDF_RES_RE.search(fname)
                if mr:
                    return self.resolve_cnmp(normalize_numero(mr.group(1)), parse_year_token(mr.group(2)), is_conjunta=False)
        return None

    def resolve_frontmatter_ref(self, ref: str, src_col: str) -> dict[str, Any] | None:
        if ref in self.docs:
            return self.docs[ref]
        if src_col == "gpgj":
            return self.gpgj_by_num.get(normalize_numero(ref))
        return None


def _smart_join_link_text(a: str, b: str) -> str:
    a_r = a.rstrip()
    b_l = b.lstrip()
    if not a_r:
        return b_l
    if not b_l:
        return a_r
    if a_r.endswith(("-", "/")) or b_l.startswith(("/", ",", ".", ";", ":", ")", "]")):
        return f"{a_r}{b_l}"
    return f"{a_r} {b_l}"


def fix_year_dot_spacing(text: str) -> str:
    """Corrige ausência de espaço após ponto seguido de nova frase após ano (ex.: '2011.Contudo' -> '2011. Contudo')."""
    parts = MD_TOKEN_RE.split(text)
    out: list[str] = []
    for idx, tok in enumerate(parts):
        if idx % 2 == 1 and tok.startswith("[") and "](" in tok:
            # Aplica apenas no rótulo do link, nunca na URL
            m = MD_LINK_RE.match(tok)
            if m:
                fixed_lbl = YEAR_DOT_WORD_RE.sub(r"\1. \2", m.group(1))
                out.append(f"[{fixed_lbl}]({m.group(2)})")
            else:
                out.append(tok)
        else:
            out.append(YEAR_DOT_WORD_RE.sub(r"\1. \2", tok))
    return "".join(out)


def merge_split_same_url_links(text: str, stats: Counter[str]) -> str:
    """Mescla links adjacentes divididos por quebra de linha/espaço que apontam para a mesma URL."""
    for _ in range(8):
        changed = False
        for pat, wrap in (
            (MERGE_STRIKE_RE, "~~"),
            (MERGE_ITALIC_RE, "_"),
            (MERGE_BOLD_RE, "**"),
            (MERGE_PLAIN_RE, ""),
            (MERGE_INLINE_RE, ""),
        ):
            def _rep(m: re.Match[str], w: str = wrap) -> str:
                nonlocal changed
                changed = True
                stats["split_links_merged"] += 1
                joined = _smart_join_link_text(m.group(1), m.group(3))
                return f"{w}[{joined}]({m.group(2)}){w}"

            text = pat.sub(_rep, text)
        if not changed:
            break
    return text


def trim_bleeding_link(
    label: str,
    target_url: str,
    is_resolution_link: bool,
    target_num: str | None,
    stats: Counter[str],
) -> str:
    """Recorta links que vazaram para o restante da linha no PDF (span-bleed do pymupdf4llm),
    mantendo o link apenas sobre a citação normativa exata e preservando 100% do texto ao redor.
    """
    if len(label) < 28:
        return f"[{label}]({target_url})"

    if is_resolution_link:
        matches = list(RES_CIT_TRIM_RE.finditer(label))
        if not matches:
            # Caso de item encadeado sem a palavra 'Resolução' (ex.: '174/2017 e 179/2017 do Conselho Nacional...')
            m_chain = re.match(r"^\s*(?P<cit>(?P<num>[\d\.]+(?:-[A-Za-z])?)\s*/\s*\d{2,4})\b", label)
            if m_chain and target_num:
                tgt_digits = re.sub(r"\D", "", target_num).lstrip("0")
                cnum = re.sub(r"\D", "", m_chain.group("num")).lstrip("0")
                if cnum == tgt_digits:
                    cit = m_chain.group("cit")
                    prefix = label[: m_chain.start("cit")]
                    suffix = label[m_chain.end("cit") :]
                    if suffix.strip():
                        stats["bleeding_links_trimmed"] += 1
                    return f"{prefix}[{cit}]({target_url}){suffix}"
            # Se o link de resolução vazou em um fragmento longo sem 'Resolução' (ex.: 'de 6 de outubro..., Decreto nº 560'),
            # remove o link indevido mantendo o texto intacto (o auto-linker ligará a menção real de Resolução).
            if len(label) > 35 and not re.match(
                r"^(?:Ver\b|Vide\b|Anexo\b|Nota\b|Tacitamente\b|Revogad|Alterad|Resolu[çc]|Res\.)",
                label.strip(),
                flags=re.IGNORECASE,
            ):
                stats["bleeding_links_unwrapped"] += 1
                return label
            return f"[{label}]({target_url})"

        chosen = None
        if target_num:
            tgt_digits = re.sub(r"\D", "", target_num).lstrip("0")
            for cm in matches:
                cnum = re.sub(r"\D", "", cm.group("num")).lstrip("0")
                if cnum == tgt_digits:
                    chosen = cm
                    break
        if chosen is None:
            chosen = matches[0]
    else:
        url_low = target_url.lower()
        # Links externos do CNMP (ex.: Emenda Regimental ou ato fora da base) contendo citação de Resolução: recorta span-bleed
        if "cnmp.mp.br/" in url_low:
            res_matches = list(RES_CIT_TRIM_RE.finditer(label))
            if res_matches:
                chosen = res_matches[0]
                prefix = label[: chosen.start()]
                cit = label[chosen.start() : chosen.end()]
                suffix = label[chosen.end() :]
                if prefix.strip() or len(suffix.strip()) > 1:
                    stats["bleeding_links_trimmed"] += 1
                    if suffix.startswith(".") and len(suffix) > 1 and suffix[1].isalpha():
                        suffix = ". " + suffix[1:]
                    return f"{prefix}[{cit}]({target_url}){suffix}"
                return f"[{label}]({target_url})"

        is_ext_law_url = any(tok in url_low for tok in EXT_LAW_URL_TOKENS)
        if not is_ext_law_url and not _is_inst_host(target_url):
            return f"[{label}]({target_url})"

        matches = list(EXT_CIT_TRIM_RE.finditer(label))
        if not matches:
            return f"[{label}]({target_url})"

        def _digits(cm: re.Match[str]) -> str:
            return re.sub(r"\D", "", cm.group("num")).lstrip("0")

        chosen = None
        if is_ext_law_url:
            url_fname = url_low.rsplit("/", 1)[-1]
            url_num_m = re.search(r"(?:del|lcp|lc|lei[_-]?|decreto[_-]?|l|d)0*(\d+)", url_fname)
            url_num = url_num_m.group(1) if url_num_m else None
            if url_num:
                chosen = next((cm for cm in matches if _digits(cm) == url_num), None)
            if chosen is None:
                # Portal de legislação: a lei/decreto citado vence um ato infralegal que apareça antes
                chosen = next((cm for cm in matches if EXT_LAW_KIND_RE.match(cm.group(0))), matches[0])
        else:
            # Portais institucionais: só recorta com segurança. (1) o número da citação aparece na
            # URL; ou (2) há uma única citação no rótulo e nenhum outro "nº N" solto (que poderia ser
            # o verdadeiro alvo do link). Na dúvida, o link fica como veio do PDF.
            url_groups = {g.lstrip("0") for g in re.findall(r"\d+", url_low.split("://", 1)[-1].split("/", 1)[-1])}
            # Número de 1 dígito não vale como prova (coincide com "?integra=1", "jornal=1"…)
            in_url = [cm for cm in matches if len(_digits(cm)) >= 2 and _digits(cm) in url_groups]
            if len({_digits(cm) for cm in in_url}) == 1:
                chosen = in_url[0]
            elif not in_url and len(matches) == 1:
                only = matches[0]
                rest = label[: only.start()] + " " + label[only.end() :]
                if not STRAY_NUM_RE.search(rest) and not STRAY_ACT_RE.search(rest):
                    chosen = only
            # Número partido pelo PDF ("Nº 1 1, DE 7 DE AGOSTO"): não dá para saber onde a citação acaba
            if chosen is not None and re.match(r"\s?\d", label[chosen.end() :]):
                chosen = None
            if chosen is None:
                stats["bleeding_links_ambiguous"] += 1
                return f"[{label}]({target_url})"
            tail = DATE_TAIL_RE.match(label[chosen.end() :])
            if tail:
                cit_end = chosen.end() + tail.end()
                prefix, cit, suffix = label[: chosen.start()], label[chosen.start() : cit_end], label[cit_end:]
                if not prefix.strip() and len(suffix.strip()) <= 1:
                    return f"[{label}]({target_url})"
                stats["bleeding_links_trimmed"] += 1
                return f"{prefix}[{cit}]({target_url}){suffix}"

    cit_start = chosen.start()
    # Link oficial que aponta para um artigo (#art105a): "art. 105-A da" fica dentro do link
    if not is_resolution_link and "#art" in target_url.lower():
        am = ART_PREFIX_RE.search(fold_text(label[:cit_start]))
        if am:
            cit_start = am.start()
    prefix = label[:cit_start]
    cit = label[cit_start : chosen.end()]
    suffix = label[chosen.end() :]

    # Só recorta se houver texto real vazado antes ou depois (além de pontuação simples)
    if not prefix.strip() and len(suffix.strip()) <= 1:
        return f"[{label}]({target_url})"

    stats["bleeding_links_trimmed"] += 1
    if suffix.startswith(".") and len(suffix) > 1 and suffix[1].isalpha():
        suffix = ". " + suffix[1:]
    return f"{prefix}[{cit}]({target_url}){suffix}"


# Domínios que deixaram de existir (DNS sem resposta, conferido em 14/12/2026): o link vira texto
# simples em vez de levar a uma página de erro. Para conferir de novo, resolver os hosts dos links do acervo.
DEAD_LINK_HOSTS = frozenset({"sjurpesquisa.tse.jus.br", "www.silep.planejamento.rj.gov.br"})
_MD_LINK_RE = re.compile(r"\[(?P<lbl>[^\[\]]*)\]\((?P<url>[^)\s]+)\)")
_DOUBLE_SCHEME_RE = re.compile(r"^https?://(?P<s>https?)/+", re.I)


def drop_dead_links(body: str, stats: Counter[str]) -> str:
    """Tira o link (mantém o texto) de domínios extintos e conserta URL com esquema duplicado."""

    def _fix(m: re.Match[str]) -> str:
        url = m.group("url")
        fixed = _DOUBLE_SCHEME_RE.sub(lambda d: d.group("s").lower() + "://", url)
        if fixed != url:
            stats["link_double_scheme_fixed"] += 1
            return f"[{m.group('lbl')}]({fixed})"
        host = urlparse(url).hostname or ""
        if host.lower() in DEAD_LINK_HOSTS:
            stats["dead_link_unlinked"] += 1
            return m.group("lbl")
        return m.group(0)

    return _MD_LINK_RE.sub(_fix, body)


def rewrite_body_links_to_internal(
    body: str,
    current_doc: dict[str, Any],
    resolver: WikiLinkResolver,
    stats: Counter[str],
) -> str:
    """Reescreve links internos, corrige links quebrados/vazados do PDF e auto-linka menções."""
    current_slug = current_doc["slug"]
    current_col = current_doc["colecao"]
    current_num = current_doc["numero"]
    from_dir = current_doc["wiki_dir"]

    # 1. Mescla links quebrados em múltiplas linhas apontando para a mesma URL e corrige 'AAAA.Palavra'
    body = merge_split_same_url_links(body, stats)
    body = drop_dead_links(body, stats)
    body = fix_year_dot_spacing(body)
    body = split_trailing_article_prefix(body, stats)
    # 1b. Recoloca links externos de leis sobre a citação do diploma apontado (span-bleed do PDF)
    if _REANCHOR is not None:
        body = _REANCHOR.process(body, stats)

    repo_rel_re = re.compile(r"^(?:\./|\.\./(?:resolucoes|conjuntas|cnmp)/)([a-z0-9-]+)\.md$")

    def _is_self(target: dict[str, Any]) -> bool:
        if target["slug"] == current_slug:
            return True
        if target["colecao"] == current_col and current_num and target["numero"] == current_num and current_col != "cnmp":
            return True
        return False

    def _replace_existing_link(m: re.Match[str]) -> str:
        label = m.group(1)
        url = m.group(2).strip()

        m_rel = repo_rel_re.match(url)
        if m_rel:
            tgt = resolver.docs.get(m_rel.group(1))
            if tgt:
                rel_href = rel_wiki_link(from_dir, tgt["wiki_rel"])
                return trim_bleeding_link(label, rel_href, True, tgt["numero"], stats)

        resolved = resolver.resolve_external_url(url)
        if resolved:
            if _is_self(resolved):
                stats["self_links_unwrapped"] += 1
                return label
            stats["pdf_links_converted"] += 1
            if resolved["colecao"] != current_col:
                stats["cross_collection_links"] += 1
            rel_href = rel_wiki_link(from_dir, resolved["wiki_rel"])
            return trim_bleeding_link(label, rel_href, True, resolved["numero"], stats)

        # Links oficiais (Planalto/ALERJ) para diplomas da Legislação Estruturante → link interno com #art-X
        if _REF_LINKER is not None:
            hit = _REF_LINKER.resolve_url(url)
            if hit:
                ref_slug, frag_anchor = hit
                rewritten = _REF_LINKER.rewrite_existing_link(label, ref_slug, frag_anchor, from_dir, current_col, stats)
                if rewritten is not None:
                    return rewritten
                # Rótulo vazado sem citação reconhecível deste diploma: mantém o link oficial externo

        return trim_bleeding_link(label, url, False, None, stats)

    step1 = MD_LINK_RE.sub(_replace_existing_link, body)

    def _resolve_target(target_kind: str, num: str, yr: int | None) -> dict[str, Any] | None:
        if target_kind == "gpgj":
            return resolver.gpgj_by_num.get(num)
        if target_kind == "conjuntas":
            return resolver.conj_by_num.get(num)
        if target_kind == "cnmp_res":
            return resolver.resolve_cnmp(num, yr, is_conjunta=False)
        if target_kind == "cnmp_conj":
            return resolver.resolve_cnmp(num, yr, is_conjunta=True)
        return None

    def _autolink_plain_segment(segment: str) -> str:
        def _replace_span(sm: re.Match[str]) -> str:
            full = sm.group(0)
            head = sm.group("head")
            qual = (sm.group("qual") or "").strip().lower()
            org_do = (sm.group("org_do") or "").strip().lower()
            after_ctx = segment[sm.end() : sm.end() + 50]
            after_low = after_ctx.lower()

            if re.search(r"\b(?:csmp|oecpj|cgmp)\b", qual) and not re.search(r"gpgj", qual):
                return full
            if re.match(r"^\s*cnj\b", qual) and "cnmp" not in qual and "cnmp" not in org_do and "cnmp" not in after_low:
                return full
            if not re.search(r"\b(?:gpgj|pgj|cnmp)\b", f"{qual} {org_do}") and OTHER_EXTERNAL_AFTER_RE.match(after_ctx):
                return full
            if (
                not re.search(r"\b(?:gpgj|pgj|cnmp)\b", f"{qual} {org_do}")
                and "conjunt" not in qual
                and CNJ_AFTER_RE.match(after_ctx)
                and not CNJ_WITH_MP_RE.search(segment[sm.end() : sm.end() + 120])
            ):
                return full

            has_cnmp = bool(
                "cnmp" in qual
                or "cnmp" in org_do
                or re.match(r"^\s*(?:do|da)?\s*cnmp\b", after_low)
                or re.match(r"^\s*(?:,\s*de\s+[^,;.\n]{3,40})?\s*(?:do|da)?\s*cnmp\b", after_low)
                or "presi-cn" in qual
                or "presi/cn" in qual
            )
            has_gpgj = bool(re.search(r"\b(?:gpgj|pgj)\b", f"{qual} {org_do}"))
            has_conj = "conjunt" in qual
            has_cgmp = "cgmp" in qual or "gpgj/cgmp" in qual

            target_kind: str | None = None
            if has_cnmp:
                target_kind = "cnmp_conj" if has_conj else "cnmp_res"
            elif has_conj:
                if has_gpgj or has_cgmp or current_col in ("gpgj", "conjuntas"):
                    if "pre" in qual and "cgmp" not in qual:
                        return full
                    target_kind = "conjuntas"
                elif current_col == "cnmp":
                    target_kind = "cnmp_conj"
            elif has_gpgj:
                target_kind = "gpgj"
            else:
                target_kind = "cnmp_res" if current_col == "cnmp" else "gpgj"

            num1 = normalize_numero(sm.group("num1"))
            yr1 = parse_year_token(sm.group("yr1") or sm.group("yr1_ext") or sm.group("yr1_br"))
            tgt1 = _resolve_target(target_kind, num1, yr1)
            if tgt1 and not _is_self(tgt1):
                linked_head = f"[{head}]({rel_wiki_link(from_dir, tgt1['wiki_rel'])})"
                stats["plaintext_autolinked"] += 1
                if tgt1["colecao"] != current_col:
                    stats["cross_collection_links"] += 1
            else:
                linked_head = head

            tail = sm.group("tail") or ""
            if tail:
                def _replace_chained(cm: re.Match[str]) -> str:
                    item_txt = cm.group("item")
                    cnum = normalize_numero(cm.group("num"))
                    cyr = parse_year_token(cm.group("yr") or cm.group("yr_ext") or cm.group("yr_br"))
                    ctgt = _resolve_target(target_kind, cnum, cyr)
                    if ctgt and not _is_self(ctgt):
                        stats["plaintext_autolinked"] += 1
                        if ctgt["colecao"] != current_col:
                            stats["cross_collection_links"] += 1
                        return f"[{item_txt}]({rel_wiki_link(from_dir, ctgt['wiki_rel'])})"
                    return item_txt

                tail = CHAINED_ITEM_RE.sub(_replace_chained, tail)

            return f"{linked_head}{tail}"

        return TEXT_MENTION_RE.sub(_replace_span, segment)

    # Auto-linka caudas encadeadas logo após link de resolução CNMP (ex.: ' e 179/2017 do Conselho Nacional do Ministério Público')
    _CNMP_TAIL_NUM_RE = re.compile(
        r"(?P<sep>(?:,\s*|\s+e\s+))(?P<cit>(?P<num>\d{1,3})\s*/\s*(?P<yr>\d{4}))(?=\s*(?:,\s*\d{1,3}/\d{4}|\s+e\s+\d{1,3}/\d{4})*\s+d[oa]\s+(?:CNMP|Conselho\s+Nacional\s+do\s+Minist[ée]rio\s+P[úu]blico)\b)",
        flags=re.IGNORECASE,
    )

    def _autolink_cnmp_tail(segment: str) -> str:
        def _rep_tail(m: re.Match[str]) -> str:
            num = normalize_numero(m.group("num"))
            yr = parse_year_token(m.group("yr"))
            tgt = resolver.resolve_cnmp(num, yr, is_conjunta=False)
            if tgt and not _is_self(tgt):
                stats["plaintext_autolinked"] += 1
                if tgt["colecao"] != current_col:
                    stats["cross_collection_links"] += 1
                return f"{m.group('sep')}[{m.group('cit')}]({rel_wiki_link(from_dir, tgt['wiki_rel'])})"
            return m.group(0)

        return _CNMP_TAIL_NUM_RE.sub(_rep_tail, segment)

    tokens = MD_TOKEN_RE.split(step1)
    rebuilt_parts: list[str] = []
    for idx, tok in enumerate(tokens):
        if idx % 2 == 1:
            rebuilt_parts.append(tok)
        else:
            rebuilt_parts.append(_autolink_cnmp_tail(_autolink_plain_segment(tok)))

    result = "".join(rebuilt_parts)
    # Menções em texto plano à Legislação Estruturante (apenas fora de links e código)
    if _REF_LINKER is not None:
        ref_tokens = MD_TOKEN_RE.split(result)
        result = "".join(
            tok if idx % 2 == 1 else _REF_LINKER.link_plain(tok, from_dir, current_col, stats)
            for idx, tok in enumerate(ref_tokens)
        )
    return result


# "[… ao art.](url1)\n[105-A da Lei nº 9.504…](url2#art105a)": o PDF partiu a citação do artigo entre
# dois links. O "art." sai do primeiro link para o reposicionador (link_reanchor) ligar
# "art. 105-A da Lei nº 9.504…" inteiro ao segundo.
_TRAILING_ART_LINK_RE = re.compile(
    r"\[(?P<lbl>[^\]\n]*?\S)\s+(?P<art>arts?\.|artigos?)\]\((?P<url>[^)\s]+)\)"
    r"(?P<ws>\s+)(?=\[?\d{1,4}[º°o]?(?:-[A-Za-z])?\s+d[aoe]s?\s+\[?(?:Lei|Decreto|Constitui|C[óo]digo|Medida|Emenda))"
)


def split_trailing_article_prefix(body: str, stats: Counter[str]) -> str:
    def _rep(m: re.Match[str]) -> str:
        stats["art_prefix_split_from_link"] += 1
        return f"[{m.group('lbl')}]({m.group('url')}) {m.group('art')}{m.group('ws')}"

    return _TRAILING_ART_LINK_RE.sub(_rep, body)


def _fix_emphasis_segment(seg: str) -> tuple[str, int]:
    """'**TEXTO **' e '~~TEXTO ~~' (espaço colado no marcador, comum nas tabelas do PDF) não viram
    negrito/tachado no Markdown e aparecem com os asteriscos/tis à vista. Leva o espaço para fora
    do marcador. Só mexe quando os marcadores do trecho formam pares (contagem par)."""
    fixed = 0
    # "**(art. 8º,****_caput_) **": dois negritos colados viram um só
    merged = re.sub(r"(?<!\*)\*\*\*\*(?!\*)", "", seg)
    if merged != seg:
        fixed += 1
        seg = merged
    for d in ("**", "~~"):
        if d not in seg or d[0] * 3 in seg:
            continue
        idx: list[int] = []
        i = seg.find(d)
        while i != -1:
            idx.append(i)
            i = seg.find(d, i + 2)
        if len(idx) % 2:
            continue
        out: list[str] = []
        last = 0
        for a, b in zip(idx[0::2], idx[1::2]):
            inner = seg[a + 2 : b]
            core = inner.strip(" \t")
            before = seg[a - 1] if a > 0 else ""
            after = seg[b + 2] if b + 2 < len(seg) else ""
            # "**1818/13;**Res." / "**1. CLASSE:**a": pontuação na borda colada em letra do lado de
            # fora também impede o Markdown de fechar/abrir o negrito; falta o espaço do PDF
            glued_after = bool(core) and not core[-1].isalnum() and after.isalnum()
            glued_before = bool(core) and not core[0].isalnum() and before.isalnum()
            if not core or (core == inner and not glued_after and not glued_before):
                continue
            lead = inner[: len(inner) - len(inner.lstrip(" \t"))] or (" " if glued_before else "")
            trail = inner[len(inner.rstrip(" \t")) :] or (" " if glued_after else "")
            out.append(seg[last:a])
            out.append(f"{lead}{d}{core}{d}{trail}")
            last = b + 2
            fixed += 1
        if out:
            out.append(seg[last:])
            seg = "".join(out)
    return seg, fixed


def fix_emphasis_spacing(body: str, stats: Counter[str]) -> str:
    lines = body.split("\n")
    for n, line in enumerate(lines):
        if "**" not in line and "~~" not in line:
            continue
        if line.lstrip().startswith("|"):
            cells = line.split("|")
            total = 0
            for c_idx, cell in enumerate(cells):
                cells[c_idx], k = _fix_emphasis_segment(cell)
                total += k
            if total:
                lines[n] = "|".join(cells)
                stats["emphasis_spacing_fixed"] += total
        else:
            parts = MD_TOKEN_RE.split(line)
            # Links e código ficam intactos; o resto da linha é tratado como um trecho só
            if len(parts) == 1:
                new, k = _fix_emphasis_segment(line)
                if k:
                    lines[n] = new
                    stats["emphasis_spacing_fixed"] += k
    return "\n".join(lines)


# Notas de rodapé do PDF: chamada "[1]" no texto e a nota "1 Lei nº …" no pé da página, que a conversão
# despeja no meio do texto (onde a página virou). Viram notas de rodapé do Markdown ([^1] / [^1]: …),
# que o Quartz mostra no fim da página ("Notas de Rodapé") com link de ida e volta.
_FN_MARK_RE = re.compile(r"(?<![\[!\]^])[ \t]*(?P<u>_?)\[(?P<n>\d{1,2})\](?P=u)(?![(\[:])")
_FN_START_RE = re.compile(
    r"^(?P<pre>(?:~~)?)(?:_(?P<a>\d{1,2})_|_(?P<b>\d{1,2})|(?P<c>\d{1,2}))[ \t]+(?=[A-ZÀ-Ý“\"\[_*])"
)
_FN_STOP_RE = re.compile(
    r"^(?:~~)?[_*]{0,3}(?:Art\.?\s*\d|Artigo\s+\d|§\s*\d|Par[áa]grafo\s+[úu]nico\b|CONSIDERANDO\b|R\s*E\s*S\s*O\s*L\s*V\s*E|#)",
    flags=re.IGNORECASE,
)


def _looks_like_numbered_heading(text: str) -> bool:
    letters = [ch for ch in re.sub(r"\[[^\]]*\]", "", text) if ch.isalpha()]
    return len(text) <= 120 and len(letters) >= 4 and sum(ch.isupper() for ch in letters) / len(letters) >= 0.8


def _footnote_markers(body: str) -> dict[str, int]:
    """Número → posição da primeira chamada "[N]" fora de links e código."""
    first: dict[str, int] = {}
    pos = 0
    for idx, tok in enumerate(MD_TOKEN_RE.split(body)):
        if idx % 2 == 0:
            for m in _FN_MARK_RE.finditer(tok):
                first.setdefault(m.group("n"), pos + m.start())
        pos += len(tok)
    return first


def convert_pdf_footnotes(body: str, stats: Counter[str]) -> tuple[str, list[str]]:
    """Tira do meio do texto as notas de rodapé que têm chamada "[N]" antes delas e devolve
    (corpo, definições "[^N]: …"). Chamada sem nota, ou nota sem chamada, fica como está."""
    marks = _footnote_markers(body)
    if not marks:
        return body, []
    paragraphs = re.split(r"(\n[ \t]*\n)", body)
    defs: dict[str, str] = {}
    offset = 0
    for p_idx in range(0, len(paragraphs), 2):
        para = paragraphs[p_idx]
        start = offset
        offset += len(para) + (len(paragraphs[p_idx + 1]) if p_idx + 1 < len(paragraphs) else 0)
        lines = para.split("\n")
        head = lines[0].strip()
        if not head or head[0] in "|>#<":
            continue
        current: str | None = None
        found: list[tuple[str, list[str]]] = []
        stop_at = len(lines)
        for l_idx, raw in enumerate(lines):
            ln = raw.strip()
            m = _FN_START_RE.match(ln)
            num = (m.group("a") or m.group("b") or m.group("c")) if m else None
            if num and _looks_like_numbered_heading(ln[m.end() :]):
                num = None  # "6 AMBIENTE FÍSICO E INFRAESTRUTURA": título numerado, não nota
            if num and num in marks and num not in defs and not any(n == num for n, _ in found) and marks[num] < start:
                pre = m.group("pre")
                rest = ln[m.end() :]
                text = f"{pre}_{rest}" if m.group("b") else f"{pre}{rest}"
                found.append((num, [text]))
                current = num
                continue
            if l_idx == 0:
                break
            if current is None or not ln or _FN_STOP_RE.match(ln):
                stop_at = l_idx
                break
            found[-1][1].append(ln)
        if not found:
            continue
        for num, parts in found:
            text = re.sub(r"\s+", " ", " ".join(parts)).strip()
            if text:
                defs[num] = text
                stats["pdf_footnotes_moved"] += 1
        kept = lines[stop_at:]
        paragraphs[p_idx] = "\n".join(kept)
    if not defs:
        return body, []
    new_body = "".join(paragraphs)
    new_body = re.sub(r"\n[ \t]*\n(?:[ \t]*\n)+", "\n\n", new_body).strip("\n")

    out: list[str] = []
    for idx, tok in enumerate(MD_TOKEN_RE.split(new_body)):
        if idx % 2 == 1:
            out.append(tok)
            continue

        def _rep(m: re.Match[str]) -> str:
            if m.group("n") not in defs:
                return m.group(0)
            stats["pdf_footnote_refs_linked"] += 1
            return f"[^{m.group('n')}]"

        out.append(_FN_MARK_RE.sub(_rep, tok))
    return "".join(out), [f"[^{n}]: {t}" for n, t in defs.items()]


def clean_inline_italic_paragraph(para: str) -> str:
    parts = MD_TOKEN_RE.split(para)
    cleaned: list[str] = []
    for idx, tok in enumerate(parts):
        if idx % 2 == 1:
            cleaned.append(tok)
        else:
            t = tok.replace("~~", "").replace("_", "").replace("**", "")
            cleaned.append(t)
    joined = re.sub(r"\s+", " ", "".join(cleaned)).strip()
    joined = re.sub(r"\s+([,.;:])", r"\1", joined)
    joined = re.sub(r"\.\s*\.$", ".", joined)
    return joined


def extract_situacao_and_opening_callout(
    clean_body: str,
    fallback_title: str,
    fallback_ementa: str,
) -> tuple[str, str, str, list[str], str]:
    situacao_detail = ""
    sit_re = re.compile(r"^>\s*\*\*Situação normativa:\*\*\s*(.+)$", flags=re.MULTILINE)
    m_sit = sit_re.search(clean_body)
    if m_sit:
        raw_detail = m_sit.group(1).strip()
        cleaned_detail = re.sub(
            r"^(?:Vigente(?:\s*\(com alterações\))?\.?|Eficácia exaurida\s*\(conforme texto consolidado oficial do (?:MPRJ|CNMP)\)\.?|Revogada(?:\s*/\s*Eficácia exaurida)?\s*\(conforme portal oficial do (?:MPRJ|CNMP)\)\.?)\s*",
            "",
            raw_detail,
            flags=re.IGNORECASE,
        ).strip()
        situacao_detail = cleaned_detail
        clean_body = sit_re.sub("", clean_body, count=1).lstrip("\n")

    paragraphs = [p.strip() for p in re.split(r"\n{2,}", clean_body.strip()) if p.strip()]

    callout_title = fallback_title
    status_notes: list[str] = []
    ementa_parts: list[str] = []
    consumed = 0

    # Pula cabeçalhos institucionais curtos antes do título da resolução (comuns em PDFs do CNMP/CNJ)
    while consumed < len(paragraphs) and consumed < 3:
        p_inst = clean_inline_italic_paragraph(re.sub(r"^#{1,4}\s*", "", paragraphs[consumed]))
        if re.match(
            r"^(?:Poder Judici[áa]rio|Conselho Nacional d[eo]\s+(?:Justi[çc]a|Minist[ée]rio P[úu]blico)|Minist[ée]rio P[úu]blico)\b",
            p_inst,
            flags=re.IGNORECASE,
        ) and len(p_inst) < 120:
            consumed += 1
            continue
        break

    if consumed < len(paragraphs):
        p0_plain = clean_inline_italic_paragraph(re.sub(r"^#{1,4}\s*", "", paragraphs[consumed]))
        p0_unwrapped = MD_LINK_RE.sub(r"\1", p0_plain).strip()
        if re.match(r"^RESOLU[ÇC][ÃA]O\b", p0_unwrapped, flags=re.IGNORECASE):
            callout_title = re.sub(r"\s+", " ", p0_unwrapped).strip()
            callout_title = re.sub(r"\s+\.$", ".", callout_title)
            consumed += 1

            max_consume = consumed + 5
            while consumed < len(paragraphs) and consumed < max_consume:
                p = paragraphs[consumed]
                if BODY_START_RE.match(p):
                    break
                p_clean = clean_inline_italic_paragraph(p)
                if not p_clean:
                    consumed += 1
                    continue

                if re.match(
                    r"^(?:(?:Tacitamente\s+)?Revogad[oa]|Alterad[oa]|Efic[áa]cia\s+Exaurida|Vide\s+(?:Res|Enunciado))",
                    p_clean,
                    flags=re.IGNORECASE,
                ) and len(p_clean) < 220:
                    status_notes.append(p_clean)
                    consumed += 1
                    continue

                is_italic_block = p.startswith("_") or p.startswith("~~_")
                is_cnmp_ementa = (
                    not ementa_parts
                    and len(p_clean) < 900
                    and re.match(r"^(?:Disp[õo]e|Altera|Institui|Regulamenta|Disciplina|Estabelece|Revoga|Acrescenta|Modifica|Aprova|Cria|Prorroga)\b", p_clean, flags=re.IGNORECASE)
                )
                if (is_italic_block and len(p_clean) < 900) or is_cnmp_ementa:
                    ementa_parts.append(p_clean)
                    consumed += 1
                    continue

                break

    ementa_display = " ".join(ementa_parts).strip() if ementa_parts else (fallback_ementa or "").strip()
    remaining_body = "\n\n".join(paragraphs[consumed:]) if consumed < len(paragraphs) else ""
    return situacao_detail, callout_title, ementa_display, status_notes, remaining_body


def split_multi_taxonomy(raw: str) -> list[str]:
    """Separa campos taxonômicos compostos por ';' preservando ordem e removendo duplicatas."""
    out: list[str] = []
    seen: set[str] = set()
    for part in (raw or "").split(";"):
        clean = re.sub(r"\s+", " ", part).strip()
        if clean and clean.lower() not in seen:
            seen.add(clean.lower())
            out.append(clean)
    return out


DETALHES_SPLIT_RE = re.compile(r"\n\*\*Detalhes do Ato Normativo\*\*\s*\n", flags=re.IGNORECASE)
ESTRUTURA_URL_HINTS = (
    "intranet.mprj.mp.br",
    "seguro.mprj.mp.br",
    "mprj.mp.br/conheca-o-mprj",
    "mprj.mp.br/areas-de-atuacao",
    "mprj.mp.br/web/",
)


def extract_and_clean_detalhes_tail(raw_body: str, stats: Counter[str]) -> tuple[str, bool, list[tuple[str, str]]]:
    """Remove o bloco bruto 'Detalhes do Ato Normativo' extraído com quebras pelo pymupdf4llm
    e preserva apenas os links institucionais válidos de Estruturas Correlatas.
    """
    m = DETALHES_SPLIT_RE.search(raw_body)
    if not m:
        return raw_body, False, []

    main_part = raw_body[: m.start()].rstrip()
    tail_raw = raw_body[m.end() :]
    # Mescla links quebrados por linha dentro do tail para manter nomes completos das estruturas
    tail_merged = merge_split_same_url_links(tail_raw, Counter())

    estruturas: list[tuple[str, str]] = []
    seen_urls: set[str] = set()
    for lm in MD_LINK_RE.finditer(tail_merged):
        lbl = re.sub(r"\s+", " ", lm.group(1).replace("**", "").replace("_", "").replace("~~", "")).strip(" /·-–")
        url = lm.group(2).strip()
        url_low = url.lower()
        if not lbl or not url_low.startswith("http"):
            continue
        if any(h in url_low for h in ESTRUTURA_URL_HINTS):
            key = f"{lbl.lower()}|{url_low}"
            if key not in seen_urls:
                seen_urls.add(key)
                estruturas.append((lbl, url))

    stats["detalhes_reconstructed"] += 1
    return main_part, True, estruturas


def generate_collection_year_indexes(
    col_key: str,
    col_docs: list[dict[str, Any]],
) -> list[str]:
    """Gera <col_dir>/index.md e <col_dir>/<ano>/index.md para uma coleção."""
    col_cfg = COLLECTIONS[col_key]
    col_dir = col_cfg["dir"]
    by_year: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for d in col_docs:
        by_year[d["ano"]].append(d)

    sorted_years = sorted(by_year.keys(), key=lambda y: (0, -int(y)) if y.isdigit() else (1, y))

    if col_key == "gpgj":
        idx_title = "Resoluções GPGJ (por Ano)"
        idx_desc = "Índice cronológico anual das Resoluções GPGJ do MPRJ."
        intro = "Navegue pelas Resoluções da Procuradoria-Geral de Justiça (GPGJ) agrupadas por ano de edição."
    elif col_key == "conjuntas":
        idx_title = "Resoluções Conjuntas MPRJ"
        idx_desc = "Índice cronológico anual das Resoluções Conjuntas GPGJ/CGMP do MPRJ."
        intro = "Navegue pelas Resoluções Conjuntas GPGJ/CGMP do MPRJ agrupadas por ano de edição."
    else:
        idx_title = "Atos e Normas do CNMP"
        idx_desc = "Índice cronológico anual das Resoluções e Resoluções Conjuntas do CNMP."
        intro = "Navegue pelas Resoluções e Resoluções Conjuntas do Conselho Nacional do Ministério Público (CNMP) agrupadas por ano."

    # Página-raiz: resumo por ano recolhível (fechado) + listagem corrida única de todos os atos.
    # Linhas em branco em volta da tabela: o Markdown dentro do <details> só vira tabela assim.
    num_years = [int(y) for y in sorted_years if y.isdigit()]
    span = f"{min(num_years)}–{max(num_years)} · " if num_years else ""
    n_anos = len(sorted_years)
    summary_meta = f"({span}{n_anos} {'ano' if n_anos == 1 else 'anos'})"
    # <summary> numa linha só: dentro do bloco HTML do <details>, quebra de linha viraria parágrafo.
    # Ícones SVG outline com stroke="currentColor" (a cor vem dos tokens no custom.scss).
    icon_table = (
        '<svg class="mgp-year-summary-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" '
        'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
        '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/>'
        '<line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="9" x2="9" y2="21"/></svg>'
    )
    icon_chevron = (
        '<svg class="mgp-year-summary-chevron" viewBox="0 0 24 24" width="15" height="15" fill="none" '
        'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
        '<polyline points="6 9 12 15 18 9"/></svg>'
    )
    summary_html = (
        "<summary>"
        f'<span class="mgp-year-summary-label">{icon_table}'
        '<span class="mgp-year-summary-title">Resumo por ano</span> '
        f'<span class="mgp-year-summary-meta">{summary_meta}</span></span>'
        '<span class="mgp-year-summary-action">'
        '<span class="mgp-year-summary-cta mgp-year-summary-cta--closed">Expandir tabela</span>'
        '<span class="mgp-year-summary-cta mgp-year-summary-cta--open">Recolher</span>'
        f"{icon_chevron}</span>"
        "</summary>"
    )
    overview_lines = [
        intro,
        "",
        '<details class="mgp-year-summary">',
        summary_html,
        "",
        "| Ano | Total | Vigentes | Alteradas | Exauridas | Revogadas |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    for ano in sorted_years:
        year_docs = by_year[ano]
        c = Counter(str(d["fm"].get("status") or "vigente") for d in year_docs)
        overview_lines.append(
            f"| [{ano}](./{ano}/index.md) | {len(year_docs)} | {c['vigente']} | {c['alterada']} | {c['exaurida']} | {c['revogada']} |"
        )

        if col_key == "cnmp":
            year_lines = [
                f"Total de atos do CNMP em **{ano}**: **{len(year_docs)}** "
                f"({c['vigente']} vigentes, {c['alterada']} alteradas, {c['revogada']} revogadas).",
                "",
                "| Ato | Publicação | Status | Categoria | Ementa |",
                "|---|---|---|---|---|",
            ]
            for d in year_docs:
                fm = d["fm"]
                lbl = format_short_table_label(d, include_collection=False)
                year_lines.append(
                    f"| [{lbl}](./{d['slug']}.md) | {escape_cell(format_date_br(str(fm.get('data_publicacao') or '')))} | "
                    f"{status_pill_html(str(fm.get('status') or 'vigente'), short=True)} | "
                    f"{escape_cell(str(fm.get('area') or d['tipo_ato']))} | {escape_cell(str(fm.get('ementa') or ''))} |"
                )
            year_title = f"Atos do CNMP de {ano}"
            year_desc = f"Resoluções e Resoluções Conjuntas do CNMP editadas em {ano}."
        else:
            exaur_part = f", {c['exaurida']} eficácia exaurida" if c["exaurida"] else ""
            year_lines = [
                f"Total de resoluções em **{ano}**: **{len(year_docs)}** "
                f"({c['vigente']} vigentes, {c['alterada']} alteradas{exaur_part}, {c['revogada']} revogadas).",
                "",
                "| Nº | Publicação | Status | Tema / Assunto | Ementa |",
                "|---|---|---|---|---|",
            ]
            for d in year_docs:
                fm = d["fm"]
                num_lbl = format_numero_br(d["numero"]) or d["slug"]
                lbl = f"Res. Conjunta nº {num_lbl}" if col_key == "conjuntas" else f"Res. nº {num_lbl}"
                tema_assunto = " / ".join(x for x in ("; ".join(canonical_temas(split_multi_taxonomy(str(fm.get("tema") or "")))), str(fm.get("assunto") or "")) if x) or "-"
                year_lines.append(
                    f"| [{lbl}](./{d['slug']}.md) | {escape_cell(format_date_br(str(fm.get('data_publicacao') or '')))} | "
                    f"{status_pill_html(str(fm.get('status') or 'vigente'), short=True)} | "
                    f"{escape_cell(tema_assunto)} | {escape_cell(str(fm.get('ementa') or ''))} |"
                )
            year_title = f"Resoluções Conjuntas de {ano}" if col_key == "conjuntas" else f"Resoluções de {ano}"
            year_desc = f"{col_cfg['label']} editadas em {ano}."

        year_idx_path = WIKI_CONTENT_DIR / col_dir / ano / "index.md"
        year_idx_path.parent.mkdir(parents=True, exist_ok=True)
        year_idx_path.write_text(
            render_md_with_frontmatter({"title": year_title, "description": year_desc}, "\n".join(year_lines)),
            encoding="utf-8",
            newline="\n",
        )

    def _int_or_zero(val: Any) -> int:
        digits = re.sub(r"\D", "", str(val or ""))
        return int(digits) if digits else 0

    # Listagem corrida: ano ↓, data de publicação ↓ (ISO compara como texto), número ↓
    listing = sorted(
        col_docs,
        key=lambda d: (
            _int_or_zero(d["ano"]),
            str(d["fm"].get("data_publicacao") or ""),
            _int_or_zero(d["numero"]),
        ),
        reverse=True,
    )
    total_lbl = format_numero_br(str(len(listing)))
    overview_lines += [
        "",
        "</details>",
        "",
        f"**{total_lbl}** {'ato' if len(listing) == 1 else 'atos'}, do mais recente para o mais antigo.",
        "",
        "| Ato | Data | Status | Ementa |",
        "|---|---|---|---|",
    ]
    for d in listing:
        fm = d["fm"]
        overview_lines.append(
            f"| [{format_short_table_label(d, include_collection=False)}]({rel_wiki_link(col_dir, d['wiki_rel'])}) | "
            f"{escape_cell(format_date_br(str(fm.get('data_publicacao') or '')))} | "
            f"{status_pill_html(str(fm.get('status') or 'vigente'), short=True)} | "
            f"{escape_cell(str(fm.get('ementa') or ''))} |"
        )

    col_idx_path = WIKI_CONTENT_DIR / col_dir / "index.md"
    col_idx_path.parent.mkdir(parents=True, exist_ok=True)
    col_idx_path.write_text(
        render_md_with_frontmatter({"title": idx_title, "description": idx_desc}, "\n".join(overview_lines)),
        encoding="utf-8",
        newline="\n",
    )
    return sorted_years


def build_wiki_content() -> int:
    global _REF_LINKER, _REANCHOR
    _REF_LINKER = (
        ReferenciaLinker(load_catalog(), ROOT_DIR / COLLECTIONS["referencia"]["dir"]) if referencia_enabled() else None
    )
    collection_files = iter_collection_md_files(active_collections())
    if not collection_files:
        print("Nenhum arquivo .md encontrado nas coleções ativas.", flush=True)
        return 1

    relacoes = load_json(RELACOES_PATH, {})
    states_by_col = {k: load_json(state_path_for(k), {}) for k in active_collections()}

    if WIKI_CONTENT_DIR.exists():
        shutil.rmtree(WIKI_CONTENT_DIR)
    WIKI_CONTENT_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Carrega todas as normas das coleções ativas
    docs_by_slug: dict[str, dict[str, Any]] = {}
    docs_by_col: dict[str, list[dict[str, Any]]] = defaultdict(list)

    for col_key, col_cfg, path in collection_files:
        slug = path.stem
        fm, body = parse_frontmatter(path.read_text(encoding="utf-8"))
        ano = str(fm.get("ano") or "sem-ano")
        num = normalize_numero(str(fm.get("numero") or ""))
        tipo_ato = str(fm.get("tipo_ato") or col_cfg["tipo_ato_default"])
        col_dir = col_cfg["dir"]
        wiki_dir = f"{col_dir}/{ano}"
        wiki_rel = f"{wiki_dir}/{slug}.md"

        doc = {
            "slug": slug,
            "colecao": col_key,
            "colecao_dir": col_dir,
            "tipo_ato": tipo_ato,
            "ano": ano,
            "numero": num,
            "wiki_dir": wiki_dir,
            "wiki_rel": wiki_rel,
            "fm": fm,
            "body": body,
        }
        docs_by_slug[slug] = doc
        docs_by_col[col_key].append(doc)

    for col_key, col_docs in docs_by_col.items():
        if col_key == "cnmp":
            col_docs.sort(
                key=lambda d: (int(d["ano"]) if d["ano"].isdigit() else 0, sort_key_numero(d["numero"]), d["slug"]),
                reverse=True,
            )
        else:
            col_docs.sort(key=lambda d: sort_key_numero(d["numero"]), reverse=True)

    resolver = WikiLinkResolver(docs_by_slug, states_by_col)
    _REANCHOR = LinkReanchor(load_catalog(), _REF_LINKER)
    # Aprende sobre o mesmo texto que `process` verá (após mesclar links partidos e corrigir 'AAAA.Palavra')
    reanchor_learned = _REANCHOR.learn(
        fix_year_dot_spacing(merge_split_same_url_links(d["body"], Counter())) for d in docs_by_slug.values()
    )

    # Árvore temática única (Área → Tema), agrupada estritamente por (area, tema)
    area_tree = AreaTemaTree(slugify=slugify_tag)
    status_counter: Counter[str] = Counter()
    status_by_col: dict[str, Counter[str]] = defaultdict(Counter)
    link_stats: Counter[str] = Counter()
    # Âncoras por artigo (#art-X) das resoluções: ids por página e páginas aguardando gravação
    art_anchors_by_rel: dict[str, set[str]] = {}
    pending_pages: list[tuple[dict[str, Any], dict[str, Any], str]] = []

    # 2. Gera cada página de norma em site/content/<colecao_dir>/<ano>/<slug>.md
    all_docs_ordered: list[dict[str, Any]] = []
    for col_key in active_collections():
        all_docs_ordered.extend(docs_by_col.get(col_key, []))

    for doc in all_docs_ordered:
        slug = doc["slug"]
        col = doc["colecao"]
        ano = doc["ano"]
        num = doc["numero"]
        fm = doc["fm"]
        body = doc["body"]
        from_dir = doc["wiki_dir"]

        status = str(fm.get("status") or "vigente")
        status_counter[status] += 1
        status_by_col[col][status] += 1

        area = str(fm.get("area") or ("Sem classificação" if col != "cnmp" else doc["tipo_ato"]))
        temas_list = canonical_temas(split_multi_taxonomy(str(fm.get("tema") or "")))
        assuntos_list = split_multi_taxonomy(str(fm.get("assunto") or ""))
        ementa = fix_year_dot_spacing(str(fm.get("ementa") or ""))
        data_pub = str(fm.get("data_publicacao") or "")
        fonte_url = str(fm.get("fonte_url") or "")

        if col in ("gpgj", "conjuntas"):
            area_tree.add(doc, area, temas_list)

        tags = [f"acervo/{slugify_tag(col)}", f"status/{slugify_tag(status)}"]
        if ano.isdigit():
            tags.append(f"ano/{ano}")
        area_slug = slugify_tag(area)
        if area_slug and area != "Sem classificação":
            tags.append(f"area/{area_slug}")
        for t_name in temas_list:
            t_slug = slugify_tag(t_name)
            if t_slug and f"tema/{t_slug}" not in tags:
                tags.append(f"tema/{t_slug}")
        for s_name in assuntos_list:
            s_slug = slugify_tag(s_name)
            if s_slug and f"assunto/{s_slug}" not in tags:
                tags.append(f"assunto/{s_slug}")

        title = format_doc_title(doc)
        aliases = [slug]
        if col == "gpgj" and num and ano.isdigit():
            aliases.append(f"{num}/{ano}")

        quartz_fm: dict[str, Any] = {
            "title": title,
            "description": ementa[:240] if ementa else title,
            "date": data_pub or (f"{ano}-01-01" if ano.isdigit() else ""),
            "tags": tags,
            "aliases": aliases,
        }
        if not quartz_fm["date"]:
            del quartz_fm["date"]

        clean_body = re.sub(r"^#\s+.+\n+", "", body.lstrip("\n"), count=1)

        # Remove o bloco final bruto 'Detalhes do Ato Normativo' (evita linhas cortadas pelo pymupdf4llm)
        had_detalhes = False
        estruturas_links: list[tuple[str, str]] = []
        if col in ("gpgj", "conjuntas"):
            clean_body, had_detalhes, estruturas_links = extract_and_clean_detalhes_tail(clean_body, link_stats)

        # Remove cabeçalhos/rodapés de página vazados de PDFs (ex.: 'RESOLUÇÃO Nº 174... 2/6') e reagrupa frases quebradas
        clean_body = strip_pdf_page_headers(clean_body, link_stats)
        clean_body = rejoin_broken_pdf_paragraphs(clean_body, link_stats)

        clean_body = rewrite_body_links_to_internal(
            body=clean_body,
            current_doc=doc,
            resolver=resolver,
            stats=link_stats,
        )

        situacao_detail, callout_title, ementa_display, status_notes, remaining_body = extract_situacao_and_opening_callout(
            clean_body=clean_body,
            fallback_title=title.upper(),
            fallback_ementa=ementa,
        )

        # Converte asterisco (*) no título em referência de nota de rodapé interativa quando houver nota correspondente
        callout_title_base, title_fn_html, title_fn_plain, remaining_body = extract_title_asterisk_footnote(
            callout_title=callout_title,
            body=remaining_body,
        )
        if title_fn_html and title_fn_plain:
            link_stats["title_footnotes_linked"] += 1

        # Negrito/tachado com espaço colado no marcador (tabelas do PDF) e notas de rodapé do PDF
        # despejadas no meio do texto viram Markdown válido
        remaining_body = fix_emphasis_spacing(remaining_body, link_stats)
        remaining_body, pdf_fn_defs = convert_pdf_footnotes(remaining_body, link_stats)

        # Monta classificação clicável (Área › Tema › Assunto) para atos do MPRJ (omitida no CNMP).
        # Destinos na árvore única: areas/<area>/index.md, areas/<area>/<tema>.md e #assunto-<slug>.
        classificacao_md = ""
        classificacao_html_parts: list[str] = []
        if col in ("gpgj", "conjuntas"):
            clf_parts: list[str] = []

            def _clf_link(label: str, target_rel: str, anchor: str = "") -> tuple[str, str]:
                rel = rel_wiki_link(from_dir, target_rel)
                html_href = md_href_to_html_href(rel) + (f"#{anchor}" if anchor else "")
                md_href = rel + (f"#{anchor}" if anchor else "")
                return (
                    f"[{label}]({md_href})",
                    f'<a href="{html.escape(html_href, quote=True)}" class="internal">{html.escape(label)}</a>',
                )

            if area and area != SEM_CLASSIFICACAO:
                a_md, a_html = _clf_link(area, area_tree.area_index_rel(area))
                clf_parts.append(a_md)
                classificacao_html_parts.append(a_html)
            if temas_list:
                t_pairs = [_clf_link(t_name, area_tree.tema_rel(area, t_name)) for t_name in temas_list]
                clf_parts.append(" · ".join(x[0] for x in t_pairs))
                classificacao_html_parts.append(" · ".join(x[1] for x in t_pairs))
            if assuntos_list:
                # Assunto aponta para a seção do 1º tema (ou do agrupador 'Geral', quando o ato não tem tema)
                s_target = area_tree.tema_rel(area, temas_list[0] if temas_list else GERAL)
                s_pairs = [_clf_link(s_name, s_target, f"assunto-{slugify_tag(s_name)}") for s_name in assuntos_list]
                clf_parts.append(" · ".join(x[0] for x in s_pairs))
                classificacao_html_parts.append(" · ".join(x[1] for x in s_pairs))
            if clf_parts:
                classificacao_md = " › ".join(clf_parts)

        # Helper para resolver listas de relações normativas (Altera, Alterada por, Revoga, Revogada por)
        def _format_rel_links(field_key: str) -> list[str]:
            ref_list = fm.get(field_key) or []
            links: list[str] = []
            for ref in ref_list:
                tgt = resolver.resolve_frontmatter_ref(str(ref), col)
                if tgt:
                    lbl = format_doc_title(tgt) if tgt["colecao"] != col else (
                        f"Resolução nº {format_numero_br(tgt['numero'])}" if col == "gpgj" else format_doc_title(tgt)
                    )
                    links.append(f"[{lbl}]({rel_wiki_link(from_dir, tgt['wiki_rel'])})")
                else:
                    links.append(f"Resolução nº {format_numero_br(str(ref))}")
            return links

        altera_links = _format_rel_links("altera")
        alterada_por_links = _format_rel_links("alterada_por")
        revoga_links = _format_rel_links("revoga")
        revogada_por_links = _format_rel_links("revogada_por")

        st_rec = states_by_col.get(col, {}).get(slug, {})
        data_pub_br = format_date_br(data_pub)
        pub_raw = str(st_rec.get("publicacao") or "").strip() if col == "cnmp" else ""
        detail_url = str(st_rec.get("detail_url") or "").strip() if col == "cnmp" else ""

        if col == "cnmp":
            tipo_versao = "Texto Compilado (PDF oficial CNMP)" if fm.get("texto_compilado") else "Texto Original (PDF oficial CNMP)"
        else:
            tipo_versao = "Texto Consolidado (PDF oficial)" if fm.get("texto_compilado") else "Texto Original (PDF oficial)"

        # Selo do acervo (canto superior esquerdo) + pílula-filtro de status clicável (canto superior direito)
        col_slug = slugify_tag(col)
        acervo_href = rel_wiki_link(from_dir, f"tags/acervo/{col_slug}.html")
        if col == "gpgj":
            acervo_badge_txt = "GPGJ"
        elif col == "conjuntas":
            acervo_badge_txt = "Conjunta GPGJ/CGMP"
        else:
            acervo_badge_txt = "Conjunta CNMP" if "conjunt" in doc["tipo_ato"].lower() else "CNMP"

        status_key = (status or "vigente").strip().lower()
        if status_key not in STATUS_LABELS_SHORT:
            status_key = "vigente"
        status_slug = slugify_tag(status)
        status_href = rel_wiki_link(from_dir, f"tags/status/{status_slug}.html")
        pill_label = STATUS_LABELS_SHORT[status_key]
        pill_title = f"Filtrar todas as normas com status: {pill_label}"

        # Monta Cabeçalho Normativo (Proposta A) com faixa compacta de metadados em 2 linhas
        meta_row_parts: list[str] = []
        if data_pub_br:
            meta_row_parts.append(
                f'<span>Publicada em <strong class="mgp-norma-meta-date">{html.escape(data_pub_br)}</strong></span>'
            )
        if fonte_url:
            meta_row_parts.append(
                f'<a href="{html.escape(fonte_url, quote=True)}" class="external" target="_blank" rel="noopener noreferrer">'
                f"{html.escape(tipo_versao)}</a>"
            )
        if detail_url and detail_url != fonte_url:
            meta_row_parts.append(
                f'<a href="{html.escape(detail_url, quote=True)}" class="external" target="_blank" rel="noopener noreferrer">'
                f"Portal CNMP</a>"
            )

        meta_sep = '<span class="mgp-norma-meta-sep" aria-hidden="true">|</span>'
        meta_html_lines: list[str] = []
        if meta_row_parts:
            meta_html_lines.append(f'<div class="mgp-norma-meta-row">{meta_sep.join(meta_row_parts)}</div>')
        if classificacao_html_parts:
            trail_sep = '<span class="mgp-norma-trail-sep" aria-hidden="true">›</span>'
            meta_html_lines.append(
                '<div class="mgp-norma-trail">'
                '<span class="mgp-norma-trail-label">Classificação:</span>'
                f"{trail_sep.join(classificacao_html_parts)}"
                "</div>"
            )

        if title_fn_html and title_fn_plain:
            tip_attr = html.escape(title_fn_plain, quote=True)
            aria_attr = html.escape(f"Nota sobre o título: {title_fn_plain}", quote=True)
            title_inner_html = (
                f"{html.escape(callout_title_base)}"
                f'<a href="#nota-titulo" id="ref-nota-titulo" class="mgp-title-fn-ref" '
                f'data-tooltip="{tip_attr}" aria-label="{aria_attr}"><sup>*</sup></a>'
            )
        else:
            title_inner_html = html.escape(callout_title)

        header_html_lines = [
            f'<div class="mgp-norma-header is-status-{status_key}">',
            '  <div class="mgp-norma-header-top">',
            f'    <a href="{html.escape(acervo_href, quote=True)}" class="internal mgp-norma-acervo-badge" data-slug="tags/acervo/{html.escape(col_slug, quote=True)}" title="Filtrar atos deste acervo">{html.escape(acervo_badge_txt)}</a>',
            f'    <a href="{html.escape(status_href, quote=True)}" class="internal res-status-badge res-status-{status_key} mgp-status-pill-link" data-slug="tags/status/{html.escape(status_slug, quote=True)}" title="{html.escape(pill_title, quote=True)}">{html.escape(pill_label)}</a>',
            "  </div>",
            f'  <h1 class="mgp-norma-title">{title_inner_html}</h1>',
        ]
        if ementa_display:
            header_html_lines.append(f'  <p class="mgp-norma-ementa">{md_inline_to_html(ementa_display)}</p>')
        for note in status_notes:
            header_html_lines.append(
                f'  <p class="mgp-norma-note"><strong>Nota do texto consolidado:</strong> {md_inline_to_html(note)}</p>'
            )
        if meta_html_lines:
            header_html_lines.append('  <div class="mgp-norma-meta">')
            for mline in meta_html_lines:
                header_html_lines.append(f"    {mline}")
            header_html_lines.append("  </div>")
        header_html_lines.append("</div>")

        parts: list[str] = ["\n".join(header_html_lines)]

        # Callout semântico de alerta de vigência quando houver alterada_por, revogada_por ou nota de situação
        alert_items: list[str] = []
        if revogada_por_links:
            alert_items.append(f"**Revogada por:** {', '.join(revogada_por_links)}")
        if alterada_por_links:
            alt_prefix = "Alterada anteriormente por" if (status_key in ("revogada", "exaurida") or revogada_por_links) else "Alterada por"
            alert_items.append(f"**{alt_prefix}:** {', '.join(alterada_por_links)}")
        if not alert_items and situacao_detail:
            alert_items.append(situacao_detail)

        if alert_items:
            if status_key == "revogada" or revogada_por_links:
                alert_type, alert_title = "danger", "Norma revogada"
            elif status_key == "exaurida":
                alert_type, alert_title = "info", "Eficácia exaurida"
            else:
                alert_type, alert_title = "warning", "Norma com alterações"
            alert_callout = "\n".join([f"> [!{alert_type}] {alert_title}"] + [f"> {line}" for line in alert_items])
            parts.append(alert_callout)

        # Promove divisões legislativas seguras (RESOLVE, CAPÍTULO, SEÇÃO, DO PROCEDIMENTO...) para o TOC
        if remaining_body:
            # Âncora discreta no parágrafo que abre cada artigo (sem virar heading: o sumário
            # "Nesta página" segue só com RESOLVE, TÍTULO, CAPÍTULO e SEÇÃO)
            anchored_body, art_ids = inject_article_anchors(promote_legislative_headings(remaining_body, link_stats))
            art_anchors_by_rel[doc["wiki_rel"]] = art_ids
            link_stats["art_anchors_injected"] += len(art_ids)
            parts.append(anchored_body)

        # Nota de rodapé do asterisco (*) no título, antes de Detalhes do Ato Normativo
        if title_fn_html:
            parts.append(
                '<aside id="nota-titulo" class="mgp-title-fn-box" role="note">'
                '<span class="mgp-title-fn-mark" aria-hidden="true">*</span> '
                f'<span class="mgp-title-fn-text">{title_fn_html}</span> '
                '<a href="#ref-nota-titulo" class="mgp-title-fn-back" title="Voltar ao título" aria-label="Voltar ao título">'
                '<svg class="mgp-title-fn-back-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
                '<polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/>'
                "</svg></a>"
                "</aside>"
            )

        # Bloco colapsável inferior: 'Detalhes do Ato Normativo' (sem slug nem SHA-256)
        det_lines = ["> [!abstract]- Expandir ficha técnica e relações normativas"]
        if ementa:
            ementa_linked = rewrite_body_links_to_internal(
                body=ementa,
                current_doc=doc,
                resolver=resolver,
                stats=Counter(),
            )
            det_lines.append(f"> - **Resumo oficial:** {ementa_linked}")
        det_lines.append(f"> - **Acervo / Origem:** {doc['tipo_ato']}")
        det_lines.append(f"> - **Versão do texto:** {tipo_versao}")
        if data_pub_br:
            det_lines.append(f"> - **Publicação:** {data_pub_br}")
        if pub_raw:
            det_lines.append(f"> - **Veículo oficial:** {pub_raw}")
        if col == "cnmp" and area:
            det_lines.append(f"> - **Categoria CNMP:** {area}")
        if classificacao_md:
            det_lines.append(f"> - **Classificação:** {classificacao_md}")
        if altera_links:
            det_lines.append(f"> - **Altera:** {', '.join(altera_links)}")
        if alterada_por_links:
            det_lines.append(f"> - **Alterada por:** {', '.join(alterada_por_links)}")
        if revoga_links:
            det_lines.append(f"> - **Revoga:** {', '.join(revoga_links)}")
        if revogada_por_links:
            det_lines.append(f"> - **Revogada por:** {', '.join(revogada_por_links)}")
        if estruturas_links:
            estr_md = " · ".join(f"[{lbl}]({u})" for lbl, u in estruturas_links)
            det_lines.append(f"> - **Estruturas correlatas:** {estr_md}")
        if fonte_url:
            if detail_url and detail_url != fonte_url:
                det_lines.append(f"> - **Fonte oficial:** [{tipo_versao}]({fonte_url}) · [Página no portal CNMP]({detail_url})")
            else:
                det_lines.append(f"> - **Fonte oficial:** [{tipo_versao}]({fonte_url})")

        parts.append("## Detalhes do Ato Normativo\n\n" + "\n".join(det_lines))
        if pdf_fn_defs:
            parts.append("\n\n".join(pdf_fn_defs))

        page_body = "\n\n".join(parts)

        pending_pages.append((doc, quartz_fm, page_body))

    # 2b. Com os ids de todas as páginas conhecidos, "art. 8º da [Resolução ...](...)" ganha #art-8
    #     (somente se o id existir na página alvo) e as páginas são gravadas.
    for doc, quartz_fm, page_body in pending_pages:
        page_body, linked = link_article_fragments(page_body, doc["wiki_dir"], doc["wiki_rel"], art_anchors_by_rel)
        link_stats["art_anchor_links"] += linked
        out_path = WIKI_CONTENT_DIR / doc["wiki_rel"]
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(render_md_with_frontmatter(quartz_fm, page_body), encoding="utf-8", newline="\n")

    # 3. Gera índices por ano para todas as coleções ativas com documentos
    sorted_years_by_col: dict[str, list[str]] = {}
    for col_key in active_collections():
        col_docs = docs_by_col.get(col_key, [])
        if col_docs:
            sorted_years_by_col[col_key] = generate_collection_year_indexes(col_key, col_docs)
        else:
            # Mantém placeholder se a coleção ainda não foi carregada
            src_col_dir = ROOT_DIR / COLLECTIONS[col_key]["dir"]
            if src_col_dir.exists():
                dst_col_dir = WIKI_CONTENT_DIR / COLLECTIONS[col_key]["dir"]
                dst_col_dir.mkdir(parents=True, exist_ok=True)
                for src_md in sorted(src_col_dir.glob("*.md")):
                    shutil.copy2(src_md, dst_col_dir / src_md.name)

    # 3b. Legislação Estruturante: páginas planas por diploma + índice por bloco (A, B, C)
    ref_count = build_referencia_pages(WIKI_CONTENT_DIR) if referencia_enabled() else 0

    # 4. Árvore única "Resoluções por Área e Tema" (MPRJ: GPGJ + Conjuntas) em areas/<area>/<tema>.md
    area_helpers = AreaPageHelpers(
        slugify=slugify_tag,
        rel_link=rel_wiki_link,
        render=render_md_with_frontmatter,
        row_label=lambda d: format_short_table_label(d, include_collection=False),
        status_pill=lambda s: status_pill_html(s, short=True),
        escape_cell=escape_cell,
        split_multi=split_multi_taxonomy,
        format_date=format_date_br,
    )
    tema_pages = build_area_tema_pages(area_tree, area_helpers, WIKI_CONTENT_DIR)
    official_temas = area_tree.official_temas()

    # 5. Gera Índice Completo Multi-Acervo
    indice_lines = [
        f"Tabela completa dos **{len(all_docs_ordered)}** atos normativos indexados (Resoluções GPGJ, Resoluções Conjuntas MPRJ e Atos do CNMP).",
        "",
        "| Acervo / Ato | Data | Status | Área / Categoria | Tema | Ementa |",
        "|---|---|---|---|---|---|",
    ]
    for d in all_docs_ordered:
        fm = d["fm"]
        lbl = format_short_table_label(d, include_collection=True)
        indice_lines.append(
            f"| [{lbl}](./{d['wiki_rel']}) | "
            f"{escape_cell(format_date_br(str(fm.get('data_publicacao') or '')))} | "
            f"{status_pill_html(str(fm.get('status') or 'vigente'), short=True)} | "
            f"{escape_cell(str(fm.get('area') or '-'))} | "
            f"{escape_cell('; '.join(canonical_temas(split_multi_taxonomy(str(fm.get('tema') or '')))) or '-')} | "
            f"{escape_cell(str(fm.get('ementa') or ''))} |"
        )
    (WIKI_CONTENT_DIR / "indice.md").write_text(
        render_md_with_frontmatter(
            {"title": "Índice Completo do Acervo", "description": "Tabela unificada de todas as Resoluções GPGJ, Conjuntas MPRJ e Atos do CNMP."},
            "\n".join(indice_lines),
        ),
        encoding="utf-8",
        newline="\n",
    )

    # 6. Gera Página Inicial Multi-Acervo
    total_alt = relacoes.get("total_relacoes_altera", 0)
    total_rev = relacoes.get("total_relacoes_revoga", 0)
    gpgj_docs = docs_by_col.get("gpgj", [])
    conj_docs = docs_by_col.get("conjuntas", [])
    cnmp_docs = docs_by_col.get("cnmp", [])
    gpgj_years = sorted_years_by_col.get("gpgj", [])

    def _year_range(col_docs: list[dict[str, Any]]) -> str:
        yrs = [int(d["ano"]) for d in col_docs if d["ano"].isdigit()]
        return f"{min(yrs)}–{max(yrs)}" if yrs else "-"

    recent_gpgj_rows = [
        f"| [{format_short_table_label(d)}](./{d['wiki_rel']}) | "
        f"{escape_cell(format_date_br(str(d['fm'].get('data_publicacao') or '')))} | "
        f"{status_pill_html(str(d['fm'].get('status') or 'vigente'), short=True)} | "
        f"{escape_cell(str(d['fm'].get('ementa') or ''))} |"
        for d in gpgj_docs[:10]
    ]
    recent_cnmp_rows = [
        f"| [{format_short_table_label(d)}](./{d['wiki_rel']}) | "
        f"{escape_cell(format_date_br(str(d['fm'].get('data_publicacao') or '')))} | "
        f"{status_pill_html(str(d['fm'].get('status') or 'vigente'), short=True)} | "
        f"{escape_cell(str(d['fm'].get('ementa') or ''))} |"
        for d in cnmp_docs[:5]
    ]

    area_links = [
        f"- [{area_name}](./{area_tree.area_index_rel(area_name)}) ({len(area_tree.by_area[area_name])} atos)"
        for area_name in area_tree.sorted_areas()
    ]
    # Principais temas: link para a página do tema na área principal, com a contagem DAQUELA página
    tema_main = {t: area_tree.main_area(t) for t in official_temas}
    top_temas = sorted(
        official_temas,
        key=lambda t: (-len(area_tree.by_area_tema[tema_main[t]][t]), slugify_tag(t)),
    )[:12]
    tema_quick = " · ".join(
        f"[{t}](./{area_tree.tema_rel(tema_main[t], t)}) ({len(area_tree.by_area_tema[tema_main[t]][t])})"
        for t in top_temas
    )
    year_quick = " · ".join(f"[{y}](./resolucoes/{y}/index.md)" for y in gpgj_years[:12])

    acervos_table = [
        "| Acervo | Total | Período | Vigentes | Alteradas | Exauridas | Revogadas |",
        "|---|---:|---|---:|---:|---:|---:|",
        f"| [Resoluções GPGJ (MPRJ)](./resolucoes/index.md) | **{len(gpgj_docs)}** | {_year_range(gpgj_docs)} | {status_by_col['gpgj']['vigente']} | {status_by_col['gpgj']['alterada']} | {status_by_col['gpgj']['exaurida']} | {status_by_col['gpgj']['revogada']} |",
        f"| [Resoluções Conjuntas GPGJ/CGMP (MPRJ)](./conjuntas/index.md) | **{len(conj_docs)}** | {_year_range(conj_docs)} | {status_by_col['conjuntas']['vigente']} | {status_by_col['conjuntas']['alterada']} | {status_by_col['conjuntas']['exaurida']} | {status_by_col['conjuntas']['revogada']} |",
        f"| [Atos e Normas do CNMP](./cnmp/index.md) | **{len(cnmp_docs)}** | {_year_range(cnmp_docs)} | {status_by_col['cnmp']['vigente']} | {status_by_col['cnmp']['alterada']} | {status_by_col['cnmp']['exaurida']} | {status_by_col['cnmp']['revogada']} |",
    ]

    home_sections = [
        "# Acervo Normativo MPRJ + CNMP",
        "",
        "> [!warning] Aviso legal — Projeto independente",
        "> Esta wiki é uma **iniciativa independente** de organização de dados públicos em formato aberto, **sem vínculo oficial com o Ministério Público do Estado do Rio de Janeiro (MPRJ) nem com o Conselho Nacional do Ministério Público (CNMP)**, desenvolvida por **Gustavo C. Simão**. O texto com validade jurídica é sempre o publicado nos portais oficiais do [MPRJ](https://www.mprj.mp.br/servicos/consulta-juridica/resolucoes/consulta-de-resolucoes), do [CNMP](https://www.cnmp.mp.br/portal/atos-e-normas-separador/atos-e-normas) e nos respectivos Diários Oficiais.",
        "",
        "## Panorama do Acervo",
        "",
        f"- **Total de atos normativos:** **{len(all_docs_ordered)}** em 3 acervos oficiais integrados",
        f"- **Situação geral:** {status_pill_html('vigente', short=True, count=status_counter['vigente'], href='./tags/status/vigente.html', title='Filtrar atos com status Vigente')}"
        f'<span class="res-status-sep" aria-hidden="true">|</span>'
        f"{status_pill_html('alterada', short=True, count=status_counter['alterada'], href='./tags/status/alterada.html', title='Filtrar atos com status Alterada')}"
        f'<span class="res-status-sep" aria-hidden="true">|</span>'
        f"{status_pill_html('exaurida', short=True, count=status_counter['exaurida'], href='./tags/status/exaurida.html', title='Filtrar atos com status Exaurida')}"
        f'<span class="res-status-sep" aria-hidden="true">|</span>'
        f"{status_pill_html('revogada', short=True, count=status_counter['revogada'], href='./tags/status/revogada.html', title='Filtrar atos com status Revogada')}",
        f"- **Grafo normativo:** **{total_alt}** alterações e **{total_rev}** revogações mapeadas bidirecionalmente (+ **{link_stats['pdf_links_converted'] + link_stats['plaintext_autolinked']}** remissões internas navegáveis, incluindo **{link_stats['cross_collection_links']}** links cruzados entre acervos)",
        "- **Busca e Assistente IA:** use a busca na lateral esquerda (`Ctrl+K`) ou o botão **Assistente IA** no canto inferior direito (com sua própria chave de API).",
        "",
        *acervos_table,
        "",
        "## Navegação Rápida",
        "",
        "- [Índice Completo (todos os acervos)](./indice.md)",
        "- [Resoluções GPGJ por Ano](./resolucoes/index.md) · [Resoluções Conjuntas MPRJ](./conjuntas/index.md) · [Atos do CNMP](./cnmp/index.md)",
        "- [Navegar por Área e Tema (MPRJ)](./areas/index.md)",
        (
            f"- [Legislação Estruturante](./referencia-base/index.md) — **{ref_count}** diplomas com texto compilado oficial; "
            f"**{link_stats['referencia_links_rewritten'] + link_stats['referencia_plaintext']}** citações nas resoluções levam ao diploma "
            f"(**{link_stats['referencia_anchor_links']}** direto no artigo citado)"
            if ref_count
            else "- **Em preparação:** [Legislação Estruturante](./referencia-base/index.md)"
        ),
        "",
        f"**Anos recentes (GPGJ):** {year_quick} · [ver todos](./resolucoes/index.md)",
        "",
        f"**Principais temas (MPRJ):** {tema_quick} · [ver todos os {len(official_temas)} temas](./areas/index.md#temas)",
        "",
        "## Áreas Temáticas (MPRJ)",
        "",
        *area_links,
        "",
        "## 10 Resoluções GPGJ Mais Recentes",
        "",
        "| Nº | Publicação | Status | Ementa |",
        "|---|---|---|---|",
        *recent_gpgj_rows,
    ]

    if recent_cnmp_rows:
        home_sections.extend(
            [
                "",
                "## 5 Atos Mais Recentes do CNMP",
                "",
                "| Ato | Publicação | Status | Ementa |",
                "|---|---|---|---|",
                *recent_cnmp_rows,
            ]
        )

    (WIKI_CONTENT_DIR / "index.md").write_text(
        render_md_with_frontmatter(
            {
                "title": "Resoluções MPRJ + CNMP",
                "description": "Acervo público, pesquisável e autoatualizável das Resoluções GPGJ, Resoluções Conjuntas MPRJ e Atos do CNMP em Markdown.",
            },
            "\n".join(home_sections),
        ),
        encoding="utf-8",
        newline="\n",
    )

    print(
        f"Wiki content gerado em site/content/: {len(all_docs_ordered)} atos "
        f"(gpgj={len(gpgj_docs)}, conjuntas={len(conj_docs)}, cnmp={len(cnmp_docs)}) | "
        f"links PDF convertidos={link_stats['pdf_links_converted']}, menções auto-linkadas={link_stats['plaintext_autolinked']}, "
        f"links cruzados={link_stats['cross_collection_links']}, links mesclados={link_stats['split_links_merged']}, "
        f"vazamentos aparados={link_stats['bleeding_links_trimmed']}, vazamentos limpos={link_stats['bleeding_links_unwrapped']}, "
        f"autorreferências limpas={link_stats['self_links_unwrapped']}, detalhes reconstruídos={link_stats['detalhes_reconstructed']}, "
        f"headings promovidos={link_stats['headings_promoted']}, notas de título={link_stats['title_footnotes_linked']}, "
        f"cabeçalhos PDF removidos={link_stats['pdf_page_headers_removed']}, parágrafos reagrupados={link_stats['broken_paragraphs_rejoined']}, temas={len(official_temas)}, páginas de tema por área={tema_pages} | "
        f"referencia-base: diplomas={ref_count}, links oficiais convertidos={link_stats['referencia_links_rewritten']}, "
        f"menções auto-linkadas={link_stats['referencia_plaintext']}, com #art-X={link_stats['referencia_anchor_links']}, "
        f"âncoras inexistentes (fallback topo)={link_stats['referencia_anchor_fallbacks']} | "
        f"resoluções: âncoras de artigo={link_stats['art_anchors_injected']}, links com #art-X={link_stats['art_anchor_links']} | "
        f"links de leis reposicionados: recortados={link_stats['reanchor_trimmed']}, estendidos={link_stats['reanchor_extended']}, "
        f"movidos para a citação certa={link_stats['reanchor_moved']}, URLs trocadas={link_stats['reanchor_url_swapped']}, "
        f"mantidos por divergência={link_stats['reanchor_mismatch_kept']}, identidades aprendidas={reanchor_learned}.",
        flush=True,
    )
    return 0


def main() -> int:
    return build_wiki_content()


if __name__ == "__main__":
    sys.exit(main())
