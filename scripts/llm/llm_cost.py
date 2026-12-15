"""LLM CALL COST AND TOKEN COUNTS, WITH LITELLM (founder, 8 Oct: "measure the
cost of LLM calls and the number of LLM calls ... use the litellm library ...
JS me yeh library nahi hai, make function in python and use it in the calls").

The bot is Node; LiteLLM is Python. This runs as ONE long-lived helper beside
the bot (core/llmUsage starts it), reading one JSON request per line on stdin
and writing one JSON answer per line on stdout:

  {"id": 1, "op": "cost",   "model": "gemini-3.5-flash-lite", "prompt_tokens": 1200, "completion_tokens": 80}
  -> {"id": 1, "ok": true, "cost_usd": 0.000152, "input_cost_usd": ..., "output_cost_usd": ..., "priced_by": "litellm"}

  {"id": 2, "op": "tokens", "model": "gemini-3.5-flash-lite", "text": "You are Prateek ..."}
  -> {"id": 2, "ok": true, "tokens": 5321, "counted_by": "litellm"}

  {"id": 3, "op": "ping"} -> {"id": 3, "ok": true, "litellm": "1.102.4"}

PRICES. LiteLLM's own table (model_prices_and_context_window) is used for any
model it knows, looked up as "gemini/<model>". A model it does not know yet
(gemini-3.5-flash-lite may be newer than the installed LiteLLM) is priced from
LLM_PRICES — JSON, USD per 1M tokens — registered into LiteLLM with
litellm.register_model, so the arithmetic is still LiteLLM's:

  LLM_PRICES='{"gemini-3.5-flash-lite": {"input": 0.30, "output": 2.50, "cached": 0.03}}'

With LiteLLM not installed at all (a dev machine), the same prices are applied
here and "priced_by" says "fallback"; nothing is invented silently.
"""
import json
import os
import sys

# The price table bundled with the installed LiteLLM, not fetched from the
# internet on every start.
os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")

try:
    import litellm  # noqa: E402

    try:
        from importlib.metadata import version as _version

        LITELLM_VERSION = _version("litellm")
    except Exception:  # pragma: no cover
        LITELLM_VERSION = "unknown"
except Exception:  # LiteLLM missing: fallback prices only
    litellm = None
    LITELLM_VERSION = None

# USD per 1M tokens, for models the installed LiteLLM does not price. Overridden
# by LLM_PRICES. Google's published Gemini 3.5 Flash-Lite rate (9 Dec: the same as
# LiteLLM's table); "cached" is the price of prompt tokens served from Google's cache.
DEFAULT_PRICES = {
    "gemini-3.5-flash-lite": {"input": 0.30, "output": 2.50, "cached": 0.03},
    "gemini-embedding-001": {"input": 0.15, "output": 0.0},
}


def _prices():
    out = dict(DEFAULT_PRICES)
    try:
        out.update(json.loads(os.environ.get("LLM_PRICES") or "{}"))
    except Exception:
        pass
    return out


PRICES = _prices()
_registered = set()


def _litellm_name(model):
    m = str(model or "").strip()
    return m if "/" in m else "gemini/" + m


def _known(name):
    return litellm is not None and name in getattr(litellm, "model_cost", {})


def _register(model):
    """A model LiteLLM does not price, registered from PRICES (once)."""
    name = _litellm_name(model)
    if litellm is None or name in _registered or _known(name):
        return _known(name)
    p = PRICES.get(str(model)) or PRICES.get(name)
    if not p:
        return False
    litellm.register_model(
        {
            name: {
                "input_cost_per_token": float(p.get("input", 0)) / 1e6,
                "output_cost_per_token": float(p.get("output", 0)) / 1e6,
                "litellm_provider": "gemini",
                "mode": "chat",
            }
        }
    )
    _registered.add(name)
    return True


def _cache_rate(model, name):
    """USD per cached prompt token: LiteLLM's cache_read price, else PRICES' "cached", else the input price."""
    if litellm is not None and _known(name):
        c = litellm.model_cost.get(name) or {}
        if c.get("cache_read_input_token_cost") is not None:
            return float(c["cache_read_input_token_cost"])
    p = PRICES.get(str(model)) or PRICES.get(name) or {}
    if p.get("cached") is not None:
        return float(p["cached"]) / 1e6
    if litellm is not None and _known(name):
        return float((litellm.model_cost.get(name) or {}).get("input_cost_per_token") or 0)
    return float(p.get("input", 0)) / 1e6


def cost(model, prompt_tokens, completion_tokens, cached_tokens=0):
    """USD for one call: (total, input part, output part, who priced it).
    cached_tokens (part of prompt_tokens) are priced at the cache rate (9 Dec)."""
    pt = int(prompt_tokens or 0)
    ct = int(completion_tokens or 0)
    cached = max(0, min(int(cached_tokens or 0), pt))
    name = _litellm_name(model)
    if litellm is not None:
        known = _known(name)
        if known or _register(model):
            inp, out = litellm.cost_per_token(model=name, prompt_tokens=pt - cached, completion_tokens=ct)
            inp += cached * _cache_rate(model, name)
            return inp + out, inp, out, ("litellm" if known and name not in _registered else "litellm+LLM_PRICES")
    p = PRICES.get(str(model)) or PRICES.get(name)
    if not p:
        return None, None, None, "unpriced"
    inp = (pt - cached) * float(p.get("input", 0)) / 1e6 + cached * _cache_rate(model, name)
    out = ct * float(p.get("output", 0)) / 1e6
    return inp + out, inp, out, "fallback"


def tokens(model, text):
    """How many tokens `text` is, by LiteLLM's counter (≈ chars/4 without it)."""
    if litellm is not None:
        try:
            return int(litellm.token_counter(model=_litellm_name(model), text=str(text or ""))), "litellm"
        except Exception:
            pass
    return max(0, round(len(str(text or "")) / 4)), "chars/4"


def handle(req):
    op = req.get("op")
    if op == "ping":
        return {"ok": True, "litellm": LITELLM_VERSION}
    if op == "cost":
        total, inp, out, by = cost(req.get("model"), req.get("prompt_tokens"), req.get("completion_tokens"), req.get("cached_tokens"))
        return {"ok": total is not None, "cost_usd": total, "input_cost_usd": inp, "output_cost_usd": out, "priced_by": by}
    if op == "tokens":
        n, by = tokens(req.get("model"), req.get("text"))
        return {"ok": True, "tokens": n, "counted_by": by}
    return {"ok": False, "error": "unknown op " + str(op)}


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception as e:
            sys.stdout.write(json.dumps({"ok": False, "error": "bad json: " + str(e)}) + "\n")
            sys.stdout.flush()
            continue
        try:
            out = handle(req)
        except Exception as e:
            out = {"ok": False, "error": str(e)[:200]}
        out["id"] = req.get("id")
        sys.stdout.write(json.dumps(out) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
