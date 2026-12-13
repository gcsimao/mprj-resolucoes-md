"""Legislação Estruturante (`referencia-base/`): catálogo, decodificação e conversão HTML → Markdown.

Fontes oficiais: Planalto (FrontPage, cp1252 sem charset declarado; Lei 11.340 em UTF-16LE com BOM)
e ALERJ (Lotus Notes, ISO-8859-1). Ver docs/DISCOVERY.md §8.

Regras de conversão:
- Tachados (`<s>`, `<strike>`, `<del>`, `text-decoration: line-through`) viram `~~...~~` (Modo Leitura Limpa).
- Apenas Livro/Parte/Título/Capítulo/Seção/Subseção, ADCT e Anexos viram headings Markdown.
- Cada artigo recebe uma âncora inline `<span id="art-N" class="mgp-ref-art-anchor"></span>` no início do
  próprio parágrafo (sem virar heading no TOC). Na ALERJ, quando o mesmo artigo aparece tachado
  (redação anterior) e vigente, a âncora vai na primeira ocorrência não tachada.
- Tabelas de conteúdo (>= 2 linhas com >= 2 células preenchidas) viram tabelas Markdown; tabelas de
  layout são achatadas em parágrafos.
"""

from __future__ import annotations

import codecs
import hashlib
import re
import unicodedata
from typing import Any

from bs4 import BeautifulSoup, NavigableString, Tag

from common import REFERENCIA_CATALOG_PATH, load_json

# Sentinelas internas (nunca presentes no texto oficial)
S_ON = "\x01"
S_OFF = "\x02"
CENTER = "\x03"
TABLE = "\x04"

BLOCK_TAGS = {
    "p", "div", "li", "ul", "ol", "tr", "h1", "h2", "h3", "h4", "h5", "h6",
    "blockquote", "center", "dl", "dt", "dd", "pre", "address", "section", "article", "body", "html",
}
DROP_TAGS = {"script", "style", "head", "title", "meta", "link", "noscript", "map", "area", "img", "iframe", "form", "input", "button", "select"}
STRIKE_TAGS = {"s", "strike", "del"}

