---
"@tevm/ethers": minor
---

Support `provider.getSigner()` and `provider.listAccounts()`. The ten prefunded development accounts now act as ethers `JsonRpcSigner`s that send transactions, deploy contracts, and sign messages and typed data, as they do with Hardhat and Anvil. They also work through ethers `BrowserProvider` and any library that takes an EIP-1193 provider. `provider.send('eth_sendTransaction', ...)` from one of these accounts now sends a signed transaction and returns the hash of the mined transaction; it previously returned a hash that no transaction had.
