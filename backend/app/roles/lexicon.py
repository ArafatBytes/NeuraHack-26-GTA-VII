"""Words citizens use in Bangla, Banglish and English, mapped to shared concepts.

WHY: "ধানমন্ডি ২৭-এ পানি নেই", "Dhanmondi 27 no water" and "Dhanmondi e pani nai" are one message.
Mapping every word to a concept before any similarity lets plain string methods see that across
scripts. Every word in the Data_Pack citizen reports (baseline and Scenario B) is covered here or
by the landmark gazetteer; tests/test_role_reports.py checks it.
"""

from __future__ import annotations

import re
import unicodedata
from functools import lru_cache

_BN_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")
_TOKEN = re.compile(r"[0-9a-z]+|[ঀ-৿]+")

# concept -> words by language. "banglish" is Bangla written in Latin letters.
WORDS: dict[str, dict[str, tuple[str, ...]]] = {
    "WATER": {"bn": ("পানি", "জল"), "banglish": ("pani", "paani", "jol"), "en": ("water",)},
    "NONE": {"bn": ("নেই", "নাই"), "banglish": ("nai", "nei", "nae"), "en": ("no", "none", "nothing")},
    "NOT": {"bn": ("না",), "banglish": ("na",), "en": ("not",)},
    "COMING": {"bn": ("আসে", "আসছে"), "banglish": ("ase", "ashe", "asche", "ashche"), "en": ("coming", "come", "comes")},
    "NOT_COMING": {"bn": ("আসেনা",), "banglish": ("asena", "ashena"), "en": ()},
    "LOW": {"bn": ("কম",), "banglish": ("kom",), "en": ("low", "less", "weak", "slow")},
    "PRESSURE": {"bn": ("চাপ", "প্রেশার"), "banglish": ("chap", "presar"), "en": ("pressure",)},
    "TRICKLE": {"bn": ("ফোঁটা",), "banglish": ("fota",), "en": ("trickle", "trickling")},
    "DRY": {"bn": ("শুকনা", "শুকনো", "খালি"), "banglish": ("shukna", "shukno", "khali"), "en": ("dry", "empty")},
    # no Banglish "lik": English "like" would lose its "e" and read as a leak
    "LEAK": {"bn": ("লিক", "লিকেজ", "ফুটো", "ছিদ্র"), "banglish": ("futo",), "en": ("leak", "leaking", "leakage")},
    "BURST": {"bn": ("ফেটে", "ফাটা", "ফাটল", "ভাঙা"), "banglish": ("fete", "fata", "bhanga"), "en": ("burst", "broken")},
    "DIRTY": {"bn": ("ময়লা", "নোংরা", "ঘোলা", "দুর্গন্ধ"), "banglish": ("moyla", "nongra", "ghola"), "en": ("dirty", "muddy", "smell", "smelly", "brown")},
    "WATERLOGGING": {"bn": ("জলাবদ্ধতা", "জলাবদ্ধ", "জলজট"), "banglish": ("jolaboddhota", "jolabaddhota"), "en": ("waterlogging", "waterlogged", "flood", "flooded", "flooding")},
    "HELP": {"bn": ("সাহায্য",), "banglish": ("sahajjo",), "en": ("help", "please", "plz")},
    "NIGHT": {"bn": ("রাত",), "banglish": ("raat", "ratre"), "en": ("night", "tonight")},
    "ALL": {"bn": ("পুরো", "সারা"), "banglish": ("puro", "sara"), "en": ("all", "whole")},
    "VERY": {"bn": ("খুব", "একদম", "অনেক"), "banglish": ("khub", "ekdom", "onek"), "en": ("very", "too")},
    "ONLY": {"bn": ("মাত্র", "শুধু"), "banglish": ("matro", "shudhu"), "en": ("only", "just")},
    "SUPPLY": {"bn": ("লাইন", "ওয়াসা", "পাইপ", "সাপ্লাই"), "banglish": ("lain",), "en": ("line", "wasa", "pipe", "supply")},
    "OUTLET": {"bn": ("কল", "ট্যাপ"), "banglish": ("kol",), "en": ("tap", "shower", "faucet")},
}
# Known words with no concept of their own (case particles, prepositions, street words).
PARTICLES: dict[str, tuple[str, ...]] = {
    "bn": ("এ", "তে", "এলাকা", "রোড"),
    "banglish": ("e", "te"),
    # "note" and "nor" are listed so the bare word wins over stripping an ending ("note" -> "no")
    "en": ("near", "at", "in", "on", "the", "a", "of", "and", "or", "road", "area", "note", "nor"),
}
# Case and locative endings (বেড়িবাধে, পানির, রাতে, dhanmondite) and the English plural (leaks,
# taps). Tried only when the bare word is unknown.
_SUFFIXES = ("ের", "তে", "টা", "টি", "ে", "র", "য়", "এ", "er", "te", "e", "r", "s")


def normalize(text: str | None) -> str:
    """One spelling per word: NFC, lower case, Latin digits, no chandrabindu, punctuation to spaces."""
    t = unicodedata.normalize("NFC", text or "").lower().translate(_BN_DIGITS).replace("ঁ", "")
    return " ".join(_TOKEN.findall(t))


def tokens(text: str | None) -> list[str]:
    return normalize(text).split()


SUFFIXES = tuple(dict.fromkeys(normalize(s) for s in _SUFFIXES))
LEXICON: dict[str, str] = {
    **{normalize(w): "" for ws in PARTICLES.values() for w in ws},
    **{normalize(w): c for c, langs in WORDS.items() for ws in langs.values() for w in ws},
}
BANGLISH = frozenset(normalize(w) for ws in [*(l["banglish"] for l in WORDS.values()), PARTICLES["banglish"]] for w in ws)


@lru_cache(maxsize=8192)
def variants(tok: str) -> tuple[str, ...]:
    """The token, then the token without each case ending it carries (বেড়িবাধে -> বেড়িবাধ)."""
    return (tok, *(tok[: -len(s)] for s in SUFFIXES if tok.endswith(s) and len(tok) > len(s) + 1))


def concept(tok: str) -> str | None:
    """Concept of a token, "" for a known word without one (or a number), None when unknown."""
    for v in variants(tok):
        if v in LEXICON:
            return LEXICON[v]
    return "" if tok.isdigit() else None
