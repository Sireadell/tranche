// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IProcessor, IFactory} from "./interfaces/ITapeout.sol";

/// Tranche: many escrow deals in one contract. Money is released in parts exactly as a
/// frozen TapeOut chip says. No owner, no admin, no pause, no upgrade.
contract Tranche is ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------ types

    enum State {
        None,
        Funded,
        Active,
        Closed
    }

    struct DealParams {
        address payee;
        address token;
        address processor;
        uint256 circuitId;
        uint256[4] amounts;
        address[] confirmers;
        uint8 threshold;
        uint64 dueAt;
        uint64 quietWindow;
        uint64 expiry;
    }

    struct Deal {
        address payer;
        address payee;
        address token;
        address processor;
        uint256 circuitId;
        bytes32 netlistHash;
        bytes32 termsHash;
        uint256[4] amounts;
        address[] confirmers;
        bytes chipState;
        address target;
        uint64 dueAt;
        uint64 quietWindow;
        uint64 expiry;
        uint64 doneAt;
        uint16 nState;
        uint8 threshold;
        uint8 paidMask;
        uint8 okMask;
        State state;
        uint32 objections;
        bool objectPending;
    }

    /// What the terms hash covers, in this exact field order.
    struct Terms {
        uint256 chainId;
        address tranche;
        uint256 dealId;
        address payer;
        address payee;
        address token;
        address processor;
        uint256 circuitId;
        bytes32 netlistHash;
        uint256[4] amounts;
        address[] confirmers;
        uint8 threshold;
        uint64 dueAt;
        uint64 quietWindow;
        uint64 expiry;
    }

    // -------------------------------------------------------------- constants

    uint256 public constant MAX_FEE_BPS = 100;
    uint256 public constant MAX_ROYALTY_BPS = 50;
    uint256 public constant MAX_AMOUNT = 1e15;
    uint256 public constant MAX_CONFIRMERS = 8;
    uint256 public constant MAX_STATE_BITS = 64;
    uint256 public constant MAX_BEATS = 4;
    uint256 public constant STEP_GAS = 3_000_000;
    uint256 public constant SEND_GAS = 500_000;
    uint256 public constant OWNER_GAS = 50_000;
    /// Gas that must be left before a beat starts, so nobody can starve the chip call (63/64 rule).
    uint256 public constant STEP_MIN = STEP_GAS + STEP_GAS / 63 + 20_000;
    uint256 public constant RESCUE_DELAY = 180 days;
    uint256 public constant MAX_TERM = 5 * 365 days;
    uint256 public constant MAX_QUIET = 365 days;
    uint256 internal constant N_IN = 10;
    uint256 internal constant N_OUT = 5;

    // -------------------------------------------------------------- immutable

    IFactory public immutable tapeoutFactory;
    address public immutable feeRecipient;
    uint256 public immutable feeBps;
    uint256 public immutable royaltyBps;
    mapping(address => bool) public tokenAllowed;

    // ---------------------------------------------------------------- storage

    uint256 public dealCount;
    bytes32 public constant CONFIRM_TYPEHASH = keccak256("Confirm(uint256 dealId,uint8 part,bytes32 termsHash)");
    bytes32 public constant OBJECT_TYPEHASH = keccak256("Object(uint256 dealId,bytes32 termsHash)");
    mapping(uint256 => mapping(uint8 => mapping(address => bool))) public confirmedBy; // deal => part => signer
    mapping(uint256 => mapping(uint8 => uint8)) public confirmCount; // deal => part => distinct signers
    mapping(uint256 => mapping(address => bool)) public objectedBy; // deal => signer
    mapping(uint256 => Deal) internal deals;
    mapping(address => mapping(address => uint256)) public credit; // payee => token => amount

    // ----------------------------------------------------------------- events

    event DealCreated(uint256 indexed id, address indexed payer, address indexed payee, address token, uint256 total, bytes32 termsHash);
    event Accepted(uint256 indexed id);
    event Cancelled(uint256 indexed id, uint256 amount);
    event DoneDeclared(uint256 indexed id, address target);
    event Confirmed(uint256 indexed id, uint8 part, address signer);
    event Objected(uint256 indexed id, address signer);
    event Beat(uint256 indexed id, bytes inputs, bytes outputs, bytes state);
    event ChipFailed(uint256 indexed id);
    event PartPaid(uint256 indexed id, uint8 part, uint256 toPayee, uint256 fee, uint256 royalty);
    event Refunded(uint256 indexed id, uint256 amount);
    event Closed(uint256 indexed id);
    event Credited(address indexed to, address indexed token, uint256 amount);
    event CreditWithdrawn(address indexed to, address indexed token, uint256 amount);
    event Rescued(uint256 indexed id, uint256 amount);

    // ------------------------------------------------------------ constructor

    constructor(
        address factory_,
        address[] memory tokens_,
        address feeRecipient_,
        uint256 feeBps_,
        uint256 royaltyBps_
    ) EIP712("Tranche", "1") {
        require(factory_ != address(0) && feeRecipient_ != address(0), "zero address");
        require(feeBps_ <= MAX_FEE_BPS, "fee too high");
        require(royaltyBps_ <= MAX_ROYALTY_BPS, "royalty too high");
        require(tokens_.length > 0, "no tokens");
        tapeoutFactory = IFactory(factory_);
        feeRecipient = feeRecipient_;
        feeBps = feeBps_;
        royaltyBps = royaltyBps_;
        for (uint256 i = 0; i < tokens_.length; i++) {
            require(tokens_[i] != address(0), "zero token");
            tokenAllowed[tokens_[i]] = true;
        }
    }

    // ------------------------------------------------------------ create deal

    function createDeal(DealParams calldata p) external nonReentrant returns (uint256 id) {
        _checkTerms(p);
        uint16 nState = _checkChip(p.processor, p.circuitId);

        id = ++dealCount;
        Deal storage d = deals[id];
        d.payer = msg.sender;
        d.payee = p.payee;
        d.token = p.token;
        d.processor = p.processor;
        d.circuitId = p.circuitId;
        d.amounts = p.amounts;
        d.confirmers = p.confirmers;
        d.threshold = p.threshold;
        d.dueAt = p.dueAt;
        d.quietWindow = p.quietWindow;
        d.expiry = p.expiry;
        d.nState = nState;
        d.chipState = new bytes(_bytesFor(nState));
        d.netlistHash = keccak256(IProcessor(p.processor).netlist(p.circuitId));
        d.state = State.Funded;

        // Dry run: the chip must answer once with every input at 0.
        {
            require(gasleft() >= STEP_MIN, "need more gas");
            bytes memory zeroIn = new bytes(2);
            (bool ok,,) = _tryStep(p.processor, p.circuitId, d.chipState, zeroIn, _bytesFor(nState));
            require(ok, "chip does not run");
        }

        uint256 total = p.amounts[0] + p.amounts[1] + p.amounts[2] + p.amounts[3];
        bytes32 th = _termsHash(id, d);
        d.termsHash = th;

        // Pull the money. The balance must grow by exactly the total.
        IERC20 token = IERC20(p.token);
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), total);
        require(token.balanceOf(address(this)) - before == total, "deposit mismatch");

        emit DealCreated(id, msg.sender, p.payee, p.token, total, th);
    }

    function _checkTerms(DealParams calldata p) internal view {
        require(p.payee != address(0), "payee is zero");
        require(p.payee != msg.sender, "payee is payer");
        require(p.payee != address(this), "payee is escrow");
        require(tokenAllowed[p.token], "token not allowed");
        uint256 total;
        for (uint256 i = 0; i < 4; i++) {
            require(p.amounts[i] <= MAX_AMOUNT, "amount too large");
            total += p.amounts[i];
        }
        require(total > 0, "nothing to pay");
        uint256 n = p.confirmers.length;
        require(n <= MAX_CONFIRMERS, "too many confirmers");
        for (uint256 i = 0; i < n; i++) {
            address c = p.confirmers[i];
            require(c != address(0), "confirmer is zero");
            for (uint256 j = 0; j < i; j++) require(p.confirmers[j] != c, "duplicate confirmer");
        }
        if (n == 0) require(p.threshold == 0, "threshold needs confirmers");
        else require(p.threshold >= 1 && p.threshold <= n, "bad threshold");
        require(p.expiry > block.timestamp, "expiry in the past");
        require(p.expiry <= block.timestamp + MAX_TERM, "expiry too far");
        require(p.dueAt <= p.expiry, "due after expiry");
        require(p.quietWindow <= MAX_QUIET, "quiet window too long");
    }

    function _checkChip(address processor, uint256 circuitId) internal view returns (uint16 nState) {
        require(tapeoutFactory.isCPU(processor), "not a TapeOut processor");
        (uint8 nIn, uint8 nOut, uint16 ns,) = IProcessor(processor).circuitInfo(circuitId);
        require(nIn == N_IN && nOut == N_OUT, "chip needs 10 inputs and 5 outputs");
        require(ns <= MAX_STATE_BITS, "chip memory too large");
        return ns;
    }

    // ----------------------------------------------------------- cancel/accept

    function cancel(uint256 id) external nonReentrant {
        Deal storage d = deals[id];
        require(d.state == State.Funded, "not funded");
        require(msg.sender == d.payer, "only payer");
        uint256 amount = _unpaid(d);
        d.state = State.Closed;
        emit Cancelled(id, amount);
        emit Closed(id);
        _send(d.token, d.payer, amount);
    }

    function accept(uint256 id, bytes32 termsHash) external nonReentrant {
        Deal storage d = deals[id];
        require(d.state == State.Funded, "not funded");
        require(msg.sender == d.payee, "only payee");
        require(termsHash == d.termsHash, "terms differ");
        require(block.timestamp < d.expiry, "deal expired");
        d.state = State.Active;
        emit Accepted(id);
        _run(id);
    }

    function declareDone(uint256 id, address target) external nonReentrant {
        Deal storage d = deals[id];
        require(d.state == State.Active, "not active");
        require(msg.sender == d.payee, "only payee");
        require(d.doneAt == 0, "already declared");
        d.doneAt = uint64(block.timestamp);
        d.target = target;
        emit DoneDeclared(id, target);
        _run(id);
    }

    function poke(uint256 id) external nonReentrant {
        require(deals[id].state == State.Active, "not active");
        _run(id);
    }

    /// Last resort for a broken processor: after expiry plus 180 days, if the chip
    /// really fails right now, the unpaid money goes back to the payer.
    function rescue(uint256 id) external nonReentrant {
        Deal storage d = deals[id];
        require(d.state == State.Active, "not active");
        require(block.timestamp >= uint256(d.expiry) + RESCUE_DELAY, "too early");
        require(gasleft() >= STEP_MIN, "need more gas");
        (bool ok,,) = _tryStep(d.processor, d.circuitId, d.chipState, _inputs(d), _bytesFor(d.nState));
        require(!ok, "chip still works");
        uint256 amount = _unpaid(d);
        d.state = State.Closed;
        emit Rescued(id, amount);
        emit Closed(id);
        _send(d.token, d.payer, amount);
    }

    function withdrawCredit(address token) external nonReentrant {
        uint256 amount = credit[msg.sender][token];
        require(amount > 0, "no credit");
        credit[msg.sender][token] = 0;
        emit CreditWithdrawn(msg.sender, token, amount);
        IERC20(token).safeTransfer(msg.sender, amount);
    }

    // ------------------------------------------------ confirmations, objections

    /// Anyone may submit a confirmer's signed "part is done". EIP-712 for normal
    /// accounts, EIP-1271 for contract wallets. Each confirmer counts once per part.
    function confirm(uint256 id, uint8 part, address signer, bytes calldata sig) external nonReentrant {
        Deal storage d = deals[id];
        require(d.state == State.Active, "not active");
        require(part < 4, "bad part");
        require(_isConfirmer(d, signer), "not a confirmer");
        require(!confirmedBy[id][part][signer], "already confirmed");
        require(SignatureChecker.isValidSignatureNow(signer, confirmDigest(id, part), sig), "bad signature");
        confirmedBy[id][part][signer] = true;
        uint8 n = confirmCount[id][part] + 1;
        confirmCount[id][part] = n;
        emit Confirmed(id, part, signer);
        if (n >= d.threshold) _setOk(id, part);
        _run(id);
    }

    /// Anyone may submit a confirmer's signed objection. Once per confirmer. The chip
    /// sees object = 1 on the first beat of this call only and decides what it means.
    function object(uint256 id, address signer, bytes calldata sig) external nonReentrant {
        Deal storage d = deals[id];
        require(d.state == State.Active, "not active");
        require(_isConfirmer(d, signer), "not a confirmer");
        require(!objectedBy[id][signer], "already objected");
        require(SignatureChecker.isValidSignatureNow(signer, objectDigest(id), sig), "bad signature");
        objectedBy[id][signer] = true;
        _setObjection(id);
        emit Objected(id, signer);
        _run(id);
    }

    /// The EIP-712 digest a confirmer signs for "part is done".
    function confirmDigest(uint256 id, uint8 part) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(CONFIRM_TYPEHASH, id, part, deals[id].termsHash)));
    }

    /// The EIP-712 digest a confirmer signs for "I object".
    function objectDigest(uint256 id) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(OBJECT_TYPEHASH, id, deals[id].termsHash)));
    }

    function _isConfirmer(Deal storage d, address who) internal view returns (bool) {
        uint256 n = d.confirmers.length;
        for (uint256 i = 0; i < n; i++) {
            if (d.confirmers[i] == who) return true;
        }
        return false;
    }

    function _setOk(uint256 id, uint8 part) internal {
        deals[id].okMask |= uint8(1 << part);
    }

    function _setObjection(uint256 id) internal {
        deals[id].objections += 1;
        deals[id].objectPending = true;
    }

    // ------------------------------------------------------------------ views

    function getDeal(uint256 id) external view returns (Deal memory) {
        return deals[id];
    }

    function termsHashOf(uint256 id) external view returns (bytes32) {
        return deals[id].termsHash;
    }

    /// The 10 input pins as the next beat would see them (2 bytes, LSB-first).
    function inputsNow(uint256 id) external view returns (bytes memory) {
        return _inputs(deals[id]);
    }

    /// Dry run of the next beat with no new objection. ok is false if the chip fails.
    function previewBeat(uint256 id) external view returns (bool ok, bytes memory outputs, bytes memory newState) {
        Deal storage d = deals[id];
        (ok, newState, outputs) = _tryStep(d.processor, d.circuitId, d.chipState, _inputs(d), _bytesFor(d.nState));
    }

    // ------------------------------------------------------------ running beats

    function _run(uint256 id) internal {
        Deal storage d = deals[id];
        for (uint256 beat = 0; beat < MAX_BEATS && d.state == State.Active; beat++) {
            // Every beat needs full gas, so the sender cannot choose how many beats run.
            require(gasleft() >= STEP_MIN, "need more gas");
            bytes memory inp = _inputs(d);
            (bool ok, bytes memory ns, bytes memory outs) =
                _tryStep(d.processor, d.circuitId, d.chipState, inp, _bytesFor(d.nState));
            if (!ok) {
                emit ChipFailed(id);
                return;
            }
            d.objectPending = false; // the chip has now seen the objection
            bool changed = keccak256(ns) != keccak256(d.chipState);
            d.chipState = ns;
            emit Beat(id, inp, outs, ns);

            uint8 o = uint8(outs[0]);
            bool paidAny;
            for (uint8 k = 0; k < 4; k++) {
                if ((o >> k) & 1 == 1 && d.amounts[k] > 0 && (d.paidMask >> k) & 1 == 0) {
                    _payPart(id, d, k);
                    paidAny = true;
                }
            }
            if ((o >> 4) & 1 == 1) {
                _refundAndClose(id, d);
                return;
            }
            if (_allPaid(d)) {
                d.state = State.Closed;
                emit Closed(id);
                return;
            }
            if (!paidAny && !changed) return;
        }
    }

    function _inputs(Deal storage d) internal view returns (bytes memory) {
        uint256 v;
        if (d.state == State.Active || d.state == State.Closed) v |= 1; // accepted
        v |= uint256(d.okMask & 0x0F) << 1;
        if (d.target != address(0) && d.target.code.length > 0) v |= 1 << 5; // live
        if (block.timestamp >= d.dueAt) v |= 1 << 6; // due
        if (d.doneAt != 0 && block.timestamp >= uint256(d.doneAt) + d.quietWindow) v |= 1 << 7; // quiet
        if (d.objectPending) v |= 1 << 8; // object
        if (block.timestamp >= d.expiry) v |= 1 << 9; // expired
        return abi.encodePacked(uint8(v), uint8(v >> 8));
    }

    /// Calls processor.step with a gas cap and strict checks. Never reverts.
    /// Returns ok = false when the call fails or the answer is malformed.
    function _tryStep(address proc, uint256 circuitId, bytes memory state, bytes memory inputs, uint256 stateBytes)
        internal
        view
        returns (bool ok, bytes memory ns, bytes memory outs)
    {
        bytes memory data = abi.encodeCall(IProcessor.step, (circuitId, state, inputs));
        uint256 gasCap = STEP_GAS;
        uint256 size;
        bool success;
        assembly {
            success := staticcall(gasCap, proc, add(data, 32), mload(data), 0, 0)
            size := returndatasize()
        }
        if (!success || size < 128 || size > 1024) return (false, ns, outs);
        bytes memory r = new bytes(size);
        assembly {
            returndatacopy(add(r, 32), 0, size)
        }
        bool g1;
        bool g2;
        uint256 o1;
        uint256 o2;
        assembly {
            o1 := mload(add(r, 32))
            o2 := mload(add(r, 64))
        }
        (g1, ns) = _readBytes(r, o1);
        (g2, outs) = _readBytes(r, o2);
        if (!g1 || !g2) return (false, ns, outs);
        if (outs.length != 1 || ns.length != stateBytes) return (false, ns, outs);
        return (true, ns, outs);
    }

    /// Reads one ABI encoded bytes value out of r at offset off, with bounds checks.
    function _readBytes(bytes memory r, uint256 off) internal pure returns (bool ok, bytes memory out) {
        if (off > r.length || r.length - off < 32) return (false, out);
        uint256 len;
        assembly {
            len := mload(add(add(r, 32), off))
        }
        if (len > 64 || r.length - off - 32 < len) return (false, out);
        out = new bytes(len);
        for (uint256 i = 0; i < len; i += 32) {
            assembly {
                mstore(add(add(out, 32), i), mload(add(add(add(r, 64), off), i)))
            }
        }
        return (true, out);
    }

    // ------------------------------------------------------------------ money

    function _payPart(uint256 id, Deal storage d, uint8 k) internal {
        uint256 amt = d.amounts[k];
        d.paidMask |= uint8(1 << k);
        uint256 fee = (amt * feeBps) / 10000;
        uint256 royalty = (amt * royaltyBps) / 10000;
        uint256 toPayee = amt - fee - royalty;
        emit PartPaid(id, k, toPayee, fee, royalty);
        address token = d.token;
        address royaltyTo = _circuitOwner(d.processor, d.circuitId);
        _send(token, d.payee, toPayee);
        _send(token, feeRecipient, fee);
        _send(token, royaltyTo, royalty);
    }

    function _refundAndClose(uint256 id, Deal storage d) internal {
        uint256 amount = _unpaid(d);
        d.state = State.Closed;
        emit Refunded(id, amount);
        emit Closed(id);
        _send(d.token, d.payer, amount);
    }

    function _unpaid(Deal storage d) internal view returns (uint256 sum) {
        for (uint8 k = 0; k < 4; k++) {
            if ((d.paidMask >> k) & 1 == 0) sum += d.amounts[k];
        }
    }

    function _allPaid(Deal storage d) internal view returns (bool) {
        for (uint8 k = 0; k < 4; k++) {
            if (d.amounts[k] > 0 && (d.paidMask >> k) & 1 == 0) return false;
        }
        return true;
    }

    /// Owner of the chip token, or the fee recipient when it cannot be read.
    function _circuitOwner(address proc, uint256 circuitId) internal view returns (address who) {
        bytes memory data = abi.encodeCall(IProcessor.ownerOf, (circuitId));
        uint256 gasCap = OWNER_GAS;
        bool success;
        uint256 size;
        uint256 word;
        assembly {
            success := staticcall(gasCap, proc, add(data, 32), mload(data), 0, 0)
            size := returndatasize()
            if and(success, gt(size, 31)) {
                returndatacopy(0, 0, 32)
                word := mload(0)
            }
        }
        if (success && size >= 32 && word != 0 && word <= type(uint160).max) who = address(uint160(word));
        if (who == address(0) || who == address(this)) who = feeRecipient;
    }

    /// Sends tokens. If the send fails (for example a blocked address) the amount
    /// becomes credit for that address, claimable with withdrawCredit.
    function _send(address token, address to, uint256 amount) internal {
        if (amount == 0) return;
        bytes memory data = abi.encodeCall(IERC20.transfer, (to, amount));
        uint256 gasCap = SEND_GAS;
        bool ok;
        uint256 size;
        uint256 word;
        assembly {
            ok := call(gasCap, token, 0, add(data, 32), mload(data), 0, 0)
            size := returndatasize()
            if and(ok, gt(size, 31)) {
                returndatacopy(0, 0, 32)
                word := mload(0)
            }
        }
        if (ok) ok = size == 0 ? token.code.length > 0 : (size >= 32 && word == 1);
        if (!ok) {
            // A caller must not push payouts into credit by starving this call.
            require(gasleft() >= SEND_GAS / 63, "need more gas");
            credit[to][token] += amount;
            emit Credited(to, token, amount);
        }
    }

    // ------------------------------------------------------------------ misc

    function _bytesFor(uint256 bits) internal pure returns (uint256) {
        return (bits + 7) / 8;
    }

    function _termsHash(uint256 id, Deal storage d) internal view returns (bytes32) {
        Terms memory t = Terms({
            chainId: block.chainid,
            tranche: address(this),
            dealId: id,
            payer: d.payer,
            payee: d.payee,
            token: d.token,
            processor: d.processor,
            circuitId: d.circuitId,
            netlistHash: d.netlistHash,
            amounts: d.amounts,
            confirmers: d.confirmers,
            threshold: d.threshold,
            dueAt: d.dueAt,
            quietWindow: d.quietWindow,
            expiry: d.expiry
        });
        return keccak256(abi.encode(t));
    }
}
