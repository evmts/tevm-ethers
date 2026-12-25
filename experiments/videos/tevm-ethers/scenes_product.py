"""Product: test an ERC-20 allowance end to end. Code is from examples/allowance.mjs, output from evidence/allowance.txt."""
from kit import *

OUTPUT = (ROOT / "evidence/allowance.txt").read_text().splitlines()

SETUP = ["const provider = await TevmProvider.createMemoryProvider({ miningConfig: { type: 'auto' } })",
         "const owner = new Wallet(PREFUNDED_PRIVATE_KEYS[0], provider)",
         "const spender = new Wallet(PREFUNDED_PRIVATE_KEYS[1], provider)"]
DEPLOY = ["const factory = new ContractFactory(ERC20.abi, ERC20.bytecode, owner)",
          "const deployed = await factory.deploy('Demo Token', 'DEMO')",
          "await deployed.deploymentTransaction().wait()",
          "const token = new Contract(await deployed.getAddress(), ERC20.abi, owner)"]
APPROVE = ["const tx = await token.approve(spender.address, 42n)", "const receipt = await tx.wait()",
           "const after = await token.allowance(owner.address, spender.address)",
           "assert.equal(receipt.status, 1)", "assert.equal(after, 42n)"]
OVERSPEND = ["const asSpender = new Contract(token.target, ERC20.abi, spender)",
             "asSpender.transferFrom.staticCall(owner.address, spender.address, 43n)",
             "const revert = asSpender.interface.parseError(error.info.error.data.data)",
             "assert.equal(revert?.name, 'ERC20InsufficientAllowance')"]
SNIPPETS = {"SETUP": SETUP, "DEPLOY": DEPLOY, "APPROVE": APPROVE, "OVERSPEND": OVERSPEND}


def out(prefix):
    return next(line for line in OUTPUT if line.startswith(prefix))


def terminal(c, x, y, w, rows, t, start, gap=0.6, size=21):
    """Output lines appear one by one."""
    c.rect(x, y, w, 50 + 36 * len(rows), "#FFFFFF", 1, outline=LINE)
    c.text(x + 22, y + 12, "output", 16, "monob", TEAL, 1, CARD)
    for i, row in enumerate(rows):
        c.text(x + 22, y + 40 + i * 36, row, size, "mono", INK, ramp(t, start + i * gap, 0.3), CARD, maxw=w - 40)


def meter(c, y, allowed, attempt=0.0, a=1.0):
    """Allowance gauge: 0 to 50 tokens units across 1000 px."""
    x, w = 140, 1000
    c.rect(x, y, w, 34, "#E6E2D6", a, r=8)
    if allowed > 0:
        c.rect(x, y, w * allowed / 50, 34, TEAL, a, r=8)
    c.text(x, y - 30, f"allowance: {round(allowed)}", 22, "bold", TEAL, a)
    if attempt > 0:
        c.rect(x, y + 46, w * 43 / 50 * attempt, 22, RED, a, r=6)
        c.text(x + w, y + 46, "spend 43", 20, "bold", RED, attempt, anchor="ra")


def goal(c, t, s):
    cards = [("Input", ["an ERC-20 contract", "two funded wallets"], BLUE), ("Action", ["deploy the token", "approve 42 units"], TEAL),
             ("Output", ["a receipt, an event", "allowance of 42"], TEAL), ("Proof", ["spending 43", "is rejected"], AMBER)]
    for i, (head, rows, color) in enumerate(cards):
        a, x = ramp(t, 0.2 + i * 0.7), 56 + i * 298
        c.rect(x, 170, 274, 230, CARD, a, outline=color)
        c.rect(x, 170, 274, 12, color, a, r=5)
        c.text(x + 26, 206, head, 32, "bold", color, a, CARD)
        c.lines(x + 26, 272, rows, 23, 40, a=a, under=CARD, maxw=236)
    b = ramp(t, s.cue(1))
    c.text(56, 460, "No node process. No RPC URL. No test ether to request.", 30, "bold", INK, b)


def build(c, t, s):
    rows = ["$ git clone https://github.com/evmts/tevm-ethers && cd tevm-ethers", "$ pnpm install --frozen-lockfile", "$ pnpm build",
            "$ node experiments/videos/tevm-ethers/examples/allowance.mjs"]
    c.code(56, 140, 1168, rows, 24, shown=1 + int(max(0, t - 0.6) / 1.1), title="terminal: Node 26, pnpm 12, with this video bundle copied into the checkout")
    a = ramp(t, s.cue(1))
    c.rect(56, 420, 1168, 130, "#FBF1E6", a, outline=AMBER)
    c.text(84, 440, "Why not install from npm?", 25, "bold", AMBER, a, "#FBF1E6")
    c.text(84, 482, "On 25 Dec 2026 a fresh install from npm fails to import. The lockfile avoids it.", 23, "sans", INK, a, "#FBF1E6", maxw=1110)


