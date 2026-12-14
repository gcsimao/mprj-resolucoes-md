"""Reposiciona links externos de leis que "vazaram" na conversão do PDF (span-bleed do pymupdf4llm).

No PDF original o retângulo do link cobre a citação, mas a conversão grava o link sobre a LINHA inteira
(ou só sobre o pedaço da citação que caiu na linha seguinte). Exemplos reais:

    Lei nº 2.882, de 05 de [janeiro de 1998, e no Decreto nº 24.000, ..., Decreto nº 25.013, de 09](<Lei 2.882>)
    [atribuições contidas no art. 127, §3º, da Constituição Federal, no art.167, § 3º, da Constituição](<CF>)

Este módulo descobre PARA QUAL diploma o link aponta (número na URL do Planalto, catálogo da
Legislação Estruturante, PDFs das Constituições no site do MPRJ ou identidade aprendida do próprio
acervo para ALERJ e "Pesquisa Atos do Executivo") e recoloca o link exatamente sobre a citação desse
diploma, olhando também o texto imediatamente antes e depois do link (sem atravessar marcações
`~~`, `**`, `_`, outros links ou parágrafos). Nada é removido do texto: só muda onde o link começa e termina.

Também troca a página de menu da Constituição Estadual na ALERJ (`constest.nsf/PageConsEst`, que fora
do frameset abre quebrada) pelo PDF da CE-RJ publicado no site do MPRJ, e o PDF da CF/88 do site do
MPRJ pelo texto compilado do Planalto (que a Legislação Estruturante converte em link interno).
"""

from __future__ import annotations

import base64
import re
from collections import Counter, defaultdict
from typing import Any, Iterable
from urllib.parse import parse_qs, unquote, urlparse

from referencia import fold_text
from referencia_linker import ART_PREFIX_RE, mprj_law_pdf_ident

MD_LINK_RE = re.compile(r"\[([^\]]*)\]\(([^)]+)\)")
MD_TOKEN_RE = re.compile(r"\[[^\]]*\]\([^)]*\)|`[^`]*`")

CF_CANON_URL = "https://www.planalto.gov.br/ccivil_03/constituicao/constituicaocompilado.htm"
CE_CANON_URL = (
    "https://www.mprj.mp.br/documents/20184/4361398/constituicao_estado_rj_1989.pdf/3b6c1504-8e88-bed1-71b4-85df53f79ce6"
)

Ident = tuple[str, int]

CODE_IDENTS: dict[str, list[Ident]] = {
    "codigo de processo penal": [("del", 3689)],
    "codigo de processo civil": [("lei", 5869), ("lei", 13105)],
    "codigo penal": [("del", 2848)],
    "codigo civil": [("lei", 3071), ("lei", 10406)],
    "codigo eleitoral": [("lei", 4737)],
    "codigo tributario nacional": [("lei", 5172)],
    "codigo de defesa do consumidor": [("lei", 8078)],
    "consolidacao das leis do trabalho": [("del", 5452)],
    "estatuto da crianca e do adolescente": [("lei", 8069)],
}
_CODE_ALT = "|".join(k.replace(" ", r"\s+") for k in sorted(CODE_IDENTS, key=len, reverse=True))
_CONST_ALT = (
    r"constituicao(?:\s+(?P<cq>federal|da\s+republica(?:\s+federativa\s+do\s+brasil)?|brasileira|estadual"
    r"|do\s+estado(?:\s+do\s+rio\s+de\s+janeiro)?|fluminense))?(?:\s+de\s+19(?:88|89))?"
    r"|carta\s+magna|crfb(?:\s*/?\s*(?:19)?88)?|cf\s*/\s*(?:19)?88|cerj"
)
_NUM = r"(?P<num>\d{1,3}(?:\.\d{3})+|\d{1,6})(?:(?:\s?-\s?|)[a-z](?![a-z]))?(?!\d)"
_DATE = (
    r"(?P<date>\s*/\s*\d{2,4}(?!\d)"
    r"|\s*,?\s*de\s+\d{1,2}\s*[o°º]?\s*(?:de\s+[a-z]+\s+de\s+\d{4}|[./-]\s*\d{1,2}\s*[./-]\s*\d{2,4}(?!\d)))"
)
# Sobre texto "dobrado" (minúsculas sem acento, mesmo comprimento do original)
CIT_RE = re.compile(
    r"(?<![a-z0-9])(?:(?P<code>" + _CODE_ALT + r")|(?P<const>" + _CONST_ALT + r")"
    r"|(?P<tipo>leis?\s+complementar(?:es)?|decretos?[\s-]*leis?|leis?|decretos?|l\.\s?c\.|lc|emenda\s+constitucional|medida\s+provisoria)"
    r"(?:\s+(?:federal|federais|estadual|estaduais|est\.|complementar|ordinaria|rj|do\s+estado\s+do\s+rio\s+de\s+janeiro))*"
    r"\s*(?:n(?:\s*[o°º.])*\s*(?:s\s*)?|numero\s+)?" + _NUM + _DATE + r"?)"
)
# Continuação de citação já iniciada na linha anterior: "2.882 /1998" ou "05, de 06/10/76"
BARE_NUM_DATE_RE = re.compile(r"^\s*" + _NUM + _DATE)
_SEPARATORS = ("\n\n", "~~", "**", "`", "|", "<", ">", "_")
_WINDOW = 160