ART_LINE_RE = re.compile(
    r"^(?P<lead>(?:~~)?\s*(?:\*+\s*)?(?:~~)?\s*)Art(?:igo)?\.?\s*(?P<num>\d{1,4})(?:[-–](?P<suf>[A-Z])(?![A-Za-zÀ-ÿ]))?\s*[º°o]?(?![A-Za-zÀ-ÿ\d])",
)
HEADING_RULES: list[tuple[str, re.Pattern[str]]] = [
    ("livro", re.compile(r"^LIVRO\s+[IVXLC]+\b", re.IGNORECASE)),
    ("parte", re.compile(r"^PARTE\s+(?:GERAL|ESPECIAL|[IVXLC]+)\b", re.IGNORECASE)),
    ("titulo", re.compile(r"^T[IÍ]TULO\s+(?:[IVXLC]+|[ÚU]NICO)\b", re.IGNORECASE)),
    ("capitulo", re.compile(r"^CAP[IÍ]TULO\s+(?:[IVXLC]+(?:-[A-Z])?|[ÚU]NICO)\b", re.IGNORECASE)),
    ("secao", re.compile(r"^SE[ÇC][ÃA]O\s+(?:[IVXLC]+(?:-[A-Z])?|[ÚU]NICA)\b", re.IGNORECASE)),
    ("subsecao", re.compile(r"^SUBSE[ÇC][ÃA]O\s+(?:[IVXLC]+(?:-[A-Z])?|[ÚU]NICA)\b", re.IGNORECASE)),
]
HEADING_RANK = ["livro", "parte", "titulo", "capitulo", "secao", "subsecao"]
ADCT_RE = re.compile(r"^ATO\s+DAS\s+DISPOSI[ÇC][ÕO]ES\s+CONSTITUCIONAIS\s+TRANSIT[ÓO]RIAS\b", re.IGNORECASE)
ANEXO_RE = re.compile(r"^ANEXO(?:\s+(?:[IVXLC]+|[ÚU]NICO|[A-Z]))?\b")
START_RE = re.compile(
    r"^(?:PRE[ÂA]MBULO\b|N[óo]s,\s+representantes|O\s+PRESIDENTE\s+DA\s+REP|A\s+PRESIDENTA\s+DA\s+REP|"
    r"O\s+VICE-PRESIDENTE|O\s+GOVERNADOR|A\s+GOVERNADORA|O\s+Governador\s+do\s+Estado|A\s+Governadora\s+do\s+Estado|"
    r"O\s+PRESIDENTE\s+DA\s+ASSEMBL|Fa[çc]o\s+saber|O\s+CONGRESSO\s+NACIONAL|Art\.?\s*1\s*[º°o]?)",
)
EMENTA_VERB_RE = re.compile(
    r"^(?:Disp[õo]e|Institui|Aprova|Estabelece|Regula|Regulamenta|Cria|Disciplina|Altera|Estatui|Define|Organiza)\b",
    re.IGNORECASE,
)
END_RE = re.compile(
    r"^(?:Ficha\s+T[ée]cnica\b|Hide\s+details|Show\s+details|"
    r"Projeto\s+de\s+Lei\s+n|Autoria\b|Mensagem\s+n)",
    re.IGNORECASE,
)
NOISE_LINE_RE = re.compile(
    r"^(?:Este\s+texto\s+n[ãa]o\s+substitui.*|Vig[êe]ncia|Mensagem\s+de\s+veto|Regulamento|Regulamenta[çc][ãa]o|Texto\s+compilado|Texto\s+original|"
    r"Convers[ãa]o\s+da\s+Medida\s+Provis[óo]ria.*|Produ[çc][ãa]o\s+de\s+efeitos|Vide\s+.*|Presid[êe]ncia\s+da\s+Rep[úu]blica|"
    r"Casa\s+Civil|Secretaria[- ]Geral|Subchefia\s+para\s+Assuntos\s+Jur[íi]dicos|Secretaria\s+Especial\s+para\s+Assuntos\s+Jur[íi]dicos)\s*$",
    re.IGNORECASE,
)
MOJIBAKE_RE = re.compile(r"Ã[§£¡©³ºª\x80-\xbf]|Â[º°ª§]")


# ---------------------------------------------------------------------------
# Catálogo
# ---------------------------------------------------------------------------
def load_catalog() -> list[dict[str, Any]]:
    """Carrega `data/referencia_catalog.json` (lista ordenada de diplomas)."""
    data = load_json(REFERENCIA_CATALOG_PATH, {})
    return list(data.get("diplomas") or [])


def catalog_by_slug() -> dict[str, dict[str, Any]]:
    return {d["slug"]: d for d in load_catalog()}


# ---------------------------------------------------------------------------
# Decodificação
# ---------------------------------------------------------------------------
def decode_html(raw: bytes, content_type: str = "") -> str:
    """Decodifica HTML oficial: BOM → charset do header → <meta charset> → UTF-8 estrito → cp1252."""
    if raw.startswith(codecs.BOM_UTF8):
        return raw[len(codecs.BOM_UTF8):].decode("utf-8", "replace")
    if raw.startswith(codecs.BOM_UTF16_LE) or raw.startswith(codecs.BOM_UTF16_BE):
        # A Lei 11.340 no Planalto traz espaços em 1 byte após </html> (lixo "†††…�" ao decodificar UTF-16)
        text16 = raw.decode("utf-16", "replace")
        return re.sub(r"(</html\s*>)[\s\S]*$", r"\1", text16, flags=re.IGNORECASE)
    m = re.search(r"charset=([\w-]+)", content_type or "", re.IGNORECASE)
    enc = m.group(1) if m else None
    if not enc:
        mm = re.search(rb"<meta[^>]+charset=[\"']?([\w-]+)", raw[:6000], re.IGNORECASE)
        enc = mm.group(1).decode("ascii", "ignore") if mm else None
    if enc:
        enc_l = enc.lower()
        # ISO-8859-1 declarado costuma ser cp1252 na prática (aspas/travessões 0x80-0x9F)
        if enc_l in ("iso-8859-1", "latin-1", "latin1", "us-ascii"):
            enc = "cp1252"
        try:
            return raw.decode(enc, "replace")
        except LookupError:
            pass
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("cp1252", "replace")


