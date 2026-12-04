"""Grounded AI briefs: validator, wording linter, key rotation, template fallback, cache. No network.

    docker compose run --rm api pytest -q tests/test_explain.py
"""

import json
import os
import time
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import explain, main as app_main
from app.db import Supabase
from app.routes_explain import router
from app.store import Store

GUL = "DMA-GUL-014"


@pytest.fixture(scope="module")
def client():
    s = Store(Path("/data/pack"), Supabase(None, None))
    s.boot()
    old = app_main.store
    app_main.store = s
    api = FastAPI()
    api.include_router(router)
    yield TestClient(api)
    app_main.store = old


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for k in [k for k in os.environ if "openrouter" in k.lower()]:
        monkeypatch.delenv(k)
    monkeypatch.delenv("PROBAHO_LLM", raising=False)
    monkeypatch.setenv("OPENROUTER_API_KEY_1", "sk-or-aaa")
    explain._cache.clear()
    explain._state.update(cursor=0, last_error=None)


def payload_and_template(client):
    item, clock = explain.item_for(GUL)
    return explain.build_payload(item, clock), explain.template_brief(item)


def fake(monkeypatch, out):
    calls: list[tuple[str, str]] = []

    def _chat(model, key, prompt, deadline):
        calls.append((model, key))
        r = out(model, key) if callable(out) else out
        if isinstance(r, Exception):
            raise r
        return r if isinstance(r, str) else json.dumps(r, ensure_ascii=False)

    monkeypatch.setattr(explain, "_chat", _chat)
    return calls


def test_grounded_output_accepted(client, monkeypatch):
    _, tpl = payload_and_template(client)
    calls = fake(monkeypatch, tpl)  # the template only uses payload facts, so it is a valid "LLM" answer
    r = client.get(f"/api/explain/{GUL}").json()
    assert r["source"] == "llm" and r["model"] == explain.models()[0] and r["rejected_numbers"] == [] and r["numbers_checked"]
    assert r["en"] == tpl["en"] and r["bn"] == tpl["bn"] and len(calls) == 1 and r["cached"] is False


def test_invented_number_rejected_to_template(client, monkeypatch):
    _, tpl = payload_and_template(client)
    fake(monkeypatch, {"en": tpl["en"] + " Losses reach 98765 kL.", "bn": tpl["bn"]})
    r = client.get(f"/api/explain/{GUL}").json()
    assert r["source"] == "template" and "98765" in r["reason"] and r["en"] == tpl["en"]


def test_bangla_digits_are_validated(client, monkeypatch):
    p, tpl = payload_and_template(client)
    assert explain.check_grounding(tpl["bn"], p)[1] == [] and explain.check_grounding(tpl["bn"], p)[0]  # Bangla digits of real facts pass
    fake(monkeypatch, {"en": tpl["en"], "bn": tpl["bn"] + " ক্ষতি ৯৮৭৬৫ কিলোলিটার।"})
    r = client.get(f"/api/explain/{GUL}").json()
    assert r["source"] == "template" and "98765" in r["reason"]


def test_rounding_and_separators():
    p = {"a": "+18.4% vs 28d; 42,000 people; value 0.77; WO-8831"}
    ok, bad = explain.check_grounding("About 18% (18.4), 42000 people, 77% of 28 days, WO-8831, ১৮.৪%", p)
    assert bad == [] and "77" in ok
    assert explain.check_grounding("19% and WO-9999 and 18.9", p)[1] == ["19", "18.9", "WO-9999"]


@pytest.mark.parametrize("word", ["theft", "This is illegal", "fraud", "proof", "a confirmed leak"])
def test_forbidden_english_words_rejected(client, monkeypatch, word):
    _, tpl = payload_and_template(client)
    fake(monkeypatch, {"en": tpl["en"] + " " + word, "bn": tpl["bn"]})
    r = client.get(f"/api/explain/{GUL}").json()
    assert r["source"] == "template" and "forbidden wording" in r["reason"]


