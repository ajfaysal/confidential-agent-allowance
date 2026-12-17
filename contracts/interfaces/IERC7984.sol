// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {euint64} from "@fhevm/solidity/lib/FHE.sol";

/// @title Minimal ERC-7984 confidential token interface used by ConfidentialAllowance.
/// @notice Only the functions the vault calls are declared here. The deployed vault is
///         wired to Zama's cUSDCMock confidential token on BSC testnet.
interface IERC7984 {
    /// @notice Transfers an encrypted amount to `to`, clamping to the sender balance.
    /// @return transferred The encrypted amount actually transferred.
    function confidentialTransfer(address to, euint64 amount) external returns (euint64 transferred);

    /// @notice Returns the encrypted balance handle of `account`.
    function confidentialBalanceOf(address account) external view returns (euint64);
}