# ---------------------------------------------------------------------------
# HTML → linhas lógicas (com sentinelas de tachado, centralização e tabela)
# ---------------------------------------------------------------------------
def _is_strike(tag: Tag) -> bool:
    if tag.name in STRIKE_TAGS:
        return True
    style = str(tag.get("style") or "").lower().replace(" ", "")
    return "text-decoration:line-through" in style or "text-decoration-line:line-through" in style


def _is_center(tag: Tag) -> bool:
    if tag.name == "center":
        return True
    align = str(tag.get("align") or "").lower()
    style = str(tag.get("style") or "").lower().replace(" ", "")
    return align == "center" or "text-align:center" in style


def _cell_text(cell: Tag) -> str:
    out: list[str] = []
    _Walker(out).walk(cell)
    txt = "".join(out).replace(CENTER, "")
    txt = re.sub(r"\s+", " ", txt).strip()
    return txt


class _Walker:
    def __init__(self, out: list[str]) -> None:
        self.out = out
        self.strike_depth = 0
        self.center_depth = 0

    def _newline(self) -> None:
        self.out.append("\n")
        if self.center_depth:
            self.out.append(CENTER)

    def walk(self, node: Any) -> None:
        if isinstance(node, NavigableString):
            if node.__class__.__name__ in ("Comment", "Doctype", "Declaration", "ProcessingInstruction", "CData"):
                return
            # Quebras de linha do código-fonte não são quebras de parágrafo (só <br> e blocos são)
            self.out.append(re.sub(r"[\r\n]+", " ", str(node)))
            return
        if not isinstance(node, Tag):
            return
        name = (node.name or "").lower()
        if name in DROP_TAGS:
            return
        if name == "br":
            self._newline()
            return
        if name == "table":
            self._table(node)
            return
        is_block = name in BLOCK_TAGS
        is_center = _is_center(node)
        is_strike = _is_strike(node)
        if is_center:
            self.center_depth += 1
        if is_block:
            self._newline()
        if is_strike:
            if self.strike_depth == 0:
                self.out.append(S_ON)
            self.strike_depth += 1
        for child in node.children:
            self.walk(child)
        if is_strike:
            self.strike_depth -= 1
            if self.strike_depth == 0:
                self.out.append(S_OFF)
        if is_block:
            self._newline()
        if is_center:
            self.center_depth -= 1

    def _table(self, table: Tag) -> None:
        if table.find("table"):
            # Tabela de layout aninhada: achata
            for child in table.children:
                self.walk(child)
            return
        rows: list[list[str]] = []
        for tr in table.find_all("tr"):
            cells = [_cell_text(c) for c in tr.find_all(["td", "th"])]
            rows.append(cells)
        dense = [r for r in rows if sum(1 for c in r if c) >= 2]
        if len(dense) >= 2:
            width = max(len(r) for r in dense)
            norm = [r + [""] * (width - len(r)) for r in dense]
            md = ["| " + " | ".join(c.replace("|", "\\|") for c in norm[0]) + " |", "|" + " --- |" * width]
            for r in norm[1:]:
                md.append("| " + " | ".join(c.replace("|", "\\|") for c in r) + " |")
            self.out.append("\n" + TABLE + "⁣".join(md) + "\n")
            return
        for tr in table.find_all("tr"):
            for cell in tr.find_all(["td", "th"]):
                self._newline()
                for child in cell.children:
                    self.walk(child)
                self._newline()


