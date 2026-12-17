// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title MockConfidentialToken
/// @notice Minimal ERC-7984-style confidential token for local tests only.
/// @dev Mirrors the semantics the vault relies on: encrypted balances, transfers
///      clamped to the sender balance via `FHE.select`, and per-holder decryption
///      access. The live deployment uses Zama's cUSDCMock instead of this mock.
contract MockConfidentialToken is ZamaMultiChainConfig {
    mapping(address => euint64) private _balances;

    event ConfidentialTransfer(address indexed from, address indexed to, euint64 transferred);

    /// @notice Test faucet: credits `to` with `amount` base units.
    function mint(address to, uint64 amount) external {
        euint64 bal = FHE.add(_balance(to), FHE.asEuint64(amount));
        _balances[to] = bal;
        FHE.allowThis(bal);
        FHE.allow(bal, to);
    }

    /// @notice Transfers an encrypted amount, clamped to the sender balance.
    function confidentialTransfer(address to, euint64 amount) external returns (euint64 transferred) {
        euint64 bal = _balance(msg.sender);
        ebool hasFunds = FHE.le(amount, bal);
        transferred = FHE.select(hasFunds, amount, FHE.asEuint64(0));

        euint64 newFrom = FHE.sub(bal, transferred);
        euint64 newTo = FHE.add(_balance(to), transferred);
        _balances[msg.sender] = newFrom;
        _balances[to] = newTo;

        FHE.allowThis(newFrom);
        FHE.allow(newFrom, msg.sender);
        FHE.allowThis(newTo);
        FHE.allow(newTo, to);
        FHE.allow(transferred, msg.sender);
        FHE.allow(transferred, to);

        emit ConfidentialTransfer(msg.sender, to, transferred);
    }

    /// @notice Returns the encrypted balance handle of `account`.
    function confidentialBalanceOf(address account) external view returns (euint64) {
        return _balances[account];
    }

    function _balance(address account) private returns (euint64) {
        euint64 bal = _balances[account];
        if (euint64.unwrap(bal) == bytes32(0)) {
            bal = FHE.asEuint64(0);
        }
        return bal;
    }
}
