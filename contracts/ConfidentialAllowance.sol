// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "./interfaces/IERC7984.sol";

/// @title ConfidentialAllowance
/// @author DevFaysal
/// @notice A budget-capped payment vault for AI agents, enforced on encrypted values.
/// @dev The owner funds the vault with an ERC-7984 confidential token and sets an
///      encrypted per-call cap and encrypted daily budget. The agent can only pay
///      allowlisted providers, and every payment is checked with FHE comparisons
///      (`FHE.le`) on ciphertext: an over-cap or over-budget payment is clamped to
///      zero by `FHE.select` inside the same transaction. Amounts, caps, balances
///      and spend never appear in plaintext on-chain. Wallet addresses, the token
///      contract and transaction timing remain public, as with any confidential
///      token: this is confidentiality, not anonymity.
///
///      Access control: the owner can decrypt caps, spend and receipts; a provider
///      can decrypt only the receipt of its own payment (to verify it covers the
///      quoted price); nobody else can decrypt anything.
contract ConfidentialAllowance is ZamaMultiChainConfig {
    /// @notice The confidential token the vault holds and pays out.
    IERC7984 public immutable token;

    /// @notice Vault owner: sets caps, manages providers, can withdraw.
    address public owner;

    /// @notice The only address allowed to request payments.
    address public agent;

    /// @notice Providers the agent is allowed to pay. Addresses are public by design.
    mapping(address => bool) public providers;

    /// @notice Single-use invoice ids (replay protection).
    mapping(bytes32 => bool) public usedInvoices;

    euint64 private _perCallCap;
    euint64 private _dailyBudget;
    euint64 private _spentToday;
    uint256 private _dayIndex;

    mapping(bytes32 => euint64) private _receipts;

    event CapsUpdated();
    event AgentUpdated(address indexed agent);
    event ProviderUpdated(address indexed provider, bool allowed);
    event Payment(bytes32 indexed invoiceId, address indexed provider, euint64 transferred);
    event Withdrawal(euint64 transferred);

    error NotOwner();
    error NotAgent();
    error ProviderNotAllowed();
    error InvoiceAlreadyUsed();
    error ZeroAddress();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyAgent() {
        if (msg.sender != agent) revert NotAgent();
        _;
    }

    /// @param token_ ERC-7984 confidential token held by the vault.
    /// @param agent_ Initial agent address allowed to request payments.
    constructor(address token_, address agent_) {
        if (token_ == address(0) || agent_ == address(0)) revert ZeroAddress();
        token = IERC7984(token_);
        owner = msg.sender;
        agent = agent_;
        _dayIndex = block.timestamp / 1 days;

        _perCallCap = FHE.asEuint64(0);
        _dailyBudget = FHE.asEuint64(0);
        _spentToday = FHE.asEuint64(0);
        _allowOwner(_perCallCap);
        _allowOwner(_dailyBudget);
        _allowOwner(_spentToday);

        emit AgentUpdated(agent_);
    }

    /// @notice Sets the encrypted per-call cap and encrypted daily budget.
    /// @dev Both values arrive as encrypted inputs; the plaintext never touches the chain.
    function setCaps(
        externalEuint64 perCallCap,
        bytes calldata capProof,
        externalEuint64 dailyBudget,
        bytes calldata budgetProof
    ) external onlyOwner {
        _perCallCap = FHE.fromExternal(perCallCap, capProof);
        _dailyBudget = FHE.fromExternal(dailyBudget, budgetProof);
        _allowOwner(_perCallCap);
        _allowOwner(_dailyBudget);
        emit CapsUpdated();
    }

    /// @notice Replaces the agent address.
    function setAgent(address agent_) external onlyOwner {
        if (agent_ == address(0)) revert ZeroAddress();
        agent = agent_;
        emit AgentUpdated(agent_);
    }

    /// @notice Adds or removes a provider from the allowlist.
    function setProvider(address provider, bool allowed) external onlyOwner {
        if (provider == address(0)) revert ZeroAddress();
        providers[provider] = allowed;
        emit ProviderUpdated(provider, allowed);
    }

    /// @notice Pays `provider` for one API call, enforcing the encrypted caps on-chain.
    /// @dev The payable amount is `amount` when it fits the per-call cap and the
    ///      remaining daily budget, and encrypted zero otherwise. The token transfer
    ///      itself clamps to the vault balance. The invoice id is consumed either way,
    ///      so a refused payment cannot be retried under the same invoice. The
    ///      returned receipt handle is decryptable by the provider and the owner only.
    /// @param provider Allowlisted payment recipient.
    /// @param amount Encrypted payment amount (token base units).
    /// @param proof Input proof for `amount`.
    /// @param invoiceId Single-use invoice identifier from the provider's quote.
    /// @return transferred Encrypted amount actually transferred (zero when refused).
    function pay(
        address provider,
        externalEuint64 amount,
        bytes calldata proof,
        bytes32 invoiceId
    ) external onlyAgent returns (euint64 transferred) {
        if (!providers[provider]) revert ProviderNotAllowed();
        if (usedInvoices[invoiceId]) revert InvoiceAlreadyUsed();
        usedInvoices[invoiceId] = true;

        _rollDay();

        euint64 amt = FHE.fromExternal(amount, proof);
        ebool withinCap = FHE.le(amt, _perCallCap);
        ebool withinBudget = FHE.le(FHE.add(_spentToday, amt), _dailyBudget);
        euint64 payableAmt = FHE.select(FHE.and(withinCap, withinBudget), amt, FHE.asEuint64(0));

        FHE.allowTransient(payableAmt, address(token));
        transferred = token.confidentialTransfer(provider, payableAmt);

        _spentToday = FHE.add(_spentToday, transferred);
        _allowOwner(_spentToday);

        _receipts[invoiceId] = transferred;
        FHE.allowThis(transferred);
        FHE.allow(transferred, provider);
        FHE.allow(transferred, owner);

        emit Payment(invoiceId, provider, transferred);
    }

    /// @notice Withdraws vault funds back to the owner (encrypted amount, clamped to balance).
    function withdraw(externalEuint64 amount, bytes calldata proof) external onlyOwner returns (euint64 transferred) {
        euint64 amt = FHE.fromExternal(amount, proof);
        FHE.allowTransient(amt, address(token));
        transferred = token.confidentialTransfer(owner, amt);
        FHE.allow(transferred, owner);
        emit Withdrawal(transferred);
    }

    /// @notice Encrypted per-call cap handle (decryptable by the owner only).
    function getPerCallCap() external view returns (euint64) {
        return _perCallCap;
    }

    /// @notice Encrypted daily budget handle (decryptable by the owner only).
    function getDailyBudget() external view returns (euint64) {
        return _dailyBudget;
    }

    /// @notice Encrypted amount spent in the current day window (owner only).
    function getSpentToday() external view returns (euint64) {
        return _spentToday;
    }

    /// @notice Current day window index (block timestamp / 86400).
    function getDayIndex() external view returns (uint256) {
        return _dayIndex;
    }

    /// @notice Encrypted receipt for an invoice (decryptable by its provider and the owner).
    function getReceipt(bytes32 invoiceId) external view returns (euint64) {
        return _receipts[invoiceId];
    }

    /// @notice Encrypted vault balance handle from the token contract.
    function getVaultBalance() external view returns (euint64) {
        return token.confidentialBalanceOf(address(this));
    }

    /// @notice Grants the owner decryption access to the current vault balance handle.
    /// @dev The token ACLs balances to the vault itself; the vault re-grants the
    ///      current handle to the owner so the owner can view the balance. New
    ///      balance handles after later transfers need a fresh grant.
    function grantBalanceView() external onlyOwner {
        FHE.allow(token.confidentialBalanceOf(address(this)), owner);
    }

    function _rollDay() private {
        uint256 today = block.timestamp / 1 days;
        if (today != _dayIndex) {
            _dayIndex = today;
            _spentToday = FHE.asEuint64(0);
            _allowOwner(_spentToday);
        }
    }

    function _allowOwner(euint64 value) private {
        FHE.allowThis(value);
        FHE.allow(value, owner);
    }
}
