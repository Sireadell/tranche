// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// TapeOut processor (stores chips and runs them).
interface IProcessor {
    function tapeout(bytes calldata netlist, uint8 nIn, uint8 nOut) external payable returns (uint256 id);

    /// Returns (new state bytes, output bytes). Pins are LSB-first.
    function step(uint256 id, bytes calldata state, bytes calldata inputs)
        external
        view
        returns (bytes memory newState, bytes memory outputs);

    function eval(uint256 id, bytes calldata inputs) external view returns (bytes memory outputs);

    function circuitInfo(uint256 id)
        external
        view
        returns (uint8 nIn, uint8 nOut, uint16 nState, uint32 gateCount);

    function netlist(uint256 id) external view returns (bytes memory);

    function ownerOf(uint256 id) external view returns (address);
}

/// TapeOut factory: knows which addresses are real processors.
interface IFactory {
    function isCPU(address processor) external view returns (bool);
}