def setup(c, t, s):
    c.code(56, 128, 1168, SETUP, 19, hi=(0,) if t < s.cue(1) else (1, 2), title="allowance.mjs")
    terminal(c, 56, 300, 520, [out("chainId"), out("block  ")], t, s.cue(0) + 1.6)
    a = ramp(t, s.cue(1))
    for i, name in enumerate(("owner", "spender")):
        x = 640 + i * 300
        c.rect(x, 300, 284, 122, CARD, a, outline=BLUE)
        c.text(x + 24, 320, name, 26, "bold", BLUE, a, CARD)
        c.text(x + 24, 366, "prefunded wallet", 21, "sans", MUTED, a, CARD)
    c.text(56, 480, "0x384 is 900, Tevm's default chain id. Block 0 means a new chain.", 24, "sans", INK, ramp(t, 3.2))
    c.text(56, 524, "auto mining: every transaction gets its own block", 24, "sans", MUTED, ramp(t, s.cue(1) + 1))


def deploy(c, t, s):
    c.code(56, 128, 1168, DEPLOY, 21, hi=(1, 2) if t < s.cue(1) else (3,), title="allowance.mjs")
    terminal(c, 56, 332, 1168, [out("token"), out("before")], t, s.cue(1) + 0.8)
    meter(c, 516, 0, a=ramp(t, s.cue(1) + 1.2))


def approve(c, t, s):
    second = t > s.cue(1)
    c.code(56, 118, 1168, APPROVE, 21, hi=(3, 4) if second else (0, 1), title="allowance.mjs")
    terminal(c, 56, 346, 1168, [out("status"), out("after"), out("event")], t, s.cue(0) + 2.0, 0.9)
    meter(c, 550, 42 * ramp(t, s.cue(0) + 2.4, 1.4))


def overspend(c, t, s):
    c.code(56, 118, 1168, OVERSPEND, 21, hi=(1,) if t < s.cue(1) else (2, 3), title="allowance.mjs (promise handling omitted)")
    terminal(c, 56, 316, 1168, [out("overspend")], t, s.cue(1) + 0.5)
    meter(c, 460, 42, ramp(t, 1.0, 1.6))
    c.text(140, 552, "42 allowed, 43 requested: the contract reverts", 22, "sans", INK, ramp(t, s.cue(1) + 1.2))


def verify(c, t, s):
    c.rect(56, 122, 640, 466, CODE_BG, 1, r=12)
    c.text(78, 136, "complete output of allowance.mjs", 16, "mono", "#9FB0C0", 1, CODE_BG)
    for i, row in enumerate(OUTPUT):
        ok = row.startswith("OK")
        c.text(78, 172 + i * 36, row, 19, "monob" if ok else "mono", "#7FD6B8" if ok else CODE_FG, ramp(t, 0.2 + i * 0.18, 0.25), CODE_BG, maxw=600)
    for i, (head, sub) in enumerate([("status 1", "the transaction succeeded"), ("after 42n", "state really changed"), ("Approval 42n", "the event matches"),
                                     ("overspend rejected", "the limit is enforced"), ("OK line, exit code 0", "every assertion held")]):
        a, y = ramp(t, s.cue(1) + i * 0.45), 128 + i * 92
        c.rect(728, y, 496, 78, CARD, a, outline=TEAL)
        c.text(752, y + 10, head, 23, "bold", TEAL, a, CARD)
        c.text(752, y + 42, sub, 20, "sans", INK, a, CARD)


VIDEO = Video("product", "TEVM-ETHERS / PRODUCT", [
    Scene("Test a token allowance without a node", "Example: examples/allowance.mjs in this bundle, using the ERC20 contract from @tevm/contract", [
        "We will approve a spender for 42 units and prove the limit holds.",
        "Everything runs inside one Node process."], goal),
    Scene("Build it from the repository", "Checked at 29199019 with Node 26.15.1 and pnpm 12.30.1", [
        "Clone, install from the lockfile, build, then run the script.",
        "Use the lockfile for now. A fresh install from npm breaks on a newer dependency."], build),
    Scene("Step 1: create the chain and two wallets", "Code: examples/allowance.mjs. Output: evidence/allowance.txt", [
        "One call creates the chain. It reports chain 900 at block zero.",
        "Tevm's prefunded keys give ordinary ethers wallets that can already pay for gas."], setup),
    Scene("Step 2: deploy the token", "Code: examples/allowance.mjs. Output: evidence/allowance.txt", [
        "Deployment uses the standard ethers contract factory.",
        "The typed contract reads the token's name, and an allowance of zero."], deploy),
    Scene("Step 3: approve 42", "Code: examples/allowance.mjs, two console.log lines omitted. Output: evidence/allowance.txt", [
        "Now the owner approves 42. The transaction is mined at once.",
        "Status one, an allowance of 42, and an Approval event with the same value."], approve),
    Scene("Step 4: try to spend 43", "Code: examples/allowance.mjs. Output: evidence/allowance.txt", [
        "A passing test should also show what fails. The spender asks for 43.",
        "The contract refuses, and its error decodes to the allowance and the amount."], overspend),
    Scene("How to tell it worked", "Output: evidence/allowance.txt, recorded 25 Dec 2026", [
        "The whole run fits on one screen.",
        "Look for these five signs. If any assertion fails, the script exits with an error instead."], verify, 1.4),
])
