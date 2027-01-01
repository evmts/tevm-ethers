// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// Original fixture for PORT-4019: a pool whose liquidity is split over 24 price bands, so a large
/// trade walks many storage slots. It is a benchmark workload, not a production AMM.
contract BandPool {
    uint256 public feeBps; // slot 0
    uint256 public depth; // slot 1: multiplier in 1e4 units, the "liquidity shock" axis
    uint256[24] internal bandLiquidity; // slots 2..25
    uint256[24] internal bandPrice; // slots 26..49, 1e18 units of output per input
    mapping(address => uint256) public balanceOf; // slot 50

    error TradeTooLarge(uint256 unfilled);

    function quote(uint256 amountIn) public view returns (uint256 out, uint256 bands) {
        uint256 left = amountIn - (amountIn * feeBps) / 10_000;
        for (uint256 i = 0; i < 24; i++) {
            if (left == 0) return (out, bands);
            uint256 capacity = (bandLiquidity[i] * depth) / 10_000;
            uint256 take = left < capacity ? left : capacity;
            out += (take * bandPrice[i]) / 1e18;
            left -= take;
            bands++;
        }
        if (left != 0) revert TradeTooLarge(left);
    }

    function trade(uint256 amountIn, uint256 minOut) external returns (uint256 out) {
        (out,) = quote(amountIn);
        require(out >= minOut, "slippage");
        balanceOf[msg.sender] += out;
    }

    /// Touches the block environment, precompiles and account queries, for parity checks.
    function environment(uint256 salt) external view returns (bytes32) {
        (bool ok, bytes memory id) = address(4).staticcall(abi.encode(salt, block.chainid));
        require(ok);
        return keccak256(abi.encode(
            block.number, block.timestamp, block.basefee, block.coinbase, block.gaslimit, block.prevrandao,
            msg.sender, tx.origin, tx.gasprice, address(this).balance, address(this).code.length, sha256(id),
            ripemd160(id), ecrecover(bytes32(salt), 27, bytes32(uint256(1)), bytes32(uint256(1)))
        ));
    }

    function oldBlockHash(uint256 n) external view returns (bytes32) {
        return blockhash(n);
    }

    function spin(uint256 rounds) external pure returns (uint256 x) {
        for (uint256 i = 0; i < rounds; i++) x = uint256(keccak256(abi.encode(x, i)));
    }

    function burnAll() external pure {
        assembly { invalid() }
    }
}
