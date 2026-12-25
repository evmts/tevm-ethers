"""Engineering: follow one getBalance() and explain where its time goes."""
import json
import math

from kit import *

TRACE = json.loads((ROOT / "evidence/trace.json").read_text())
BENCH = json.loads((ROOT / "evidence/bench.json").read_text())
CASES = {row["name"]: row for row in BENCH["warm"]}
STAGES = [("queue", "ethers queue", AMBER), ("adapter", "_send", TEAL), ("node", "Tevm node", BLUE), ("route", "back to caller", "#7A5C9E")]

# (file, first line, rows, note). check.py compares these with the repository source.
CONSTRUCTOR = ("src/TevmProvider.js", 236, [
    "constructor(client) {", "  const node = resolveTevmNode(client)", "  super(undefined, {", "    staticNetwork: true,", "    batchMaxCount: 1,",
    "    batchStallTime: 0,", "    cacheTimeout: -1,", "  })", "  this.tevm = node", "  this._start()", "}"])
SEND = ("src/TevmProvider.js", None, [
    "try {", "  return [await this.tevm.send(payload)]", "} catch (reason) {", "  return [toJsonRpcError(payload, reason)]", "}"])
ERROR = ("src/TevmProvider.js", 43, [
    "const toJsonRpcError = (payload, reason) => ({", "  id: payload.id,", "  method: payload.method,", "  jsonrpc: '2.0',",
    "  error: { code: reason?.code ?? -32000, ... },", "})"])
EXCERPTS = [CONSTRUCTOR, SEND, ERROR]


def ms(us):
    return f"{us / 1000:.2f} ms" if us >= 1000 else f"{us:.1f} µs"


def hook(c, t, s):
    row = CASES["send eth_chainId"]
    slow, fast = row["adapter"]["median"] / 1000, row["reference"]["median"] / 1000
    for i, (label, value, color, cue) in enumerate([("through the ethers provider", slow, AMBER, 0), ("straight to the Tevm node", fast, TEAL, 1)]):
        y, a = 150 + i * 160, ramp(t, s.cue(cue) + 0.3, 0.9)
        c.text(56, y, label, 26, "sans", INK, a)
        c.rect(56, y + 42, max(4, 900 * value / slow) * a, 56, color, 1, r=6)
        c.text(980, y + 70, ms(value), 38, "bold", color, a, anchor="lm")
    c.text(56, 490, f"{row['median_ratio']:.0f} times slower, for the same answer", 34, "bold", INK, ramp(t, s.cue(1) + 1.2))
    c.text(56, 542, "eth_chainId, medians of 40 rounds", 21, "sans", MUTED, ramp(t, s.cue(1) + 1.2))


NODES = [(56, "getBalance()", "your code", INK), (296, "request queue", "ethers", AMBER), (536, "_send", "TevmProvider", TEAL), (776, "requestProcedure", "@tevm/actions", BLUE), (1016, "getBalance", "procedure + state", BLUE)]


def route(c, t, s):
    for i, (x, head, owner, color) in enumerate(NODES):
        a = ramp(t, 0.2 + i * 0.35)
        c.rect(x, 170, 208, 110, CARD, a, outline=color)
        c.text(x + 104, 208, head, 19, "monob", color, a, CARD, "mm", 196)
        c.text(x + 104, 246, owner, 19, "sans", MUTED, a, CARD, "mm", 196)
        if i:
            c.arrow(x - 30, 225, x - 5, 225, MUTED, ramp(t, 0.1 + i * 0.35, 0.3))
    go, back = ramp(t, s.cue(1), 2.6), ramp(t, s.cue(2), 2.2)
    x0, x4 = 160, 1120
    c.d.line((x0, 330, x4, 330), fill=rgb(LINE), width=4)
    if go > 0:
        c.dot(x0 + (x4 - x0) * (go - back), 330, 12, AMBER if back == 0 else TEAL)
    p, r = TRACE["getBalance"]["payload"], TRACE["getBalance"]["response"][0]
    for y, label, body, a, color in ((372, "request", f"{{ method: '{p['method']}', params: ['0x4242...', '{p['params'][1]}'], id: {p['id']} }}", ramp(t, s.cue(1) + 0.4), AMBER),
                                     (478, "response", f"[{{ id: {r['id']}, result: '{r['result']}' }}]   ->   {TRACE['getBalance']['value']}", ramp(t, s.cue(2) + 0.4), TEAL)):
        c.rect(56, y, 1168, 88, CARD, a, outline=color)
        c.text(80, y + 12, label, 18, "bold", color, a, CARD)
        c.text(80, y + 42, body, 22, "mono", INK, a, CARD, maxw=1120)