@pytest.mark.parametrize("word", ["চুরি", "অবৈধ", "প্রমাণিত"])
def test_forbidden_bangla_words_rejected(client, monkeypatch, word):
    _, tpl = payload_and_template(client)
    fake(monkeypatch, {"en": tpl["en"], "bn": tpl["bn"] + " " + word})
    assert client.get(f"/api/explain/{GUL}").json()["source"] == "template"


def test_invalid_json_and_non_bangla_fall_back(client, monkeypatch):
    _, tpl = payload_and_template(client)
    calls = fake(monkeypatch, "sorry, here is some prose")
    r = client.get(f"/api/explain/{GUL}").json()
    assert r["source"] == "template" and len(calls) == len(explain.models())  # one try per model, then the template
    fake(monkeypatch, {"en": tpl["en"], "bn": "English only"})
    assert "Bangla script" in client.get(f"/api/explain/{GUL}?refresh=1").json()["reason"]


def test_key_rotation_on_429(client, monkeypatch):
    monkeypatch.setenv("MY_OPENROUTER_KEY_2", "sk-or-bbb")
    monkeypatch.setenv("OPENROUTER_NOT_A_KEY", "hello")  # name matches, value does not look like a key: ignored
    _, tpl = payload_and_template(client)
    calls = fake(monkeypatch, lambda m, k: explain.Retry("HTTP 429") if k == "sk-or-aaa" else tpl)
    assert len(explain.keys()) == 2
    r = client.get(f"/api/explain/{GUL}").json()
    assert r["source"] == "llm" and [k for _, k in calls] == ["sk-or-aaa", "sk-or-bbb"]
    assert "sk-or" not in json.dumps(r) and "sk-or" not in json.dumps(client.get("/api/explain/status").json())


def test_all_keys_failing_gives_template_with_reason(client, monkeypatch):
    fake(monkeypatch, explain.Retry("HTTP 429"))
    r = client.get(f"/api/explain/{GUL}").json()
    assert r["source"] == "template" and "429" in r["reason"] and r["en"] and r["bn"]


def test_model_skip_moves_to_next_model(client, monkeypatch):
    _, tpl = payload_and_template(client)
    calls = fake(monkeypatch, lambda m, k: explain.Skip("HTTP 404") if m == explain.models()[0] else tpl)
    r = client.get(f"/api/explain/{GUL}").json()
    assert r["source"] == "llm" and r["model"] == explain.models()[1] and len(calls) == 2


def test_llm_off_uses_template_without_calling(client, monkeypatch):
    monkeypatch.setenv("PROBAHO_LLM", "off")
    calls = fake(monkeypatch, {"en": "x", "bn": "y"})
    r = client.get(f"/api/explain/{GUL}").json()
    assert r["source"] == "template" and "PROBAHO_LLM=off" in r["reason"] and calls == []
    assert client.get("/api/explain/status").json()["llm_enabled"] is False


def test_no_key_uses_template(client, monkeypatch):
    monkeypatch.delenv("OPENROUTER_API_KEY_1")
    r = client.get(f"/api/explain/{GUL}").json()
    assert r["source"] == "template" and "no OpenRouter key" in r["reason"]


def test_cache_hit_and_refresh(client, monkeypatch):
    _, tpl = payload_and_template(client)
    calls = fake(monkeypatch, tpl)
    a = client.get(f"/api/explain/{GUL}").json()
    b = client.get(f"/api/explain/{GUL}").json()
    assert a["cached"] is False and b["cached"] is True and b["payload_hash"] == a["payload_hash"] and len(calls) == 1
    assert client.get(f"/api/explain/{GUL}?refresh=1").json()["cached"] is False and len(calls) == 2
    assert client.get("/api/explain/status").json()["cache_size"] == 1


def test_cache_is_bounded(monkeypatch):
    monkeypatch.setattr(explain, "CACHE_MAX", 3)
    for i in range(5):
        explain._remember(str(i), {})
    assert list(explain._cache) == ["2", "3", "4"]