def html_to_lines(html: str, fonte_orgao: str) -> list[str]:
    """Converte o HTML oficial em linhas lógicas (parágrafos) com sentinelas."""
    soup = BeautifulSoup(html, "html.parser")
    # Documento inteiro (não só <body>): o ECA no Planalto fecha </body></html> no meio do texto.
    root: Any = soup
    if fonte_orgao == "ALERJ":
        # O texto útil da ALERJ começa após a âncora _Section1 ("Texto da Lei ... [Em Vigor]")
        anchor = soup.find("a", attrs={"name": "_Section1"})
        if anchor is not None:
            container = soup.new_tag("div")
            for sib in list(anchor.next_siblings):
                if isinstance(sib, Tag) and sib.name == "a" and str(sib.get("name") or "").startswith("_Section") and sib.get("name") != "_Section1":
                    break
                container.append(sib.extract() if isinstance(sib, Tag) else NavigableString(str(sib)))
            root = container
    out: list[str] = []
    _Walker(out).walk(root)
    text = "".join(out).replace("\r", "")
    lines: list[str] = []
    for raw_line in text.split("\n"):
        centered = CENTER in raw_line
        line = raw_line.replace(CENTER, "")
        if line.startswith(TABLE):
            lines.append(line.replace("⁣", "\n"))
            continue
        line = line.replace("\xa0", " ").replace("​", "")
        line = re.sub(r"[ \t\f\v]+", " ", line)
        # Normaliza sentinelas de tachado: sem espaços internos, sem pares vazios, funde adjacentes
        line = re.sub(f"{S_OFF}(\\s*){S_ON}", r"\1", line)
        line = re.sub(f"{S_ON}\\s*{S_OFF}", " ", line)
        line = re.sub(f"{S_ON}(\\s+)", r"\1" + S_ON, line)
        line = re.sub(f"(\\s+){S_OFF}", S_OFF + r"\1", line)
        line = line.strip()
        if not line.replace(S_ON, "").replace(S_OFF, "").strip():
            continue
        lines.append((CENTER if centered else "") + line)
    return lines


def _plain(line: str) -> str:
    return line.replace(CENTER, "").replace(S_ON, "").replace(S_OFF, "").strip()


def _fully_struck(line: str) -> bool:
    body = line.replace(CENTER, "").strip()
    return body.startswith(S_ON) and body.endswith(S_OFF) and body.count(S_ON) == 1


def _starts_struck(line: str) -> bool:
    return line.replace(CENTER, "").lstrip().startswith(S_ON)


def slice_useful(lines: list[str]) -> tuple[list[str], str]:
    """Recorta o trecho útil (do preâmbulo/Art. 1º até o fim) e extrai a ementa oficial."""
    start = None
    for i, ln in enumerate(lines):
        if START_RE.match(_plain(ln)):
            start = i
            break
    if start is None:
        start = 0
    ementa = ""
    title_idx = None
    for i in range(0, start):
        p = _plain(lines[i])
        if re.match(r"^(?:LEI|DECRETO|CONSTITUI[ÇC][ÃA]O)\b", p) and (re.search(r"N[º°o]|\d{4}", p)):
            title_idx = i
    if title_idx is not None:
        cands = [
            _plain(lines[j])
            for j in range(title_idx + 1, start)
            if not NOISE_LINE_RE.match(_plain(lines[j]))
            and len(_plain(lines[j])) > 25
            and not lines[j].startswith(TABLE)
            and not _plain(lines[j]).startswith("(")
        ]
        if cands:
            verbos = [c for c in cands if EMENTA_VERB_RE.match(c)]
            ementa = verbos[0] if verbos else max(cands, key=len)
            # Remove notas editoriais do Planalto ("(Redação dada ...)", "Vigência", "Regulamento"...)
            ementa = re.sub(r"\((?:Reda[çc][ãa]o|Vide|Inclu[íi]d|Vig[êe]ncia|Promulga|Regulamento)[^)]*\)", "", ementa)
            ementa = re.sub(r"(?:\s+(?:Vig[êe]ncia|Regulamento|Mensagem de veto|Texto compilado))+\s*$", "", ementa)
    body: list[str] = []
    for ln in lines[start:]:
        p = _plain(ln)
        if END_RE.match(p):
            break
        # Tabela de metadados da ALERJ (Projeto de Lei / Autoria / Data de publicação) encerra o texto
        if ln.startswith(TABLE) and re.search(r"Projeto de (?:Lei|Decreto)|\|\s*Autoria\s*\||Data de publica", ln):
            break
        if NOISE_LINE_RE.match(p) or re.fullmatch(r"[*\-_=\s]+", p):
            continue
        body.append(ln)
    return body, re.sub(r"\s+", " ", ementa).strip()


