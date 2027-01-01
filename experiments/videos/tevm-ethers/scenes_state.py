"""State: the code in main has moved past what npm installs. Every figure comes from evidence/."""
import json

from kit import *

REG = json.loads((ROOT / "evidence/registry.json").read_text())["packages"]
PKG = REG["@tevm/ethers"]
RELEASES = json.loads((ROOT / "evidence/releases.json").read_text())
MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()
QUARTERS = ["2023Q4"] + [f"{y}Q{q}" for y in (2024, 2025, 2026) for q in (1, 2, 3, 4)]


def day(stamp):
    return f"{int(stamp[8:10])} {MONTHS[int(stamp[5:7]) - 1]} {stamp[:4]}"


def intro(c, t, s):
    a = ramp(t, 0.2)
    c.text(56, 190, "@tevm/ethers", 76, "monob", TEAL, max(a, .05))
    c.text(56, 296, "ethers.js v6 on an EVM that runs inside your own process", 30, "sans", INK, ramp(t, 0.6))
    b = ramp(t, s.cue(1))
    c.rect(56, 390, 1168, 120, CARD, b, outline=LINE)
    for i, (k, v) in enumerate([("Repository", "main @ 29199019"), ("Snapshot", "25 Dec 2026"), ("License", "MIT")]):
        c.text(86 + i * 400, 412, k, 18, "sans", MUTED, b, CARD)
        c.text(86 + i * 400, 444, v, 28, "bold", INK, b, CARD)


def workflow(c, t, s):
    boxes = [("beforeEach", "create a provider"), ("your ethers code", "contracts, signers"), ("assert", "receipts, balances"), ("next test", "a fresh EVM")]
    for i, (head, sub) in enumerate(boxes):
        a, x = ramp(t, 0.3 + i * 0.7), 56 + i * 300
        c.rect(x, 160, 256, 130, CARD, a, outline=TEAL)
        c.text(x + 128, 202, head, 23, "bold", INK, a, CARD, "mm", 236)
        c.text(x + 128, 244, sub, 20, "sans", MUTED, a, CARD, "mm", 236)
        if i:
            c.arrow(x - 42, 225, x - 8, 225, TEAL, ramp(t, 0.1 + i * 0.7, 0.4))
    b = ramp(t, s.cue(1))
    c.text(56, 350, "What the guide says you do not manage", 22, "bold", INK, b)
    for i, name in enumerate(["a node binary", "a port", "beforeAll process setup"]):
        x = 56 + i * 396
        c.rect(x, 396, 376, 84, "#EFECE3", b, outline=LINE)
        c.text(x + 188, 438, name, 24, "sans", MUTED, b, "#EFECE3", "mm")
        k = ramp(t, s.cue(1) + 0.6 + i * 0.4, 0.4)
        if k > 0.02:
            c.d.line((x + 40, 439, x + 40 + 296 * k, 439), fill=rgb(RED), width=3)


def cadence(c, t, s):
    base, left, step, top = 520, 100, 86, 190
    for v in (0, 10, 20, 30, 40):
        y = base - v * 8
        c.d.line((left - 8, y, 1224, y), fill=rgb(LINE), width=1)
        c.text(left - 18, y, str(v), 17, "mono", MUTED, anchor="rm")
    c.text(56, 124, "npm versions of @tevm/ethers published per quarter", 21, "sans", MUTED)
    for i, q in enumerate(QUARTERS):
        n, a = PKG["per_quarter"].get(q, 0), ramp(t, 0.3 + i * 0.12, 0.6)
        x = left + 8 + i * step
        late = i >= 7
        color = AMBER if late and t > s.cue(1) else TEAL
        c.rect(x, base - n * 8 * a, 60, n * 8 * a, color, 1, r=4)
        c.text(x + 30, base - n * 8 * a - 16, str(n), 20, "bold", INK if n else MUTED, a, anchor="mm")
        c.text(x + 30, base + 20, q[4:], 17, "mono", MUTED, anchor="mm")
        if q.endswith("Q1") or i == 0:
            c.text(x + 30, base + 46, q[:4], 17, "monob", INK, anchor="mm")
    b = ramp(t, s.cue(1))
    c.rect(740, 200, 484, 104, CARD, b, outline=AMBER)
    c.text(764, 218, "102 versions in total", 26, "bold", INK, b, CARD)
    c.text(764, 258, "2 of them since July 2025", 24, "sans", AMBER, b, CARD)


