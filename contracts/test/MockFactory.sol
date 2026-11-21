// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IFactory} from "../interfaces/ITapeout.sol";

/// Test double of the TapeOut factory: a plain list of real processors.
contract MockFactory is IFactory {
    mapping(address => bool) public isCPU;

    function setCPU(address processor, bool ok) external {
        isCPU[processor] = ok;
    }
}