# ---------------------------------------------------------------------------
# Linhas → Markdown (headings, âncoras e escape)
# ---------------------------------------------------------------------------
def article_anchor(num: str, suf: str | None = None, adct: bool = False) -> str:
    """`Art. 130-A` → `art-130-a`; ADCT → `adct-art-N`."""
    base = f"art-{int(num)}" + (f"-{suf.lower()}" if suf else "")
    return f"adct-{base}" if adct else base


def normalize_planalto_fragment(fragment: str) -> str | None:
    """Normaliza fragmentos de links antigos do Planalto (`#art129`, `#art130a`, `#art1º`, `#art5§1`)."""
    frag = (fragment or "").strip().lstrip("#").lower()
    m = re.match(r"^(adct)?[-_]?art(?:igo)?[-_.]?(\d{1,4})(?:[º°o])?(?:[-_.]?([a-z])(?![a-z]))?", frag)
    if not m:
        m2 = re.search(r"artigo-(\d{1,4})$", frag)  # ex.: cf-88-parte-1-titulo-1-artigo-1
        return f"art-{int(m2.group(1))}" if m2 else None
    return article_anchor(m.group(2), m.group(3), adct=bool(m.group(1)))


# Títulos no padrão das resoluções: "Capítulo I — Das disposições gerais" (sem CAIXA ALTA),
# preservando numerais romanos, siglas e nomes próprios institucionais.
_HEAD_LABEL_RE = re.compile(
    r"^(LIVRO|PARTE|T[IÍ]TULO|CAP[IÍ]TULO|SE[ÇC][ÃA]O|SUBSE[ÇC][ÃA]O|ANEXO)\b\s*"
    r"((?:[IVXLC]+(?:\s*-\s*[A-Z](?![A-Za-zÀ-ÿ]))?|[ÚU]NIC[OA]|GERAL|ESPECIAL|[A-Z](?![A-Za-zÀ-ÿ]))\b)?\s*[-–—:.]?\s*(.*)$",
    re.IGNORECASE,
)
_HEAD_LABEL_WORD = {
    "livro": "Livro", "parte": "Parte", "titulo": "Título", "capitulo": "Capítulo",
    "secao": "Seção", "subsecao": "Subseção", "anexo": "Anexo",
}
_HEAD_ACRONYMS = frozenset({
    "ADCT", "CF", "CNJ", "CNMP", "MP", "MPU", "MPRJ", "SUS", "LGPD", "ECA", "OAB", "PIS", "PASEP",
    "FGTS", "ICMS", "IPI", "FUNDEB", "RJ", "TCU", "TCE", "STF", "STJ", "TSE", "TST", "STM", "ANPD", "CNPJ", "CPF",
})
_HEAD_PROPER_NAMES = [
    "Ato das Disposições Constitucionais Transitórias", "Conselho Nacional do Ministério Público",
    "Conselho Nacional de Justiça", "Conselho Superior do Ministério Público", "Ministério Público da União",
    "Ministério Público dos Estados", "Ministério Público do Distrito Federal e Territórios",
    "Ministério Público do Trabalho", "Ministério Público Militar", "Ministério Público Federal",
    "Ministério Público Eleitoral", "Ministério Público", "Procuradoria-Geral de Justiça",
    "Procuradoria-Geral da República", "Procurador-Geral de Justiça", "Procurador-Geral da República",
    "Corregedoria-Geral", "Colégio de Procuradores de Justiça", "Órgão Especial", "Procuradorias de Justiça",
    "Promotorias de Justiça", "Advocacia-Geral da União", "Defensoria Pública", "Supremo Tribunal Federal",
    "Superior Tribunal de Justiça", "Tribunal Superior do Trabalho", "Tribunal Superior Eleitoral",
    "Superior Tribunal Militar", "Tribunais Regionais Federais", "Tribunais Regionais do Trabalho",
    "Tribunais Regionais Eleitorais", "Tribunal de Contas da União", "Tribunais de Contas", "Tribunal de Contas",
    "Juízes Federais", "Congresso Nacional", "Senado Federal", "Câmara dos Deputados", "Presidente da República",
    "Vice-Presidente da República", "Ministros de Estado", "Conselho da República", "Conselho de Defesa Nacional",
    "Poder Executivo", "Poder Legislativo", "Poder Judiciário", "Forças Armadas", "Distrito Federal",
    "Estado do Rio de Janeiro", "Rio de Janeiro", "Assembleia Legislativa", "Sistema Único de Saúde",
    "Sistema Financeiro Nacional", "Sistema Tributário Nacional", "Autoridade Nacional de Proteção de Dados",
    "República Federativa do Brasil", "Estado de Defesa", "Estado de Sítio", "União", "Estados", "Estado",
    "Municípios", "Territórios", "Brasil",
]
_HEAD_PROPER_RES = [
    (re.compile(r"(?<![\wÀ-ÿ])" + re.escape(n.lower()).replace(r"\ ", r"\s+") + r"(?![\wÀ-ÿ])", re.IGNORECASE), n)
    for n in _HEAD_PROPER_NAMES
]