def settings(c, t, s):
    hi = (4, 5) if s.cue(1) > t >= s.cue(0) + 1 else (6,) if t >= s.cue(1) else ()
    c.code(56, 122, 640, CONSTRUCTOR[2], 21, hi=hi, first=CONSTRUCTOR[1], title="src/TevmProvider.js")
    for i, (head, rows, cue, color) in enumerate([
            ("One payload per request", ["Nothing to batch: there is", "no network trip to save."], 0, TEAL),
            ("No cached reads", ["Tests change state directly.", "A cache could hide that."], 1, BLUE)]):
        a, y = ramp(t, s.cue(cue) + 1), 122 + i * 226
        c.rect(728, y, 496, 200, CARD, a, outline=color)
        c.text(756, y + 24, head, 28, "bold", color, a, CARD)
        c.lines(756, y + 80, rows, 24, 38, a=a, under=CARD, maxw=450)


def waterfall(c, t, s):
    for k, (name, y, cue) in enumerate((("getBalance", 160, 0), ("call", 350, 2))):
        stages, a = TRACE[name]["stages"], ramp(t, s.cue(cue) + 0.2)
        parts = sum(stages[key] for key, _, _ in STAGES)
        c.text(56, y, f"provider.{name}()", 24, "monob", INK, a)
        c.text(1224, y, f"median total {ms(stages['total'])}", 22, "sans", MUTED, a, anchor="ra")
        x, starts, grow = 56, {}, ramp(t, s.cue(cue) + 0.4, 1.6)
        for key, _, color in STAGES:
            w = 1160 * stages[key] / parts * grow
            starts[key] = x
            c.rect(x, y + 42, max(w, 3 * grow), 60, color, 1, r=3)
            x += max(w, 3)
        big = max(STAGES, key=lambda st: stages[st[0]])
        share = stages[big[0]] / parts
        c.text(starts[big[0]] + 24, y + 72, f"{big[1]}  {ms(stages[big[0]])}  ({share:.0%})", 23, "bold", "#FFFFFF", ramp(t, s.cue(cue) + 1.8), big[2], anchor="lm")
    x = 56
    for key, label, color in STAGES:
        c.rect(x, 520, 22, 22, color, 1, r=4)
        v = TRACE["getBalance"]["stages"][key]
        c.text(x + 32, 518, label, 20, "bold", INK)
        c.text(x + 32, 546, ms(v), 19, "mono", MUTED)
        x += 292
    c.text(56, 578, "legend values: getBalance", 17, "sans", MUTED)


def ratios(c, t, s):
    rows = [("send eth_chainId", "eth_chainId"), ("getBlockNumber", "getBlockNumber"), ("getBalance", "getBalance"), ("call", "call"), ("Contract read (typed)", "typed contract read")]
    left, width, base = 330, 800, 0.8
    span = math.log10(1000 / base)
    pos = lambda v: left + width * math.log10(v / base) / span
    for tick in (1, 10, 100, 1000):
        c.d.line((pos(tick), 150, pos(tick), 520), fill=rgb(INK if tick == 1 else LINE), width=2 if tick == 1 else 1)
        c.text(pos(tick), 536, f"{tick}x", 19, "mono", MUTED, anchor="mm")
    c.text(56, 118, "provider time / direct time, log scale", 20, "sans", MUTED)
    for i, (key, label) in enumerate(rows):
        v, y = CASES[key]["median_ratio"], 166 + i * 70
        real = i >= 3
        a = ramp(t, (s.cue(1) if real else 0.3) + (i % 3) * 0.35, 0.8)
        color = TEAL if real else AMBER
        c.text(left - 24, y + 22, label, 21, "sans", INK, anchor="rm")
        x0, x1 = sorted((pos(1), pos(1) + (pos(v) - pos(1)) * a))
        c.rect(x0, y, max(5, x1 - x0), 44, color, 1, r=4)
        c.text(max(x1, pos(1)) + 14, y + 22, f"{v:.0f}x" if v > 10 else f"{v:.2f}x", 23, "bold", color, a, anchor="lm")