def gap(c, t, s):
    y = 200
    c.d.line((90, y, 1190, y), fill=rgb(LINE), width=4)
    marks = [(180, "next.148", "npm latest", PKG["latest_published"], AMBER), (654, "rc.151", "npm rc tag", PKG["rc_published"], AMBER),
             (1090, "1.0.0", "main, not on npm", "2026-12-19", TEAL)]
    for i, (x, name, sub, when, color) in enumerate(marks):
        a = ramp(t, 0.3 + i * 0.6)
        c.dot(x, y, 11, color, a)
        c.text(x, y - 42, name, 26, "monob", color, a, anchor="mm")
        c.text(x, y + 34, day(when), 21, "bold", INK, a, anchor="mm")
        c.text(x, y + 62, sub, 19, "sans", MUTED, a, anchor="mm")
    b = ramp(t, s.cue(1))
    c.rect(56, 306, 1168, 270, CARD, b, outline=LINE)
    for x, head in ((84, "Behaviour in README or changelog"), (620, "next.148"), (820, "rc.151"), (1020, "main")):
        c.text(x, 324, head, 20, "bold", MUTED, b, CARD)
    rows = [("provider.send('eth_chainId', [])", "send_chainId"), ("provider.request({ method })", "readme_request"),
            ("bad params become an RPC error", "invalid_params"), ("clear TypeError for a bad client", "primitive_client")]
    for r, (label, key) in enumerate(rows):
        yy, a = 372 + r * 48, ramp(t, s.cue(1) + 0.4 + r * 0.5)
        c.text(84, yy, label, 20, "mono" if r < 2 else "sans", INK, a, CARD)
        for x, release in zip((620, 820, 1020), RELEASES):
            v = release[key]
            good = {"invalid_params": v.get("code") == "UNKNOWN_ERROR", "primitive_client": "Expected a Tevm node" in v.get("message", "")}.get(key, v["ok"])
            c.text(x, yy, "yes" if good else "no", 22, "bold", TEAL if good else RED, a, CARD)


def install(c, t, s):
    c.code(56, 128, 1168, ["$ pnpm add @tevm/ethers ethers tevm@1.0.0-next.149 viem@2.46.0", "$ node hello.mjs"], 20, title="README install command, fresh project, ES modules")
    a = ramp(t, s.cue(0) + 2.2)
    c.rect(56, 264, 1168, 92, "#FBEDEA", a, outline=RED)
    c.text(82, 280, "SyntaxError: The requested module '@ethereumjs/evm'", 22, "mono", RED, a, "#FBEDEA", maxw=1120)
    c.text(82, 314, "does not provide an export named 'EOFContainer'", 22, "mono", RED, a, "#FBEDEA")
    for i, (x, head, ver, result, color, cue) in enumerate([
            (56, "Fresh install", "@ethereumjs/evm 10.2.0", "import fails", RED, 1), (656, "Repository lockfile", "@ethereumjs/evm 10.1.2", "import works", TEAL, 2)]):
        b = ramp(t, s.cue(cue))
        c.rect(x, 384, 568, 190, CARD, b, outline=color)
        c.text(x + 28, 404, head, 24, "bold", INK, b, CARD)
        c.text(x + 28, 444, ver, 23, "mono", INK, b, CARD)
        c.text(x + 28, 484, "published 17 Dec 2026" if i == 0 else "pin the @ethereumjs set to 10.1.2", 21, "sans", MUTED, b, CARD)
        c.text(x + 28, 522, result, 28, "bold", color, b, CARD)


def field(c, t, s):
    cols = (84, 470, 640, 850)
    c.rect(56, 122, 1168, 330, CARD, 1, outline=LINE)
    for x, h in zip(cols, ("Local EVM option", "Latest", "Published", "npm describes it as")):
        c.text(x, 140, h, 19, "bold", MUTED, 1, CARD)
    rows = [("@tevm/ethers", "ethers utilities for Tevm"), ("@foundry-rs/anvil", "local development node"), ("hardhat", "extensible developer tool"),
            ("@nomicfoundation/hardhat-ethers", "Hardhat plugin for ethers"), ("ganache", "local blockchain library, cli")]
    for i, (name, what) in enumerate(rows):
        a, y = ramp(t, 0.3 + i * 0.45), 184 + i * 52
        p = REG[name]
        c.text(cols[0], y, name, 19, "monob" if i == 0 else "mono", TEAL if i == 0 else INK, a, CARD, maxw=376)
        c.text(cols[1], y, p["latest"].replace("1.0.0-", ""), 20, "mono", INK, a, CARD)
        c.text(cols[2], y, day(p["latest_published"]), 20, "sans", INK, a, CARD)
        c.text(cols[3], y, what, 20, "sans", MUTED, a, CARD, maxw=350)
    b = ramp(t, s.cue(1))
    c.rect(56, 476, 1168, 104, "#FBF1E6", b, outline=AMBER)
    c.text(84, 492, "viem ceiling in package.json: 2.46.0, published " + day(REG["viem"]["2.46.0_published"]), 23, "bold", INK, b, "#FBF1E6")
    c.text(84, 532, f"viem latest: {REG['viem']['latest']}, published {day(REG['viem']['latest_published'])}", 23, "sans", AMBER, b, "#FBF1E6")