def _sentence_case(text: str) -> str:
    words = re.split(r"(\s+)", text.strip())
    out: list[str] = []
    first = True
    for w in words:
        if not w or w.isspace():
            out.append(w)
            continue
        core = re.sub(r"^[^\wÀ-ÿ]+|[^\wÀ-ÿ]+$", "", w)
        if core.upper() in _HEAD_ACRONYMS or (len(core) > 1 and re.fullmatch(r"[IVXLC]+", core) and core.isupper()):
            out.append(w.replace(core, core.upper()))
        else:
            low = w.lower()
            if first:
                low = re.sub(r"[a-zà-ÿ]", lambda m: m.group(0).upper(), low, count=1)
            out.append(low)
        first = False
    s = "".join(out)
    for rx, name in _HEAD_PROPER_RES:
        s = rx.sub(lambda m, n=name: (n if m.start() else n[0].upper() + n[1:]), s)
    return s


def format_heading(title: str) -> str:
    """`CAPÍTULO I — DAS DISPOSIÇÕES GERAIS` / `Seção II - Dos Atos de Improbidade` → padrão das resoluções."""
    t = re.sub(r"\s+", " ", title).strip()
    m = _HEAD_LABEL_RE.match(t)
    if not m:
        return _sentence_case(t)
    word = _HEAD_LABEL_WORD[fold_text(m.group(1))]
    num = (m.group(2) or "").strip()
    if num:
        num = re.sub(r"\s*-\s*", "-", num)
        num = num.lower() if fold_text(num) in ("unico", "unica", "geral", "especial") else num.upper()
    rest = re.sub(r"^[-–—:.\s]+", "", m.group(3) or "")
    label = f"{word} {num}".strip()
    return f"{label} — {_sentence_case(rest)}" if rest else label


def _escape_md(text: str) -> str:
    text = text.replace("\\", "\\\\").replace("<", "&lt;").replace(">", "&gt;")
    text = re.sub(r"([*_`\[\]])", r"\\\1", text)
    text = re.sub(r"^(\d+)\.(\s)", r"\1\\.\2", text)
    text = re.sub(r"^([#+\-])(\s)", r"\\\1\2", text)
    return text


def _render_inline(line: str) -> str:
    body = line.replace(CENTER, "")
    parts = re.split(f"({S_ON}|{S_OFF})", body)
    out: list[str] = []
    for part in parts:
        if part == S_ON or part == S_OFF:
            out.append("~~")
        else:
            out.append(_escape_md(part))
    rendered = "".join(out)
    rendered = re.sub(r"~~\s*~~", "", rendered)
    return rendered.strip()