def _compat(a: Ident, b: Ident) -> bool:
    if a[1] != b[1]:
        return False
    if a[0] == b[0]:
        return True
    return {a[0], b[0]} in ({"lei", "lc"}, {"dec", "del"})


def _cit_idents(m: re.Match[str]) -> list[Ident]:
    if m.group("code"):
        return CODE_IDENTS[re.sub(r"\s+", " ", m.group("code"))]
    if m.group("const"):
        c = re.sub(r"\s+", " ", m.group("const"))
        cq = m.group("cq") or ""
        if c.startswith(("carta magna", "crfb", "cf")) or cq.startswith(("federal", "da republica", "brasileira")) or "1988" in c:
            return [("cf", 0)]
        if c.startswith("cerj") or cq.startswith(("estadual", "do estado", "fluminense")) or "1989" in c:
            return [("ce", 0)]
        return [("cf", 0), ("ce", 0)]
    tipo = re.sub(r"\s+", " ", m.group("tipo") or "")
    if "complementar" in tipo or tipo in ("lc", "l.c.", "l. c."):
        kind = "lc"
    elif tipo.startswith("decreto") and "lei" in tipo:
        kind = "del"
    elif tipo.startswith("decreto"):
        kind = "dec"
    elif tipo.startswith("emenda"):
        kind = "ec"
    elif tipo.startswith("medida"):
        kind = "mp"
    else:
        kind = "lei"
    return [(kind, int(re.sub(r"\D", "", m.group("num"))))]


def _alerj_doc_id(url: str) -> str | None:
    # Lotus Notes: /<base>.nsf/<id da VISÃO>/<id do DOCUMENTO>?OpenDocument → o documento é o ÚLTIMO id
    p = urlparse(url.strip())  # caixa original: o parâmetro url= é base64 (sensível a maiúsculas)
    ids = re.findall(r"(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])", p.path.lower())
    if ids:
        return ids[-1]
    for val in parse_qs(p.query).get("url", []):
        try:
            dec = base64.b64decode(val + "=" * (-len(val) % 4)).decode("latin-1").lower()
        except Exception:  # noqa: BLE001
            continue
        ids = re.findall(r"(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])", dec)
        if ids:
            return ids[-1]
    return None


