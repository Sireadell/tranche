// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {MockProcessor} from "./MockProcessor.sol";

/// MockProcessor whose step can be switched to fail, to test dry runs and rescue.
contract FlakyProcessor is MockProcessor {
    bool public broken;
    bool public shortAnswer;
    uint8 public ownerMode; // 0 normal, 1 reverts, 2 returns zero address

    function setBroken(bool b) external {
        broken = b;
    }

    function setShortAnswer(bool b) external {
        shortAnswer = b;
    }

    function setOwnerMode(uint8 m) external {
        ownerMode = m;
    }

    function ownerOf(uint256 id) external view virtual override returns (address) {
        if (ownerMode == 1) revert("flaky: no owner");
        if (ownerMode == 2) return address(0);
        return _ownerOfInternal(id);
    }

    function step(uint256 id, bytes calldata state, bytes calldata inputs)
        external
        view
        virtual
        override
        returns (bytes memory newState, bytes memory outputs)
    {
        require(!broken, "flaky: broken");
        (newState, outputs) = _stepInternal(id, state, inputs);
        if (shortAnswer) outputs = new bytes(0);
    }
}