def fault(c, t, s):
    c.code(56, 118, 560, SEND[2], 19, hi=(1,) if t < s.cue(1) else (2, 3), title="TevmProvider._send, type comments omitted")
    c.code(640, 118, 584, ERROR[2], 17, a=ramp(t, s.cue(1)), hi=(1,) if t > s.cue(1) + 1 else (), title="src/TevmProvider.js:43, shortened")
    f = TRACE["fault"]
    steps = [("send('eth_getBalance', [])", "no address, no block", INK, 0.3), ("node throws", "block parameter missing", RED, s.cue(0) + 2),
             (f"id: {f['response'][0]['id']}, code: {f['response'][0]['error']['code']}", "same id as the request", AMBER, s.cue(1) + 1), ("ethers rejects", "error.code and payload", TEAL, s.cue(2))]
    for i, (head, sub, color, at) in enumerate(steps):
        x, a = 56 + i * 298, ramp(t, at)
        c.rect(x, 364, 274, 112, CARD, a, outline=color)
        c.text(x + 137, 402, head, 16 if i in (0, 2) else 20, "monob", color, a, CARD, "mm", 262)
        c.text(x + 137, 440, sub, 19, "sans", MUTED, a, CARD, "mm", 262)
        if i:
            c.arrow(x - 22, 420, x - 5, 420, MUTED, ramp(t, at, 0.3))
    c.text(56, 520, f"Next request on the same provider: eth_chainId -> {f['nextRequest']}", 23, "mono", TEAL, ramp(t, s.cue(2) + 1))


def close(c, t, s):
    for i, (head, sub, color) in enumerate([
            ("Cheap reads", "about 1 ms each, spent waiting for a timer", AMBER), ("Real EVM work", "the same wait becomes a small share", TEAL),
            ("Failures", "error replies keep the request's id", BLUE)]):
        a, y = ramp(t, 0.2 + i * 0.7), 140 + i * 116
        c.rect(56, y, 1168, 98, CARD, a, outline=color)
        c.text(88, y + 49, head, 28, "bold", color, a, CARD, "lm")
        c.text(400, y + 49, sub, 26, "sans", INK, a, CARD, "lm")
    b = ramp(t, s.cue(1))
    c.text(56, 516, "SAFETY.md records the delay as measured, not fixed:", 24, "bold", INK, b)
    c.text(56, 552, "removing it means overriding send and leaving the drain loop its proofs model.", 24, "sans", INK, b)


VIDEO = Video("engineering", "TEVM-ETHERS / ENGINEERING", [
    Scene("Where does the millisecond go?", "Source: bench/results/cloudflare-node26.json at 29199019 (project's own run, 6 Dec 2026)", [
        "Asking this provider for a chain ID takes about one millisecond.",
        "Ask the node underneath directly and it takes about two microseconds."], hook),
    Scene("One request, five stops", "Sources: src/TevmProvider.js; ethers 6.17.0 provider-jsonrpc.js; @tevm/actions next.149. Values: evidence/trace.json", [
        "We will follow one getBalance call.",
        "ethers queues it, then hands a payload to TevmProvider, which passes it to the node.",
        "The result returns in an array, and ethers matches it by id."], route),
    Scene("The provider turns batching off", "Source: src/TevmProvider.js lines 236 to 246 at 29199019", [
        "The constructor limits each batch to one, with no deliberate delay.",
        "It also disables caching, so a read always sees the latest state."], settings),
    Scene("Timing each hop", "Source: trace-request.mjs, 400 samples after warm-up, Node 26.15.1, shared 4-core sandbox, 25 Dec 2026", [
        "The queue takes nearly all of it. ethers drains requests from a timer.",
        "Even a zero-delay timer in Node waits about a millisecond.",
        "Execute contract code and that reverses: the node now does most of the work."], waterfall),
    Scene("The cost only shows on cheap requests", "Source: median_ratio in bench/results/cloudflare-node26.json at 29199019", [
        "In the project's benchmark, simple reads are hundreds of times slower.",
        "Calls that execute contract code take about the same time either way."], ratios),
    Scene("When the node throws", "Sources: src/TevmProvider.js lines 43 to 48 and 289 to 299; evidence/trace.json", [
        "Now send a bad request, with no address. The node's handler throws.",
        "The provider catches that and builds an error reply with the same id.",
        "ethers can then reject the right promise, and the next request still works."], fault),
    Scene("What the design buys", "Source: SAFETY.md, section 3, at 29199019", [
        "You pay a millisecond on small reads, and very little on real calls.",
        "The maintainers measured this and kept ethers' own request loop."], close, 1.4),
])