def url_key(url: str) -> str | None:
    """Chave estável do diploma apontado pela URL (ou None se não for link de lei tratado aqui)."""
    ul = url.strip().lower()
    if not ul.startswith("http"):
        return None
    p = urlparse(ul)
    host, path = p.netloc, unquote(p.path)
    if "mprj.mp.br" in host:
        if "constituicao_republica_1988" in path:
            return "cf"
        if "constituicao_estado_rj_1989" in path:
            return "ce"
        law_pdf = mprj_law_pdf_ident(url)
        if law_pdf:
            kind = {"lc": "lc", "lei": "lei", "dec": "dec"}[law_pdf[0]]
            return f"mprj:{kind}:{law_pdf[1]}"
        return None
    if "alerj" in host:
        if "constest" in ul or "/constituicoes/" in path:
            return "ce"
        doc = _alerj_doc_id(url)
        return f"alerj:{doc}" if doc else None
    if "pesquisaatosdoexecutivo" in host:
        m = re.search(r"/detalhe/(\d+)", path)
        return f"atos:{m.group(1)}" if m else None
    if "planalto.gov.br" in host:
        fname = path.rsplit("/", 1)[-1]
        if "constituicao" in path and not fname.startswith("emc"):
            return "cf"
        m = re.match(r"^(lcp|del|emc|mpv|l|d)[-_]?(\d[\d.]*)", fname)
        if m:
            kind = {"lcp": "lc", "del": "del", "emc": "ec", "mpv": "mp", "l": "lei", "d": "dec"}[m.group(1)]
            return f"planalto:{kind}:{int(re.sub(r'[^0-9]', '', m.group(2)))}"
        return None
    return None


def _static_ident(key: str, catalog_alerj: dict[str, Ident]) -> Ident | None:
    if key in ("cf", "ce"):
        return (key, 0)
    if key.startswith(("planalto:", "mprj:")):
        _, kind, num = key.split(":")
        return (kind, int(num))
    if key.startswith("alerj:"):
        return catalog_alerj.get(key[6:])
    return None


def _tail_start(plain: str) -> int:
    start = max(0, len(plain) - _WINDOW)
    for sep in _SEPARATORS:
        i = plain.rfind(sep)
        if i != -1:
            start = max(start, i + len(sep))
    return start


def _after_end(after: str) -> int:
    end = min(len(after), _WINDOW)
    for sep in _SEPARATORS:
        i = after.find(sep)
        if i != -1:
            end = min(end, i)
    return end


