# tevm-ethers-examples

Runnable examples for [`@tevm/ethers`](https://github.com/evmts/tevm-ethers), the ethers v6 provider that runs an EVM
inside your process. After the install they need no node, RPC key or network.

## Rehearse a vesting payday

A treasury holds pay tokens in a vesting vault. Once a month, an ethers script releases what each grant has vested. It
works today, but the vault was funded for less than it will owe, so on some future payday the script will stop halfway
through the list with some people paid and others not.

[`vesting-payday`](./vesting-payday) runs that same script against an in-process chain, moves the clock from payday to
payday, and reports the date it breaks and the top-up that prevents it.

### Run it

You need Node 22.18 or later (tested on 22.24 and 26.15) and pnpm 10.

```sh
pnpm install --frozen-lockfile
```

The first quarter is fine:

```console
$ node vesting-payday/rehearse.ts --through 90
Vault opens with 24,500 PAY for 5 grants.

day  30  paid 2   1,800 PAY  left 22,700 PAY
day  60  paid 2   1,800 PAY  left 20,900 PAY
day  90  paid 4   9,900 PAY  left 11,000 PAY

OK: 8 Released events total 13,500 PAY, and payees hold 13,500 PAY.
```

The second quarter is not. The command exits with status 1 after paying two of the four grants due on day 180:

```console
$ node vesting-payday/rehearse.ts --through 180
Vault opens with 24,500 PAY for 5 grants.

day  30  paid 2   1,800 PAY  left 22,700 PAY
day  60  paid 2   1,800 PAY  left 20,900 PAY
day  90  paid 4   9,900 PAY  left 11,000 PAY
day 120  paid 4   4,500 PAY  left  6,500 PAY
day 150  paid 3   3,600 PAY  left  2,900 PAY
day 180  paid 2   2,700 PAY  left    200 PAY

SHORTFALL on day 180: GR-103 is due 900 PAY, the vault holds 200 PAY.
Add 4,300 PAY before then to cover every payday through day 180. Check it with:
  node vesting-payday/rehearse.ts --through 180 --top-up 4300
```

The contract's error only says that GR-103 is 700 PAY short. Sending 700 would still fail one grant later, because the
GR-105 cliff opens on the same day. The rehearsal asks the vault what every grant will have vested by then, so the
suggested amount covers the whole payday. Run the command it prints to confirm:

```console
$ node vesting-payday/rehearse.ts --through 180 --top-up 4300
Vault opens with 28,800 PAY for 5 grants.

day  30  paid 2   1,800 PAY  left 27,000 PAY
day  60  paid 2   1,800 PAY  left 25,200 PAY
day  90  paid 4   9,900 PAY  left 15,300 PAY
day 120  paid 4   4,500 PAY  left 10,800 PAY
day 150  paid 3   3,600 PAY  left  7,200 PAY
day 180  paid 4   7,200 PAY  left      0 PAY

OK: 19 Released events total 28,800 PAY, and payees hold 28,800 PAY.
```

To try your own schedule, edit [`grants.json`](./vesting-payday/grants.json). The people and addresses in it are made up.

### What to copy into your project

Three things behave differently from Hardhat or Anvil, and each one is handled in a single place here:

- **Custom errors.** ethers reports `missing revert data` for a Tevm revert, and `error.revert` is null. The data is
  there, one level deeper than ethers looks. `decodeRevert` in [`payday.ts`](./vesting-payday/payday.ts) finds it, and
  also works with nodes that return it in the usual place.
- **Gas limits.** Tevm estimates exactly the gas used. A contract that calls another contract needs slightly more than
  that, so with the default ethers gas limit the transaction is mined and reverts with no reason. `runPayday` adds 20%.
- **Time.** `evm_increaseTime` and `evm_setNextBlockTimestamp` are not implemented. `advanceTo` in
  [`chain.ts`](./vesting-payday/chain.ts) uses `provider.tevm.mine` instead. The clock only moves forward.

`payday.ts` does not depend on the in-process chain. It takes a vault connected to any ethers signer, so you can point the
same function at a live network once the rehearsal passes.

### Files

| File | Purpose |
| --- | --- |
| `payday.ts` | The job being rehearsed: typed contract, releases, error decoding |
| `chain.ts` | The in-process chain: deploys the token and vault, funds the vault, moves the clock |
| `rehearse.ts` | The command line: runs each payday, reports shortfalls, checks events against balances |
| `VestingVault.sol`, `compile.ts`, `abi.ts` | The contract, its compiler step, and the const ABI that types it |

If you change the contract, update `abi.ts` as well. `compile.ts` stops with the expected signatures when they differ.

## Smoke check

```sh
pnpm smoke
```

This type-checks the project, runs the three commands above and compares their output and exit status with this README.
It also checks that a top-up of 4,299 PAY still fails.

## Versions

| Package | Pin | Why |
| --- | --- | --- |
| `@tevm/ethers` | `1.0.0-next.148` | The latest release on npm. A build of the unreleased `1.0.0` from main also passes |
| `@ethereumjs/*` | `10.1.2` | Set in `pnpm-workspace.yaml`, see below |
| `viem` | `2.46.0` | The newest version Tevm supports |
| `solc` | `0.8.30` | Compiles the vault, no Foundry or Hardhat needed |

If your own project fails with this error, a fresh install picked up `@ethereumjs/evm` 10.2.0, which removed an export
that Tevm imports:

```text
SyntaxError: The requested module '@ethereumjs/evm' does not provide an export named 'EOFContainer'
```

Copy the `overrides` from [`pnpm-workspace.yaml`](./pnpm-workspace.yaml) and install again.