def lines_to_markdown(lines: list[str]) -> tuple[str, list[str]]:
    """Gera o corpo Markdown e a lista ordenada de âncoras de artigos."""
    # 1. Classifica headings
    kinds: list[str | None] = [None] * len(lines)
    adct_flags: list[bool] = [False] * len(lines)
    in_adct = False
    present: set[str] = set()
    for i, ln in enumerate(lines):
        if ln.startswith(TABLE):
            adct_flags[i] = in_adct
            continue
        p = _plain(ln)
        if not _fully_struck(ln) and len(p) <= 160:
            if ADCT_RE.match(p):
                kinds[i] = "adct"
                in_adct = True
            elif ANEXO_RE.match(p) and (ln.startswith(CENTER) or p.isupper()) and len(p) <= 80:
                kinds[i] = "anexo"
                in_adct = False
            else:
                for key, rx in HEADING_RULES:
                    if rx.match(p):
                        kinds[i] = key
                        present.add(key)
                        break
        adct_flags[i] = in_adct
    level_of = {k: min(2 + idx, 5) for idx, k in enumerate([k for k in HEADING_RANK if k in present])}

    # 2. Âncoras de artigos (primeira ocorrência não tachada vence)
    cands: dict[str, list[tuple[int, bool]]] = {}
    for i, ln in enumerate(lines):
        if kinds[i] or ln.startswith(TABLE):
            continue
        m = ART_LINE_RE.match(_render_inline(ln).replace("\\", ""))
        if not m:
            continue
        aid = article_anchor(m.group("num"), m.group("suf"), adct_flags[i])
        cands.setdefault(aid, []).append((i, _starts_struck(ln)))
    anchor_at: dict[int, str] = {}
    for aid, occ in cands.items():
        live = [i for i, struck in occ if not struck]
        anchor_at[(live or [occ[0][0]])[0]] = aid
    anchors_order = [anchor_at[i] for i in sorted(anchor_at)]

    # 3. Renderiza
    out: list[str] = []
    i = 0
    while i < len(lines):
        ln = lines[i]
        kind = kinds[i]
        if ln.startswith(TABLE):
            out.append(ln[len(TABLE):].strip())
            i += 1
            continue
        if kind:
            title = _plain(ln)
            # Nome do Título/Capítulo na linha seguinte (centralizada ou curta sem ser artigo)
            if i + 1 < len(lines) and not kinds[i + 1] and not lines[i + 1].startswith(TABLE):
                nxt = lines[i + 1]
                np_ = _plain(nxt)
                if (
                    len(np_) <= 140
                    and not ART_LINE_RE.match(np_)
                    and not re.match(r"^(?:[IVXLC]+\s*[-–]|§|Par[áa]grafo|\d+[.)]|[a-z]\))", np_)
                    and not np_.endswith((";", ":"))
                    and not _fully_struck(nxt)
                    and (nxt.startswith(CENTER) or np_.isupper() or (ln.startswith(CENTER) and len(np_) <= 90))
                ):
                    title = f"{title} — {np_}"
                    i += 1
            level = 2 if kind in ("adct", "anexo") else level_of.get(kind, 4)
            out.append(f"{'#' * level} {_escape_md(format_heading(title))}")
            i += 1
            continue
        rendered = _render_inline(ln)
        if i in anchor_at:
            rendered = f'<span id="{anchor_at[i]}" class="mgp-ref-art-anchor"></span>{rendered}'
        out.append(rendered)
        i += 1
    body = "\n\n".join(x for x in out if x.strip())
    return body.strip() + "\n", anchors_order


def content_hash(lines: list[str]) -> str:
    """SHA-256 do texto útil normalizado (sem sentinelas de layout)."""
    norm = "\n".join(re.sub(r"\s+", " ", _plain(ln)) for ln in lines)
    return hashlib.sha256(norm.encode("utf-8")).hexdigest()


