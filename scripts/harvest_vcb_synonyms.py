"""Colhe candidatos a sinônimos para data/synonyms.json a partir do VCB (Senado Federal).

Ferramenta offline, rodada à mão (fora do sync.yml). NÃO altera data/synonyms.json: gera
scratch/vcb_candidates.md (para leitura) e scratch/vcb_candidates.json (pronto para merge após
triagem humana).

Fonte (em ordem):
  1. --vcb-file <caminho>: arquivo local SKOS em RDF/XML ou JSON-LD;
  2. cópia já baixada em scratch/vcb/ (reuso sem baixar de novo);
  3. exportação SKOS completa do VCB (xml.php?dump=skos) — hoje o Senado não a libera ao público;
  4. serviço público do TemaTres (services.php?task=letter), letra por letra, com pausa entre chamadas.

Só entram relações de equivalência direta (termo não preferencial "USE" → termo preferencial,
ou seja, skos:altLabel → skos:prefLabel). broader/narrower/related ficam de fora.

Uso:
  .venv\\Scripts\\python scripts/harvest_vcb_synonyms.py [--vcb-file arq.rdf] [--refresh]
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
import unicodedata
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
SCRATCH_DIR = ROOT_DIR / "scratch"
CACHE_DIR = SCRATCH_DIR / "vcb"
SYNONYMS_PATH = ROOT_DIR / "data" / "synonyms.json"
OUT_MD = SCRATCH_DIR / "vcb_candidates.md"
OUT_JSON = SCRATCH_DIR / "vcb_candidates.json"

VCB_BASE = "https://adm.senado.leg.br/vcb/vocab"
VCB_HOME = "https://adm.senado.leg.br/vcb/"
SKOS_DUMP_URL = f"{VCB_BASE}/xml.php?dump=skos"
LETTER_URL = f"{VCB_BASE}/services.php?task=letter&arg={{letter}}"
USER_AGENT = "Mozilla/5.0 (compatible; MPRJ-Resolucoes-MD-Bot/1.0; +https://github.com/gcsimao/mprj-resolucoes-md)"
REQUEST_PAUSE_S = 1.0
# Letras iniciais consultadas no serviço (o TemaTres agrupa por caractere inicial, com acento)
LETTERS = list("ABCDEFGHIJKLMNOPQRSTUVWXYZ") + list("ÁÂÉÊÍÓÔÚÇ") + list("0123456789")
# TemaTres: relation_type_id 4 = "USE/UF" (equivalência direta)
EQUIVALENCE_RELATION = "4"

COLLECTION_DIRS = ["resolucoes", "conjuntas", "cnmp", "referencia-base"]
MIN_TRIGGER_LEN = 4
MIN_DOCS = 3
MAX_DOC_SHARE = 0.20
KNOWN_COLLISIONS = {"cpf", "tce", "cpe", "cpma", "pe", "duv"}

SKOS_NS = "http://www.w3.org/2004/02/skos/core#"
RDF_NS = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"
XML_LANG = "{http://www.w3.org/XML/1998/namespace}lang"


# ---------------------------------------------------------------- normalização e radical


def normalize(text: str) -> str:
    """NFD sem acentos, minúsculas, sem qualificador entre parênteses, só letras/dígitos e espaço."""
    text = re.sub(r"\([^)]*\)", " ", text or "")
    text = unicodedata.normalize("NFD", text)
    text = "".join(ch for ch in text if unicodedata.category(ch) != "Mn").lower()
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


# Espelho de site/quartz/components/scripts/pt-stemmer.ts (mesmas regras; manter em sincronia)
_BLOCKED = {
    "requisito": "requisito", "requisitos": "requisito", "cargo": "cargo", "cargos": "cargo",
    "carga": "carga", "cargas": "carga", "penal": "penal", "penais": "penal", "ativo": "ativo",
    "ativos": "ativo", "ativa": "ativa", "ativas": "ativa", "direito": "direito", "direitos": "direito",
    "delegado": "delegado", "delegados": "delegado", "delegada": "delegado", "delegadas": "delegado",
    "mandado": "mandado", "mandados": "mandado",
}
_ALIASES = {"requisit": "requis"}
_SUFFIXES = [
    ("amento", ""), ("imento", ""), ("idade", ""), ("acao", ""), ("icao", ""), ("ucao", "ut"),
    ("ismo", ""), ("ista", ""), ("avel", ""), ("ivel", ""), ("oria", "or"), ("orio", "or"),
    ("ario", ""), ("aria", ""), ("dora", "dor"), ("ando", ""), ("endo", ""), ("indo", ""),
    ("cao", ""), ("ado", ""), ("ada", ""), ("ido", ""), ("ida", ""), ("ar", ""), ("er", ""), ("ir", ""),
]


def _singular(tok: str) -> str:
    def keep(w: str) -> str:
        return w if len(w) >= 4 else tok

    if tok.endswith(("oes", "aes")):
        return keep(tok[:-3] + "ao")
    if tok.endswith("aos"):
        return keep(tok[:-1])
    for suf, rep in (("eis", "el"), ("ais", "al"), ("ois", "ol")):
        if tok.endswith(suf):
            return keep(tok[:-3] + rep)
    if tok.endswith("is"):
        return keep(tok[:-2] + "il")
    if re.search(r"[rz]es$", tok):
        return keep(tok[:-2])
    if tok.endswith("s") and not re.search(r"(?:ss|us)$", tok):
        return keep(tok[:-1])
    return tok


def stem_pt(tok: str) -> str:
    if len(tok) < 5 or not re.fullmatch(r"[a-z]+", tok):
        return tok
    if tok in _BLOCKED:
        return _BLOCKED[tok]
    w = _singular(tok)
    if w in _BLOCKED:
        return _BLOCKED[w]
    for suf, rep in _SUFFIXES:
        if w.endswith(suf):
            if len(w) - len(suf) >= 4:
                w = w[: -len(suf)] + rep
            break
    return _ALIASES.get(w, w)


def light_plural(tok: str) -> str:
    """Plural simples para tokens curtos que o stemmer não toca (ex.: "atos" → "ato")."""
    return _singular(tok) if len(tok) >= 4 else tok


def same_by_inflection(a: str, b: str) -> bool:
    """True se os termos só diferem por plural/flexão que a busca já cobre (mesmo radical palavra a palavra)."""
    ta, tb = a.split(), b.split()
    if len(ta) != len(tb):
        return False
    return all(x == y or stem_pt(x) == stem_pt(y) or light_plural(x) == light_plural(y) for x, y in zip(ta, tb))


# ---------------------------------------------------------------- leitura do VCB


def _http_get(url: str, timeout: float = 120.0) -> bytes | None:
    try:
        import httpx
    except ImportError:  # pragma: no cover - httpx está no requirements.txt
        print("ERRO: falta a biblioteca httpx (pip install -r requirements.txt).")
        return None
    try:
        resp = httpx.get(url, headers={"User-Agent": USER_AGENT}, timeout=timeout, follow_redirects=True)
    except httpx.HTTPError as exc:
        print(f"  aviso: falha de rede em {url}: {exc.__class__.__name__}")
        return None
    if resp.status_code != 200 or not resp.content.strip():
        return None
    return resp.content


def parse_skos_rdfxml(data: bytes) -> list[tuple[str, str]]:
    """Pares (altLabel, prefLabel) de um SKOS em RDF/XML (prefere rótulo em português)."""
    root = ET.fromstring(data)
    pairs: list[tuple[str, str]] = []
    for concept in root.iter(f"{{{SKOS_NS}}}Concept"):
        prefs = concept.findall(f"{{{SKOS_NS}}}prefLabel")
        if not prefs:
            continue
        pt = [p for p in prefs if (p.get(XML_LANG) or "").lower().startswith("pt")]
        pref = ((pt or prefs)[0].text or "").strip()
        for alt in concept.findall(f"{{{SKOS_NS}}}altLabel"):
            lang = (alt.get(XML_LANG) or "pt").lower()
            if alt.text and pref and lang.startswith("pt"):
                pairs.append((alt.text.strip(), pref))
    return pairs


def _jsonld_values(node: dict, key: str) -> list[str]:
    raw = node.get(key) or node.get(f"skos:{key}") or node.get(f"{SKOS_NS}{key}") or []
    if not isinstance(raw, list):
        raw = [raw]
    out: list[str] = []
    for v in raw:
        if isinstance(v, str):
            out.append(v)
        elif isinstance(v, dict):
            lang = str(v.get("@language") or v.get("lang") or "pt").lower()
            val = v.get("@value") or v.get("value")
            if val and lang.startswith("pt"):
                out.append(str(val))
    return out


def parse_skos_jsonld(data: bytes) -> list[tuple[str, str]]:
    doc = json.loads(data.decode("utf-8"))
    nodes = doc.get("@graph", doc) if isinstance(doc, dict) else doc
    if isinstance(nodes, dict):
        nodes = [nodes]
    pairs: list[tuple[str, str]] = []
    for node in nodes:
        if not isinstance(node, dict):
            continue
        prefs = _jsonld_values(node, "prefLabel")
        if not prefs:
            continue
        pairs.extend((alt, prefs[0]) for alt in _jsonld_values(node, "altLabel"))
    return pairs


def parse_skos_file(data: bytes) -> list[tuple[str, str]]:
    head = data.lstrip()[:1]
    return parse_skos_jsonld(data) if head in (b"{", b"[") else parse_skos_rdfxml(data)


def parse_letter_xml(data: bytes) -> list[tuple[str, str]]:
    """Resposta de services.php?task=letter: cada <term> com no_term_string + relação 4 é um "USE"."""
    root = ET.fromstring(data)
    pairs: list[tuple[str, str]] = []
    for term in root.iter("term"):
        alt = (term.findtext("no_term_string") or "").strip()
        rel = (term.findtext("relation_type_id") or "").strip()
        pref = (term.findtext("string") or "").strip()
        if alt and pref and rel == EQUIVALENCE_RELATION:
            pairs.append((alt, pref))
    return pairs


def load_vcb_pairs(vcb_file: str | None, refresh: bool) -> tuple[list[tuple[str, str]], str] | None:
    if vcb_file:
        path = Path(vcb_file)
        if not path.is_file():
            print(f"ERRO: arquivo não encontrado: {vcb_file}")
            return None
        return parse_skos_file(path.read_bytes()), f"arquivo local {path.name}"

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    skos_cache = CACHE_DIR / "vcb_skos.xml"
    if skos_cache.is_file() and not refresh:
        return parse_skos_file(skos_cache.read_bytes()), "cópia SKOS em scratch/vcb/"

    letter_caches = [CACHE_DIR / f"letter_{ord(ch):04x}.xml" for ch in LETTERS]
    if not refresh and all(p.is_file() for p in letter_caches):
        pairs = [pair for p in letter_caches for pair in parse_letter_xml(p.read_bytes())]
        return pairs, "cópia do serviço por letra em scratch/vcb/"

    print("Tentando a exportação SKOS completa do VCB…")
    data = _http_get(SKOS_DUMP_URL, timeout=300)
    if data and b"skos" in data[:4000].lower():
        skos_cache.write_bytes(data)
        return parse_skos_file(data), "exportação SKOS oficial"
    print("  a exportação SKOS completa não está liberada ao público; usando o serviço por letra.")

    pairs: list[tuple[str, str]] = []
    for ch, cache in zip(LETTERS, letter_caches):
        if cache.is_file() and not refresh:
            pairs.extend(parse_letter_xml(cache.read_bytes()))
            continue
        data = _http_get(LETTER_URL.format(letter=ch))
        time.sleep(REQUEST_PAUSE_S)
        if data is None or not data.lstrip().startswith(b"<?xml"):
            print(f"  letra {ch}: sem resposta válida")
            continue
        cache.write_bytes(data)
        got = parse_letter_xml(data)
        print(f"  letra {ch}: {len(got)} equivalências")
        pairs.extend(got)
    if not pairs:
        return None
    return pairs, "serviço público por letra (services.php)"


# ---------------------------------------------------------------- acervo


def load_corpus() -> list[str]:
    docs: list[str] = []
    for name in COLLECTION_DIRS:
        base = ROOT_DIR / name
        if not base.is_dir():
            continue
        for path in sorted(base.rglob("*.md")):
            if path.name.lower() in {"index.md", "readme.md"}:
                continue
            docs.append(f" {normalize(path.read_text(encoding='utf-8', errors='ignore'))} ")
    return docs


class CorpusIndex:
    """Índice invertido palavra → normas, para contar em quantas normas uma expressão aparece."""

    def __init__(self, docs: list[str]):
        self.docs = docs
        self.by_token: dict[str, set[int]] = defaultdict(set)
        for i, doc in enumerate(docs):
            for tok in set(doc.split()):
                self.by_token[tok].add(i)
        self._cache: dict[str, int] = {}

    def doc_freq(self, phrase: str) -> int:
        if phrase in self._cache:
            return self._cache[phrase]
        toks = phrase.split()
        if not toks:
            return 0
        sets = sorted((self.by_token.get(t, set()) for t in toks), key=len)
        cand = set(sets[0])
        for s in sets[1:]:
            cand &= s
            if not cand:
                break
        needle = f" {phrase} "
        n = cand and sum(1 for i in cand if needle in self.docs[i]) or 0
        self._cache[phrase] = n
        return n


# ---------------------------------------------------------------- filtros e saída


def existing_keys() -> set[str]:
    data = json.loads(SYNONYMS_PATH.read_text(encoding="utf-8"))
    keys = set()
    for section in ("acronyms", "phrases"):
        for k in (data.get(section) or {}):
            keys.add(normalize(k))
    return keys


def build_candidates(pairs: list[tuple[str, str]], corpus: CorpusIndex) -> tuple[list[dict], dict[str, int]]:
    total_docs = len(corpus.docs)
    max_docs = int(total_docs * MAX_DOC_SHARE)
    known = existing_keys()
    stats = defaultdict(int)
    merged: dict[str, dict] = {}
    seen: set[tuple[str, str]] = set()

    for alt_raw, pref_raw in pairs:
        alt, pref = normalize(alt_raw), normalize(pref_raw)
        if (alt, pref) in seen:
            continue
        seen.add((alt, pref))
        stats["pares_unicos"] += 1
        if not alt or not pref or alt == pref:
            stats["descartado_igual_sem_acento"] += 1
            continue
        if len(alt) < MIN_TRIGGER_LEN or alt.replace(" ", "").isdigit() or re.search(r"\d", alt):
            stats["descartado_curto_ou_numerico"] += 1
            continue
        if alt in KNOWN_COLLISIONS or pref in KNOWN_COLLISIONS:
            stats["descartado_colisao_conhecida"] += 1
            continue
        if alt in known:
            stats["descartado_ja_existe"] += 1
            continue
        if same_by_inflection(alt, pref):
            stats["descartado_so_flexao"] += 1
            continue
        df = corpus.doc_freq(pref)
        if df < MIN_DOCS:
            stats["descartado_alvo_raro_no_acervo"] += 1
            continue
        if df > max_docs:
            stats["descartado_alvo_generico"] += 1
            continue
        stats["aprovado"] += 1
        entry = merged.setdefault(alt, {"gatilho": alt, "alvos": [], "gatilho_normas": corpus.doc_freq(alt)})
        entry["alvos"].append({"alvo": pref, "normas": df, "vcb": [alt_raw, pref_raw]})

    cands = list(merged.values())
    for c in cands:
        c["alvos"].sort(key=lambda a: -a["normas"])
        c["normas"] = c["alvos"][0]["normas"]
    cands.sort(key=lambda c: (-c["normas"], c["gatilho"]))
    stats["gatilhos"] = len(cands)
    stats["acervo_normas"] = total_docs
    stats["teto_normas"] = max_docs
    return cands, dict(stats)


def write_outputs(cands: list[dict], stats: dict[str, int], source: str, total_pairs: int) -> None:
    SCRATCH_DIR.mkdir(parents=True, exist_ok=True)
    payload = {
        "_fonte": f"VCB / Senado Federal ({source}) — {VCB_HOME}",
        "_aviso": "Candidatos para triagem humana; não é merge automático em data/synonyms.json.",
        "_estatisticas": {"pares_extraidos": total_pairs, **stats},
        "phrases": {c["gatilho"]: [a["alvo"] for a in c["alvos"]] for c in cands},
        "detalhe": cands,
    }
    OUT_JSON.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    lines = [
        "# Candidatos a sinônimos — VCB (Senado Federal)",
        "",
        f"Fonte: {source}. Pares extraídos: {total_pairs}; aprovados nos filtros: {stats.get('aprovado', 0)} "
        f"({stats.get('gatilhos', 0)} gatilhos). Acervo: {stats['acervo_normas']} normas; alvo precisa aparecer "
        f"em {MIN_DOCS} a {stats['teto_normas']} normas.",
        "",
        "| # | Gatilho (o que a pessoa digita) | Alvo (termo do acervo) | Normas com o alvo | Normas com o gatilho |",
        "|---:|---|---|---:|---:|",
    ]
    for i, c in enumerate(cands, 1):
        alvos = "; ".join(f"{a['alvo']} ({a['normas']})" for a in c["alvos"])
        lines.append(f"| {i} | {c['gatilho']} | {alvos} | {c['normas']} | {c['gatilho_normas']} |")
    # Alvo de 1 palavra tende a ser genérico ("corte" → "tribunal"); expressões costumam ser os melhores pares
    multi = [c for c in cands if len(c["alvos"][0]["alvo"].split()) >= 2]
    lines += [
        "",
        f"## Só alvos com 2+ palavras ({len(multi)})",
        "",
        "| # | Gatilho | Alvo | Normas com o alvo | Normas com o gatilho |",
        "|---:|---|---|---:|---:|",
    ]
    for i, c in enumerate(multi, 1):
        alvos = "; ".join(f"{a['alvo']} ({a['normas']})" for a in c["alvos"])
        lines.append(f"| {i} | {c['gatilho']} | {alvos} | {c['normas']} | {c['gatilho_normas']} |")
    lines += ["", "## Descartes", ""] + [f"- {k}: {v}" for k, v in sorted(stats.items())]
    OUT_MD.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--vcb-file", help="arquivo SKOS local (RDF/XML ou JSON-LD)")
    ap.add_argument("--refresh", action="store_true", help="baixa de novo, ignorando a cópia em scratch/vcb/")
    ap.add_argument("--top", type=int, default=30, help="quantos candidatos mostrar no resumo (padrão 30)")
    args = ap.parse_args()

    loaded = load_vcb_pairs(args.vcb_file, args.refresh)
    if not loaded:
        print(
            "\nNão consegui obter o VCB automaticamente.\n"
            f"Baixe a exportação SKOS no navegador em {VCB_HOME} (menu de exportação/API) e rode de novo com:\n"
            "  .venv\\Scripts\\python scripts/harvest_vcb_synonyms.py --vcb-file <arquivo baixado>"
        )
        return 2
    pairs, source = loaded
    print(f"\nVCB: {len(pairs)} pares de equivalência ({source}).")

    print("Lendo o acervo…")
    corpus = CorpusIndex(load_corpus())
    cands, stats = build_candidates(pairs, corpus)
    write_outputs(cands, stats, source, len(pairs))

    print(f"Acervo: {stats['acervo_normas']} normas (teto de 20% = {stats['teto_normas']}).")
    print(f"Aprovados: {stats.get('aprovado', 0)} pares em {stats.get('gatilhos', 0)} gatilhos.")
    for k, v in sorted(stats.items()):
        if k.startswith("descartado"):
            print(f"  {k}: {v}")
    print(f"\nTop {args.top}:")
    for c in cands[: args.top]:
        alvos = "; ".join(a["alvo"] for a in c["alvos"])
        print(f"  {c['gatilho']} -> {alvos}  [{c['normas']} normas]")
    print(f"\nArquivos: {OUT_MD.relative_to(ROOT_DIR)} e {OUT_JSON.relative_to(ROOT_DIR)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