def test_template_is_grounded_wording_clean_and_bangla(client):
    p, tpl = payload_and_template(client)
    assert explain.check_grounding(tpl["en"] + tpl["bn"], p)[1] == []
    assert explain.wording_violations(tpl["en"] + tpl["bn"]) == []
    assert explain.BN_CHAR_RE.search(tpl["bn"]) and not any(c in explain.ID_RE.sub("", tpl["bn"]) for c in "0123456789")
    assert "nothing is dispatched automatically" in tpl["en"]


def test_unknown_dma_404_and_status(client):
    assert client.get("/api/explain/DMA-NOPE-999").status_code == 404
    s = client.get("/api/explain/status").json()
    assert s["keys_available"] == 1 and s["models"][0] and set(s) == {"llm_enabled", "keys_available", "models", "cache_size", "last_error"}


def test_id_must_match_whole_and_negated_confirmed_is_fine():
    p = {"a": "DMA-GUL-014 and WO-8831"}
    assert explain.check_grounding("DMA-GUL-01", p)[1] == ["DMA-GUL-01"]  # a prefix of a real ID is not that ID
    assert explain.wording_violations("an unconfirmed leak") == []
    assert explain.wording_violations("the leak is confirmed") and explain.wording_violations("Confirmed loss")


def test_template_for_a_normal_dma_does_not_claim_loss(client):
    ids = sorted(app_main.store.dma_ids())
    q = [explain.item_for(d)[0] for d in ids]
    item = next(i for i in q if i.get("pattern") == "normal")
    t = explain.template_brief(item)
    assert "needs verification" not in t["en"].split("Evidence:")[0] and "সম্ভাব্য ক্ষতি" not in t["bn"]


def _mock_http(monkeypatch, handler):
    c = httpx.Client(transport=httpx.MockTransport(handler))
    monkeypatch.setattr(explain.httpx, "stream", lambda method, url, **kw: c.stream(method, url, **kw))


def test_real_chat_maps_status_codes(monkeypatch):
    far = time.monotonic() + 5
    for code, exc in ((429, explain.Retry), (401, explain.Retry), (503, explain.Retry), (404, explain.Skip)):
        _mock_http(monkeypatch, lambda r, code=code: httpx.Response(code, json={"error": "x"}))
        with pytest.raises(exc):
            explain._chat("m", "sk-or-aaa", "p", far)
    _mock_http(monkeypatch, lambda r: httpx.Response(200, json={"choices": [{"message": {"content": "hi"}}]}))
    assert explain._chat("m", "sk-or-aaa", "p", far) == "hi"


def test_trickling_response_is_cut_at_the_deadline(monkeypatch):
    """OpenRouter keeps a slow request alive with whitespace; the read timeout never fires, so the wall clock must."""

    class Trickle(httpx.SyncByteStream):
        def __iter__(self):
            while True:
                time.sleep(0.05)
                yield b" "

    _mock_http(monkeypatch, lambda r: httpx.Response(200, stream=Trickle()))
    t0 = time.monotonic()
    with pytest.raises(explain.Retry, match="timeout"):
        explain._chat("m", "sk-or-aaa", "p", t0 + 0.4)
    assert time.monotonic() - t0 < 2


def test_failed_llm_template_is_cached_briefly(client, monkeypatch):
    calls = fake(monkeypatch, explain.Retry("HTTP 429"))
    a = client.get(f"/api/explain/{GUL}").json()
    n = len(calls)
    b = client.get(f"/api/explain/{GUL}").json()
    assert a["source"] == b["source"] == "template" and b["cached"] is True and len(calls) == n and "_at" not in b  # no quota burnt
    monkeypatch.setattr(explain, "TEMPLATE_TTL_S", 0.0)
    assert client.get(f"/api/explain/{GUL}").json()["cached"] is False and len(calls) == 2 * n  # expired: the LLM is tried again
