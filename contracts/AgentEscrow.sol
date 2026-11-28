// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @dev Minimal ERC-20 surface used by the escrow. Only `transfer`,
///      `transferFrom` and `balanceOf` are called, and only on the single
///      immutable `token` address fixed at deployment.
interface IERC20Minimal {
    function transfer(address to, uint256 amount) external returns (bool);

    function transferFrom(address from, address to, uint256 amount) external returns (bool);

    function balanceOf(address account) external view returns (uint256);
}

/// @title AgentEscrow (testnet-only hackathon prototype)
/// @notice Holds tUSD8 for an AI-agent service task. An off-chain agent may
///         evaluate evidence and *request* a release, but funds move to the
///         seller only after the buyer explicitly approves that exact request.
/// @dev Security decisions:
///      - There is no owner, admin, pause or withdrawal function. Funds can
///        only go to the seller (buyer-approved release) or back to the buyer
///        (refund after the deadline).
///      - The contract never performs arbitrary external calls: the only
///        external calls go to the immutable `token`.
///      - Only hashes are stored on-chain (task hash, evidence hash). Raw
///        prompts, evidence or personal data must stay off-chain.
///      - Every state-changing function follows checks-effects-interactions
///        and ERC-20 return values are verified (see `_safeTransfer*`).
///      - NOT audited. Do not use with real funds.
contract AgentEscrow {
    enum Status {
        None, // 0: escrow id does not exist
        Funded, // 1: tokens are held, waiting for the agent
        ReleaseRequested, // 2: agent asked for release, waiting for the buyer
        Released, // 3: terminal, tokens sent to the seller
        Refunded // 4: terminal, tokens returned to the buyer
    }

    struct Escrow {
        address buyer;
        address seller;
        address agent;
        uint96 amount; // tUSD8 base units (6 decimals); uint96 packs with `agent`
        uint64 deadline; // unix seconds; refund possible strictly after this
        Status status;
        bytes32 taskHash; // keccak256 of the canonical off-chain task spec
        bytes32 evidenceHash; // keccak256 of the canonical off-chain evidence
    }

    /// @notice Upper bound on escrow duration, so a typo in `deadline` cannot
    ///         lock the buyer's funds for years.
    uint64 public constant MAX_DURATION = 90 days;

    IERC20Minimal public immutable token;

    uint256 public escrowCount;
    mapping(uint256 => Escrow) private _escrows;

    /// @notice A task hash can back at most one escrow, ever. This rejects
    ///         replays of the same task even after the first escrow is closed.
    mapping(bytes32 => bool) public taskHashUsed;

    event EscrowCreated(
        uint256 indexed id,
        address indexed buyer,
        address indexed seller,
        address agent,
        uint256 amount,
        uint64 deadline,
        bytes32 taskHash
    );
    event ReleaseRequested(uint256 indexed id, address indexed agent, bytes32 evidenceHash);
    event ReleaseApproved(uint256 indexed id, address indexed buyer, address indexed seller, uint256 amount);
    event ReleaseRejected(uint256 indexed id, address indexed buyer);
    event Refunded(uint256 indexed id, address indexed buyer, uint256 amount);

    error ZeroAddress();
    error InvalidParties();
    error InvalidAmount();
    error InvalidDeadline();
    error InvalidTaskHash();
    error InvalidEvidenceHash();
    error DuplicateTaskHash(bytes32 taskHash);
    error NotBuyer();
    error NotAgent();
    error InvalidStatus(Status expected, Status actual);
    error DeadlinePassed();
    error DeadlineNotReached();
    error EvidenceMismatch(bytes32 requested, bytes32 approved);
    error TokenTransferFailed();
    error UnexpectedFundingAmount(uint256 expected, uint256 received);

    constructor(address token_) {
        if (token_ == address(0)) revert ZeroAddress();
        token = IERC20Minimal(token_);
    }

    // ---------------------------------------------------------------------
    // Buyer: create + fund in one transaction
    // ---------------------------------------------------------------------

    /// @notice Creates an escrow and pulls `amount` tokens from the buyer
    ///         (`msg.sender`). The buyer must `approve` this contract first.
    /// @dev Creation and funding are atomic so there is no "created but
    ///      unfunded" state to reason about.
    function createEscrow(
        address seller,
        address agent,
        uint96 amount,
        uint64 deadline,
        bytes32 taskHash
    ) external returns (uint256 id) {
        _validateCreate(seller, agent, amount, deadline, taskHash);

        // Effects
        id = ++escrowCount;
        taskHashUsed[taskHash] = true;
        _escrows[id] = Escrow({
            buyer: msg.sender,
            seller: seller,
            agent: agent,
            amount: amount,
            deadline: deadline,
            status: Status.Funded,
            taskHash: taskHash,
            evidenceHash: bytes32(0)
        });
        emit EscrowCreated(id, msg.sender, seller, agent, amount, deadline, taskHash);

        // Interaction. Checking the balance delta rejects fee-on-transfer or
        // otherwise misbehaving tokens that would leave the escrow underfunded.
        uint256 before = token.balanceOf(address(this));
        _safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = token.balanceOf(address(this)) - before;
        if (received != amount) revert UnexpectedFundingAmount(amount, received);
    }

    // ---------------------------------------------------------------------
    // Agent: request release (cannot move funds)
    // ---------------------------------------------------------------------

    /// @notice The agent records the hash of the evidence it evaluated and asks
    ///         the buyer to release. This moves no tokens.
    function requestRelease(uint256 id, bytes32 evidenceHash) external {
        Escrow storage e = _escrows[id];
        if (msg.sender != e.agent) revert NotAgent(); // also covers unknown ids (agent == 0)
        _requireStatus(e, Status.Funded); // single-shot: a second request reverts
        if (block.timestamp > e.deadline) revert DeadlinePassed();
        if (evidenceHash == bytes32(0)) revert InvalidEvidenceHash();

        e.evidenceHash = evidenceHash;
        e.status = Status.ReleaseRequested;
        emit ReleaseRequested(id, msg.sender, evidenceHash);
    }

    // ---------------------------------------------------------------------
    // Buyer: explicit approval (the only path that pays the seller)
    // ---------------------------------------------------------------------

    /// @notice The buyer approves the agent's request. The buyer must restate
    ///         the evidence hash they reviewed, binding the approval to that
    ///         exact evidence rather than to "whatever the agent submitted".
    /// @dev Allowed after the deadline too: the buyer remains in control until
    ///      someone calls `refund`.
    function approveRelease(uint256 id, bytes32 expectedEvidenceHash) external {
        Escrow storage e = _escrows[id];
        if (msg.sender != e.buyer) revert NotBuyer(); // also covers unknown ids
        _requireStatus(e, Status.ReleaseRequested);
        if (expectedEvidenceHash != e.evidenceHash) {
            revert EvidenceMismatch(e.evidenceHash, expectedEvidenceHash);
        }

        // Effects before interaction: a re-entrant call sees `Released`.
        e.status = Status.Released;
        uint256 amount = e.amount;
        address seller = e.seller;
        emit ReleaseApproved(id, msg.sender, seller, amount);

        _safeTransfer(seller, amount);
    }

    // ---------------------------------------------------------------------
    // Buyer: reject a bad request (no tokens move)
    // ---------------------------------------------------------------------

    /// @notice The buyer refuses the agent's request and returns the escrow to
    ///         `Funded`, clearing the evidence hash. This exists so a single
    ///         bad or malicious `requestRelease` cannot lock the buyer out of
    ///         the normal flow: after a reject, the agent may request again
    ///         with proper evidence. No tokens move in either direction.
    /// @dev Buyer-only and only from `ReleaseRequested`, so it cannot be used
    ///      to pull funds back early; the deadline still gates `refund`.
    function rejectRelease(uint256 id) external {
        Escrow storage e = _escrows[id];
        if (msg.sender != e.buyer) revert NotBuyer(); // also covers unknown ids
        _requireStatus(e, Status.ReleaseRequested);

        e.evidenceHash = bytes32(0);
        e.status = Status.Funded;
        emit ReleaseRejected(id, msg.sender);
    }

    // ---------------------------------------------------------------------
    // Recovery: refund to the buyer after the deadline
    // ---------------------------------------------------------------------

    /// @notice Returns the funds to the buyer once the deadline has passed and
    ///         no release was approved. Only the buyer may trigger it.
    function refund(uint256 id) external {
        Escrow storage e = _escrows[id];
        if (msg.sender != e.buyer) revert NotBuyer();
        if (e.status != Status.Funded && e.status != Status.ReleaseRequested) {
            revert InvalidStatus(Status.Funded, e.status);
        }
        if (block.timestamp <= e.deadline) revert DeadlineNotReached();

        e.status = Status.Refunded;
        uint256 amount = e.amount;
        emit Refunded(id, msg.sender, amount);

        _safeTransfer(msg.sender, amount);
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    function getEscrow(uint256 id) external view returns (Escrow memory) {
        return _escrows[id];
    }

    // ---------------------------------------------------------------------
    // Internal helpers
    // ---------------------------------------------------------------------

    function _validateCreate(
        address seller,
        address agent,
        uint96 amount,
        uint64 deadline,
        bytes32 taskHash
    ) private view {
        if (seller == address(0) || agent == address(0)) revert ZeroAddress();
        // Separation of duties: the payee cannot also be the evaluator, and
        // the buyer cannot pay themselves.
        if (seller == msg.sender || agent == seller) revert InvalidParties();
        if (amount == 0) revert InvalidAmount();
        if (deadline <= block.timestamp || deadline > block.timestamp + MAX_DURATION) {
            revert InvalidDeadline();
        }
        if (taskHash == bytes32(0)) revert InvalidTaskHash();
        if (taskHashUsed[taskHash]) revert DuplicateTaskHash(taskHash);
    }

    function _requireStatus(Escrow storage e, Status expected) private view {
        if (e.status != expected) revert InvalidStatus(expected, e.status);
    }

    /// @dev Accepts tokens that return `true` and tokens that return nothing;
    ///      rejects reverts, `false`, and calls to addresses without code.
    function _safeTransfer(address to, uint256 amount) private {
        _callToken(abi.encodeCall(IERC20Minimal.transfer, (to, amount)));
    }

    function _safeTransferFrom(address from, address to, uint256 amount) private {
        _callToken(abi.encodeCall(IERC20Minimal.transferFrom, (from, to, amount)));
    }

    function _callToken(bytes memory data) private {
        address t = address(token);
        if (t.code.length == 0) revert TokenTransferFailed();
        (bool ok, bytes memory ret) = t.call(data);
        if (!ok) revert TokenTransferFailed();
        if (ret.length != 0 && (ret.length != 32 || !abi.decode(ret, (bool)))) {
            revert TokenTransferFailed();
        }
    }
}