def unknown(c, t, s):
    items = [("npm downloads", "download API not reachable here"), ("GitHub stars, issues", "repository API not enabled here"),
             ("Dependent projects", "count not retrieved"), ("Named users", "none listed in README or docs")]
    for i, (head, why) in enumerate(items):
        x, y, a = 56 + i % 2 * 596, 140 + i // 2 * 200, ramp(t, 0.2 + i * 0.45)
        c.rect(x, y, 572, 172, "#EFECE3", a, outline=LINE)
        c.text(x + 28, y + 24, head, 26, "bold", INK, a, "#EFECE3")
        c.text(x + 28, y + 68, "unavailable", 34, "monob", MUTED, a, "#EFECE3")
        c.text(x + 28, y + 122, why, 20, "sans", MUTED, a, "#EFECE3")
    c.text(56, 556, "Publishing cadence is activity by maintainers. It is not a measure of use.", 23, "sans", INK, ramp(t, s.cue(1)))


def close(c, t, s):
    for i, (head, sub) in enumerate([("Evaluating today", "Build main with its lockfile"), ("Installing from npm", "Pin the @ethereumjs packages to 10.1.2"), ("Waiting", "Watch for 1.0.0 to appear under npm latest")]):
        a, y = ramp(t, 0.2 + i * 0.7), 150 + i * 140
        c.rect(56, y, 1168, 116, CARD, a, outline=TEAL if i < 2 else AMBER)
        c.text(92, y + 58, str(i + 1), 44, "bold", TEAL if i < 2 else AMBER, a, CARD, "lm")
        c.text(160, y + 22, head, 28, "bold", INK, a, CARD)
        c.text(160, y + 64, sub, 24, "sans", MUTED, a, CARD)


VIDEO = Video("state", "TEVM-ETHERS / STATE", [
    Scene("An ethers provider with the chain built in", "Source: README.md, LICENSE at 29199019", [
        "@tevm/ethers runs ethers v6 code against an in-memory EVM.",
        "This is where it stands on 25 December 2026."], intro),
    Scene("The workflow it documents is testing", "Source: site/src/pages/guides/testing.mdx at 29199019", [
        "The project's guide shows one pattern: a new provider for each test.",
        "There is no node to start, no port, and no process to clean up."], workflow),
    Scene("Releases came quickly, then nearly stopped", "Source: registry.npmjs.org/@tevm/ethers, retrieved 25 Dec 2026. 2026 Q4 is to date.", [
        "Publishing peaked at 38 versions in the second quarter of 2024.",
        "Since July 2025 there have been two."], cadence),
    Scene("The repository is ahead of npm", "Sources: npm registry; probe-release.mjs run on all three builds, 25 Dec 2026. Main date: source archive timestamp.", [
        "npm still serves next.148 from October 2025. Main says 1.0.0.",
        "We ran the same probe on all three builds. Only main has the README's request method and both error fixes."], gap),
    Scene("A fresh install currently fails to import", "Sources: install-check.sh, 25 Dec 2026; registry.npmjs.org/@ethereumjs/evm; pnpm-lock.yaml", [
        "We ran the README's install command in an empty project. The import failed.",
        "A dependency released on 17 December dropped an export that Tevm uses.",
        "The repository's lockfile holds the earlier version, and that works."], install),
    Scene("Anvil and Hardhat keep shipping", "Sources: registry.npmjs.org for each package, retrieved 25 Dec 2026; package.json at 29199019", [
        "Anvil and Hardhat both had stable releases in 2026. Ganache's last was in 2023.",
        "Tevm also caps viem at a February version, well behind the current one."], field),
    Scene("What we could not measure", "Not estimated: these figures were unavailable when this video was made.", [
        "Downloads, stars, dependents and named users were unavailable, so none are shown.",
        "Release counts are not adoption."], unknown),
    Scene("If you are considering it", "Sources: as cited in the previous scenes", [
        "To try it now, build main with its lockfile, or pin those packages.",
        "Otherwise, wait for 1.0.0 to reach npm."], close, 1.2),
])
