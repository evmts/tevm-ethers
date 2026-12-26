---
'@tevm/ethers': patch
---

Export the documented contract helper types in ESM and CommonJS declarations. Expose the ethers Contract and Interface instance types and static methods. Preserve argument checking with overrides, decoded event fields for named queries, and nested array dimensions in method results.

Support wildcard queries and respect all indexed event filters in order in TevmProvider.getLogs and Contract.queryFilter.
