"""Snapshot the public npm registry facts used by the state video (anonymous, read-only).

python3 collect_registry.py > evidence/registry.json
"""
import datetime
import json
import urllib.parse
import urllib.request
from collections import Counter

PACKAGES = ["@tevm/ethers", "@foundry-rs/anvil", "hardhat", "@nomicfoundation/hardhat-ethers", "ganache", "viem", "ethers", "@ethereumjs/evm"]
snapshot = {"retrieved_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%MZ"), "packages": {}}
for name in PACKAGES:
    url = "https://registry.npmjs.org/" + urllib.parse.quote(name, safe="@")
    with urllib.request.urlopen(url, timeout=60) as response:
        data = json.load(response)
    latest = data["dist-tags"]["latest"]
    entry = {
        "url": url,
        "latest": latest,
        "latest_published": data["time"][latest],
        "description": data["versions"][latest].get("description"),
    }
    if name == "@tevm/ethers":
        times = {v: data["time"][v] for v in data["versions"]}
        entry["dist_tags"] = data["dist-tags"]
        entry["versions"] = len(times)
        entry["first_published"] = min(times.values())
        entry["rc_published"] = times[data["dist-tags"]["rc"]]
        entry["has_1_0_0"] = "1.0.0" in times
        entry["per_quarter"] = dict(sorted(Counter(f"{t[:4]}Q{(int(t[5:7]) + 2) // 3}" for t in times.values()).items()))
    if name == "viem":
        entry["2.46.0_published"] = data["time"]["2.46.0"]
    snapshot["packages"][name] = entry
print(json.dumps(snapshot, indent=1))
