// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

interface IPayToken {
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/// Pays token grants that vest once per day after a cliff. The schedule is fixed at deployment.
/// The vault is allowed to hold less than it owes, as a treasury that tops it up over time does.
contract VestingVault {
    struct Grant {
        bytes32 id;
        address payee;
        uint256 total;
        uint256 cliffDays;
        uint256 durationDays;
    }

    error NothingDue(bytes32 id);
    error VaultShortfall(bytes32 id, uint256 needed, uint256 available);
    error TransferFailed(bytes32 id);

    event Released(bytes32 indexed id, address indexed payee, uint256 amount);

    IPayToken public immutable token;
    uint256 public immutable start;
    mapping(bytes32 id => Grant) private grants;
    mapping(bytes32 id => uint256) public released;

    constructor(IPayToken token_, Grant[] memory grants_) {
        token = token_;
        start = block.timestamp;
        for (uint256 i = 0; i < grants_.length; i++) {
            grants[grants_[i].id] = grants_[i];
        }
    }

    /// Total vested for a grant at any time, past or future.
    function vestedAt(bytes32 id, uint256 timestamp) public view returns (uint256) {
        Grant storage grant = grants[id];
        uint256 day = timestamp <= start ? 0 : (timestamp - start) / 1 days;
        if (day < grant.cliffDays) return 0;
        if (day >= grant.durationDays) return grant.total;
        return grant.total * day / grant.durationDays;
    }

    /// Vested and not paid yet, as of the current block.
    function releasable(bytes32 id) public view returns (uint256) {
        return vestedAt(id, block.timestamp) - released[id];
    }

    function release(bytes32 id) external returns (uint256 amount) {
        amount = releasable(id);
        if (amount == 0) revert NothingDue(id);
        uint256 available = token.balanceOf(address(this));
        if (available < amount) revert VaultShortfall(id, amount, available);

        address payee = grants[id].payee;
        released[id] += amount;
        emit Released(id, payee, amount);
        if (!token.transfer(payee, amount)) revert TransferFailed(id);
    }
}
