// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IProcessor} from "../interfaces/ITapeout.sol";

/// Test double of a TapeOut processor. Records: NAND = 0x00 a b (3-byte big-endian
/// signals), LATCH = 0x01 d. Signal 0 is 0, signal 1 is 1, then nIn inputs, then one
/// signal per record. The last nOut signals are the outputs. Pins are LSB-first.
contract MockProcessor is IProcessor {
    struct Circuit {
        bytes netlist;
        uint8 nIn;
        uint8 nOut;
        uint16 nState;
        uint32 records;
        address owner;
    }

    mapping(uint256 => Circuit) private circuits;
    uint256 public nextId = 1;
    uint256 public constant TAPEOUT_FEE = 0;

    function tapeout(bytes calldata nl, uint8 nIn, uint8 nOut) external payable returns (uint256 id) {
        require(nIn > 0 && nOut > 0, "mock: pins");
        (uint32 records, uint16 latches) = _validate(nl, nIn, nOut);
        id = nextId++;
        Circuit storage c = circuits[id];
        c.netlist = nl;
        c.nIn = nIn;
        c.nOut = nOut;
        c.nState = latches;
        c.records = records;
        c.owner = msg.sender;
    }

    function ownerOf(uint256 id) external view virtual returns (address) {
        return _ownerOfInternal(id);
    }

    function _ownerOfInternal(uint256 id) internal view returns (address) {
        address o = circuits[id].owner;
        require(o != address(0), "mock: no circuit");
        return o;
    }

    function circuitInfo(uint256 id) external view returns (uint8, uint8, uint16, uint32) {
        Circuit storage c = circuits[id];
        require(c.owner != address(0), "mock: no circuit");
        return (c.nIn, c.nOut, c.nState, c.records);
    }

    function netlist(uint256 id) external view returns (bytes memory) {
        require(circuits[id].owner != address(0), "mock: no circuit");
        return circuits[id].netlist;
    }

    function eval(uint256 id, bytes calldata inputs) external view returns (bytes memory outputs) {
        Circuit storage c = circuits[id];
        require(c.owner != address(0), "mock: no circuit");
        bytes memory zero = new bytes((uint256(c.nState) + 7) / 8);
        (, outputs) = _run(c, zero, inputs);
    }

    function step(uint256 id, bytes calldata state, bytes calldata inputs)
        external
        view
        virtual
        returns (bytes memory newState, bytes memory outputs)
    {
        return _stepInternal(id, state, inputs);
    }

    function _stepInternal(uint256 id, bytes memory state, bytes memory inputs)
        internal
        view
        returns (bytes memory newState, bytes memory outputs)
    {
        Circuit storage c = circuits[id];
        require(c.owner != address(0), "mock: no circuit");
        return _run(c, state, inputs);
    }

    function _validate(bytes calldata nl, uint8 nIn, uint8 nOut)
        internal
        pure
        returns (uint32 records, uint16 latches)
    {
        uint256 p = 0;
        uint256 sig = 2 + uint256(nIn);
        while (p < nl.length) {
            uint8 tag = uint8(nl[p]);
            if (tag == 0) {
                require(p + 7 <= nl.length, "mock: truncated NAND");
                require(_sig(nl, p + 1) < sig && _sig(nl, p + 4) < sig, "mock: forward NAND input");
                p += 7;
            } else if (tag == 1) {
                require(p + 4 <= nl.length, "mock: truncated LATCH");
                p += 4;
                latches++;
            } else if (tag == 2) {
                revert("mock: no REF");
            } else {
                revert("mock: bad record");
            }
            sig++;
            records++;
        }
        require(records >= nOut, "mock: too few records");
        // Latch inputs may point at any signal that exists, including later ones.
        p = 0;
        while (p < nl.length) {
            if (uint8(nl[p]) == 1) {
                require(_sig(nl, p + 1) < sig, "mock: LATCH input out of range");
                p += 4;
            } else {
                p += 7;
            }
        }
    }

    function _sig(bytes memory b, uint256 at) internal pure returns (uint256) {
        return (uint256(uint8(b[at])) << 16) | (uint256(uint8(b[at + 1])) << 8) | uint256(uint8(b[at + 2]));
    }

    function _run(Circuit storage c, bytes memory state, bytes memory inputs)
        internal
        view
        returns (bytes memory newState, bytes memory outputs)
    {
        require(inputs.length == (uint256(c.nIn) + 7) / 8, "mock: input length");
        require(state.length == (uint256(c.nState) + 7) / 8, "mock: state length");
        bytes memory nl = c.netlist;
        uint256 total = 2 + uint256(c.nIn) + c.records;
        uint8[] memory v = new uint8[](total);
        v[1] = 1;
        for (uint256 i = 0; i < c.nIn; i++) {
            v[2 + i] = (uint8(inputs[i >> 3]) >> (i & 7)) & 1;
        }
        uint256 sig = 2 + uint256(c.nIn);
        uint256 p = 0;
        uint256 li = 0;
        while (p < nl.length) {
            if (uint8(nl[p]) == 0) {
                v[sig] = (v[_sig(nl, p + 1)] & v[_sig(nl, p + 4)]) ^ 1;
                p += 7;
            } else {
                v[sig] = (uint8(state[li >> 3]) >> (li & 7)) & 1;
                li++;
                p += 4;
            }
            sig++;
        }
        newState = new bytes((uint256(c.nState) + 7) / 8);
        p = 0;
        li = 0;
        while (p < nl.length) {
            if (uint8(nl[p]) == 1) {
                if (v[_sig(nl, p + 1)] == 1) {
                    newState[li >> 3] = bytes1(uint8(newState[li >> 3]) | uint8(1 << (li & 7)));
                }
                li++;
                p += 4;
            } else {
                p += 7;
            }
        }
        outputs = new bytes((uint256(c.nOut) + 7) / 8);
        for (uint256 k = 0; k < c.nOut; k++) {
            if (v[total - c.nOut + k] == 1) {
                outputs[k >> 3] = bytes1(uint8(outputs[k >> 3]) | uint8(1 << (k & 7)));
            }
        }
    }
}