class LinkReanchor:
    def __init__(self, catalog: Iterable[dict[str, Any]], ref_linker: Any | None = None) -> None:
        tipo_map = {"lc": "lc", "lei": "lei", "dl": "del", "dec": "dec"}
        self.catalog_alerj: dict[str, Ident] = {}
        for d in catalog:
            for doc_id in d.get("alerj_doc_ids") or []:
                if d.get("tipo_chave") in tipo_map:
                    self.catalog_alerj[doc_id.lower()] = (tipo_map[d["tipo_chave"]], int(re.sub(r"\D", "", str(d["numero"]))))
        self.ref_linker = ref_linker
        self.learned: dict[str, Ident] = {}

    # ---------- identidade do alvo ----------
    def ident_for(self, key: str) -> Ident | None:
        return _static_ident(key, self.catalog_alerj) or self.learned.get(key)

    def learn(self, bodies: Iterable[str]) -> int:
        """Aprende a lei apontada por URLs da ALERJ/Atos do Executivo a partir dos rótulos do próprio acervo."""
        votes: dict[str, Counter[Ident]] = defaultdict(Counter)
        for body in bodies:
            prev_end = 0
            for m in MD_LINK_RE.finditer(body):
                key = url_key(m.group(2))
                if not key or _static_ident(key, self.catalog_alerj):
                    prev_end = m.end()
                    continue
                plain = body[prev_end: m.start()]
                tail = plain[_tail_start(plain):]
                s = tail + m.group(1)
                cands = [c for c in CIT_RE.finditer(fold_text(s)) if c.end() > len(tail)]
                for c in cands:
                    for ident in _cit_idents(c):
                        if ident[0] not in ("cf", "ce"):
                            votes[key][ident] += 1.0 / len(cands)
                prev_end = m.end()
        for key, cnt in votes.items():
            top = cnt.most_common(2)
            if top and top[0][1] >= 1 and (len(top) == 1 or top[0][1] >= 2 * top[1][1]):
                self.learned[key] = top[0][0]
        return len(self.learned)

    # ---------- reposicionamento ----------
    def canonical_url(self, url: str, key: str) -> str:
        ul = url.lower()
        if key == "cf" and "mprj.mp.br" in ul:
            return CF_CANON_URL
        if key == "ce" and "alerj" in ul and "pageconsest" in ul:
            return CE_CANON_URL
        return url.strip()

    def _is_ref_target(self, url: str) -> bool:
        return bool(self.ref_linker and self.ref_linker.resolve_url(url))

    def process(self, body: str, stats: Counter[str]) -> str:
        out: list[str] = []
        plain = ""  # texto simples emitido desde o último link (pode ser reaproveitado como contexto à esquerda)
        pos = 0
        while True:
            m = MD_LINK_RE.search(body, pos)
            if not m:
                break
            plain += body[pos: m.start()]
            label, url = m.group(1), m.group(2)
            key = url_key(url)
            if not key or (m.start() > 0 and body[m.start() - 1] == "!") or "\\" in label:
                out.append(plain + m.group(0))
                plain, pos = "", m.end()
                continue
            new_url = self.canonical_url(url, key)
            if new_url != url.strip():
                stats["reanchor_url_swapped"] += 1
            tail = plain[_tail_start(plain):]
            nxt = MD_TOKEN_RE.search(body, m.end())
            after_raw = body[m.end(): nxt.start() if nxt else len(body)]
            after = after_raw[: _after_end(after_raw)]
            res = self._choose(tail, label, after, self.ident_for(key), new_url, stats)
            if res is None:
                out.append(plain + f"[{label}]({new_url})")
                plain, pos = "", m.end()
                continue
            s, cs, ce = res
            l0, l1 = len(tail), len(tail) + len(label)
            out.append(plain[: len(plain) - l0] + s[:cs] + f"[{s[cs:ce]}]({new_url})")
            consumed = max(0, ce - l1)
            plain = s[ce:l1] if ce < l1 else ""
            pos = m.end() + consumed
            if cs < l0 or ce > l1:
                stats["reanchor_extended"] += 1
            if cs > l0 or ce < l1:
                stats["reanchor_trimmed"] += 1
        out.append(plain + body[pos:])
        return "".join(out)

    def _choose(
        self, tail: str, label: str, after: str, ident: Ident | None, url: str, stats: Counter[str]
    ) -> tuple[str, int, int] | None:
        s = tail + label + after
        fs = fold_text(s)
        l0, l1 = len(tail), len(tail) + len(label)
        all_cits = list(CIT_RE.finditer(fs))
        cands = [c for c in all_cits if c.end() > l0 and c.start() < l1]
        if ident:
            cands = [c for c in cands if any(_compat(ident, ci) for ci in _cit_idents(c))]
            if not cands:
                # A citação do diploma apontado está logo ao lado (o PDF deslocou o link): usa a mais próxima
                near = [c for c in all_cits if any(_compat(ident, ci) for ci in _cit_idents(c))]
                if near:
                    near.sort(key=lambda c: (l0 - c.end()) if c.end() <= l0 else (c.start() - l1))
                    cands = near[:1]
                    stats["reanchor_moved"] += 1
        if cands:
            chosen = next((c for c in cands if c.start() < l0), cands[0])
            cs, ce = chosen.start(), chosen.end()
        else:
            # Rótulo que começa no número (o tipo do ato ficou fora do link, ex.: "Leis nº [2.769 /1997 e]")
            bm = BARE_NUM_DATE_RE.match(fold_text(label))
            if not bm or (ident and not _compat(ident, (ident[0], int(re.sub(r"\D", "", bm.group("num")))))):
                if ident and CIT_RE.search(fold_text(label)):
                    stats["reanchor_mismatch_kept"] += 1
                return None
            cs, ce = l0 + len(bm.group(0)) - len(bm.group(0).lstrip()), l0 + bm.end()
        # "art. 105-A da Lei nº 9.504…": o artigo entra no link quando o alvo tem âncora de artigo
        # (diploma da Legislação Estruturante ou URL oficial com fragmento #art…)
        if self._is_ref_target(url) or re.search(r"#art", url, flags=re.IGNORECASE):
            win_start = max(0, cs - _WINDOW)
            am = ART_PREFIX_RE.search(fs[win_start:cs])
            if am:
                cs = win_start + am.start()
        if s[cs:ce].strip() == label.strip():
            return None
        return s, cs, ce