def convert_reference_html(raw: bytes, content_type: str, fonte_orgao: str) -> dict[str, Any]:
    """Pipeline completo: bytes oficiais → {markdown, anchors, ementa, hash}."""
    html = decode_html(raw, content_type)
    lines = html_to_lines(html, fonte_orgao)
    useful, ementa = slice_useful(lines)
    body, anchors = lines_to_markdown(useful)
    return {
        "markdown": body,
        "anchors": anchors,
        "ementa": ementa,
        "hash": content_hash(useful),
        "n_lines": len(useful),
    }


def fold_text(text: str) -> str:
    """Minúsculas sem acento preservando o comprimento (1 caractere → 1 caractere)."""
    out = []
    for ch in text:
        d = unicodedata.normalize("NFD", ch)
        out.append((d[0] if d else ch).lower() if len(d[0].lower()) == 1 else ch)
    return "".join(out)


def has_mojibake(text: str) -> bool:
    return bool(MOJIBAKE_RE.search(text)) or "�" in text


# ---------------------------------------------------------------------------
# Build: data/raw/referencia/<slug>.html → referencia-base/<slug>.md
# ---------------------------------------------------------------------------
def build_referencia_markdown(only_slugs: set[str] | None = None) -> tuple[int, int, int]:
    """Gera `referencia-base/<slug>.md` a partir do HTML bruto. Retorna (gerados, inalterados, sem_raw).

    Diplomas sem HTML bruto (ex.: falha de rede na coleta) preservam o `.md` existente.
    HTML bruto desatualizado também: se o hash do texto convertido diferir do `hash_conteudo`
    versionado em `data/state_referencia.json` (ex.: o sync da nuvem baixou versão nova e o
    `data/raw/` local, fora do Git, ficou com a antiga), o `.md` não é regravado (BUG-013).
    """
    from common import collection_dir, dump_frontmatter, raw_dir_for, state_path_for, write_text_if_changed

    state = load_json(state_path_for("referencia"), {})
    out_dir = collection_dir("referencia")
    out_dir.mkdir(parents=True, exist_ok=True)
    raw_dir = raw_dir_for("referencia")
    built = same = missing = stale = 0
    for d in load_catalog():
        slug = d["slug"]
        if only_slugs and slug not in only_slugs:
            continue
        raw_path = raw_dir / f"{slug}.html"
        st = state.get(slug) or {}
        if not raw_path.exists() or not st:
            missing += 1
            continue
        conv = convert_reference_html(raw_path.read_bytes(), str(st.get("content_type") or ""), d["fonte_orgao"])
        expected = str(st.get("hash_conteudo") or "")
        if expected and conv["hash"] != expected:
            stale += 1
            print(
                f"  [referencia aviso] HTML bruto local desatualizado para {slug} "
                "(difere do state versionado): .md preservado. Rode o sync para atualizar data/raw/.",
                flush=True,
            )
            continue
        ementa = str(d.get("ementa") or conv["ementa"] or d["titulo"])
        fm = {
            "colecao": "referencia",
            "tipo_ato": d["tipo_ato"],
            "numero": d["numero"],
            "ano": d["ano"],
            "titulo": d["titulo"],
            "apelido": d["apelido"],
            "esfera": d["esfera"],
            "bloco": d["bloco"],
            "status": "vigente",
            "ementa": ementa,
            "texto_compilado": True,
            "fonte_orgao": d["fonte_orgao"],
            "fonte_url": d["fonte_url"],
            "hash_origem": conv["hash"],
        }
        orgao = "Planalto" if d["fonte_orgao"] == "Planalto" else "ALERJ"
        header = (
            f"# {d['titulo']}\n\n"
            f"> **Texto oficial:** [{orgao}]({d['fonte_url']}) · reprodução para consulta; "
            "em caso de divergência, prevalece o texto publicado na fonte oficial.\n\n"
        )
        changed = write_text_if_changed(out_dir / f"{slug}.md", dump_frontmatter(fm, header + conv["markdown"]))
        if changed:
            built += 1
        else:
            same += 1
    print(
        f"Resumo build_md [referencia]: gerados_ou_atualizados={built}, inalterados={same}, "
        f"raw_ausente={missing}, raw_desatualizado={stale}",
        flush=True,
    )
    return built, same, missing + stale
