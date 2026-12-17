// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "./interfaces/IERC7984.sol";

/// @title ConfidentialAllowance
/// @author DevFaysal
/// @notice A budget-capped payment vault for AI agents, enforced on encrypted values.
/// @dev The owner funds the vault with an ERC-7984 confidential token and registers
///      one or more agents, each with its own encrypted per-call cap and encrypted
///      daily budget. An agent can only pay allowlisted providers, and every payment
///      is checked with FHE comparisons (`FHE.le`) on ciphertext: an over-cap or
///      over-budget payment is clamped to zero by `FHE.select` inside the same
///      transaction. Amounts, caps, balances and per-agent spend never appear in
///      plaintext on-chain, and each agent's budget is isolated from every other
///      agent's. Wallet addresses, the token contract and transaction timing remain
///      public, as with any confidential token: this is confidentiality, not anonymity.
///
///      Access control: the owner can decrypt every agent's caps, spend and all
///      receipts; an agent can decrypt only its own caps and spend; a provider can
///      decrypt only the receipt of its own payment (to verify it covers the quoted
///      price); nobody else can decrypt anything.
contract ConfidentialAllowance is ZamaMultiChainConfig {
    /// @notice The confidential token the vault holds and pays out.
    IERC7984 public immutable token;

    /// @notice Vault owner: registers agents, sets caps, manages providers, can withdraw.
    address public owner;

    /// @notice Providers agents are allowed to pay. Addresses are public by design.
    mapping(address => bool) public providers;

    /// @notice Single-use invoice ids (replay protection).
    mapping(bytes32 => bool) public usedInvoices;

    struct AgentRules {
        euint64 perCallCap;
        euint64 dailyBudget;
        euint64 spentToday;
        uint256 dayIndex;
        bool active;
    }

    mapping(address => AgentRules) private _agents;
    mapping(bytes32 => euint64) private _receipts;

    event AgentAdded(address indexed agent);
    event AgentRemoved(address indexed agent);
    event CapsUpdated(address indexed agent);
    event ProviderUpdated(address indexed provider, bool allowed);
    event Payment(bytes32 indexed invoiceId, address indexed agent, address indexed provider, euint64 transferred);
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

    /// @param token_ ERC-7984 confidential token held by the vault.
    constructor(address token_) {
        if (token_ == address(0)) revert ZeroAddress();
        token = IERC7984(token_);
        owner = msg.sender;
    }

    /// @notice Registers an agent with encrypted spending rules.
    /// @dev Both limits arrive as encrypted inputs; plaintext never touches the chain.
    function addAgent(
        address agent_,
        externalEuint64 perCallCap,
        bytes calldata capProof,
        externalEuint64 dailyBudget,
        bytes calldata budgetProof
    ) external onlyOwner {
        if (agent_ == address(0)) revert ZeroAddress();
        AgentRules storage rules = _agents[agent_];
        rules.perCallCap = FHE.fromExternal(perCallCap, capProof);
        rules.dailyBudget = FHE.fromExternal(dailyBudget, budgetProof);
        rules.spentToday = FHE.asEuint64(0);
        rules.dayIndex = block.timestamp / 1 days;
        rules.active = true;
        _allowOwnerAndAgent(rules.perCallCap, agent_);
        _allowOwnerAndAgent(rules.dailyBudget, agent_);
        _allowOwnerAndAgent(rules.spentToday, agent_);
        emit AgentAdded(agent_);
        emit CapsUpdated(agent_);
    }

    /// @notice Replaces an agent's encrypted per-call cap and daily budget.
    function setAgentCaps(
        address agent_,
        externalEuint64 perCallCap,
        bytes calldata capProof,
        externalEuint64 dailyBudget,
        bytes calldata budgetProof
    ) external onlyOwner {
        AgentRules storage rules = _agents[agent_];
        if (!rules.active) revert NotAgent();
        rules.perCallCap = FHE.fromExternal(perCallCap, capProof);
        rules.dailyBudget = FHE.fromExternal(dailyBudget, budgetProof);
        _allowOwnerAndAgent(rules.perCallCap, agent_);
        _allowOwnerAndAgent(rules.dailyBudget, agent_);
        emit CapsUpdated(agent_);
    }

    /// @notice Deactivates an agent. Its remaining budget stays in the vault.
    function removeAgent(address agent_) external onlyOwner {
        _agents[agent_].active = false;
        emit AgentRemoved(agent_);
    }

    /// @notice Adds or removes a provider from the allowlist.
    function setProvider(address provider, bool allowed) external onlyOwner {
        if (provider == address(0)) revert ZeroAddress();
        providers[provider] = allowed;
        emit ProviderUpdated(provider, allowed);
    }

    /// @notice Pays `provider` for one API call, enforcing the calling agent's encrypted caps.
    /// @dev The payable amount is `amount` when it fits the agent's per-call cap and
    ///      remaining daily budget, and encrypted zero otherwise. The token transfer
    ///      itself clamps to the vault balance. The invoice id is consumed either way,
    ///      so a refused payment cannot be retried under the same invoice. The receipt
    ///      handle is decryptable by the provider and the owner only.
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
    ) external returns (euint64 transferred) {
        AgentRules storage rules = _agents[msg.sender];
        if (!rules.active) revert NotAgent();
        if (!providers[provider]) revert ProviderNotAllowed();
        if (usedInvoices[invoiceId]) revert InvoiceAlreadyUsed();
        usedInvoices[invoiceId] = true;

        _rollDay(rules, msg.sender);

        euint64 amt = FHE.fromExternal(amount, proof);
        ebool withinCap = FHE.le(amt, rules.perCallCap);
        ebool withinBudget = FHE.le(FHE.add(rules.spentToday, amt), rules.dailyBudget);
        euint64 payableAmt = FHE.select(FHE.and(withinCap, withinBudget), amt, FHE.asEuint64(0));

        FHE.allowTransient(payableAmt, address(token));
        transferred = token.confidentialTransfer(provider, payableAmt);

        rules.spentToday = FHE.add(rules.spentToday, transferred);
        _allowOwnerAndAgent(rules.spentToday, msg.sender);

        _receipts[invoiceId] = transferred;
        FHE.allowThis(transferred);
        FHE.allow(transferred, provider);
        FHE.allow(transferred, owner);

        emit Payment(invoiceId, msg.sender, provider, transferred);
    }

    /// @notice Withdraws vault funds back to the owner (encrypted amount, clamped to balance).
    function withdraw(externalEuint64 amount, bytes calldata proof) external onlyOwner returns (euint64 transferred) {
        euint64 amt = FHE.fromExternal(amount, proof);
        FHE.allowTransient(amt, address(token));
        transferred = token.confidentialTransfer(owner, amt);
        FHE.allow(transferred, owner);
        emit Withdrawal(transferred);
    }

    /// @notice Whether `agent_` is a registered, active agent.
    function isAgent(address agent_) external view returns (bool) {
        return _agents[agent_].active;
    }

    /// @notice Encrypted per-call cap handle for an agent (owner + that agent only).
    function getPerCallCap(address agent_) external view returns (euint64) {
        return _agents[agent_].perCallCap;
    }

    /// @notice Encrypted daily budget handle for an agent (owner + that agent only).
    function getDailyBudget(address agent_) external view returns (euint64) {
        return _agents[agent_].dailyBudget;
    }

    /// @notice Encrypted amount an agent spent in the current day window (owner + that agent only).
    function getSpentToday(address agent_) external view returns (euint64) {
        return _agents[agent_].spentToday;
    }

    /// @notice Current day window index for an agent (block timestamp / 86400).
    function getDayIndex(address agent_) external view returns (uint256) {
        return _agents[agent_].dayIndex;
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

    function _rollDay(AgentRules storage rules, address agent_) private {
        uint256 today = block.timestamp / 1 days;
        if (today != rules.dayIndex) {
            rules.dayIndex = today;
            rules.spentToday = FHE.asEuint64(0);
            _allowOwnerAndAgent(rules.spentToday, agent_);
        }
    }

    function _allowOwnerAndAgent(euint64 value, address agent_) private {
        FHE.allowThis(value);
        FHE.allow(value, owner);
        FHE.allow(value, agent_);
    }
}
