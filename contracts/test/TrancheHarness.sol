// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Tranche} from "../Tranche.sol";

/// Test only: lets the core tests set confirmation facts without signatures.
contract TrancheHarness is Tranche {
    constructor(address f, address[] memory t, address fr, uint256 fb, uint256 rb) Tranche(f, t, fr, fb, rb) {}

    function h_ok(uint256 id, uint8 part) external nonReentrant {
        require(deals[id].state == State.Active, "not active");
        _setOk(id, part);
        _run(id, false);
    }

    function h_object(uint256 id) external nonReentrant {
        require(deals[id].state == State.Active, "not active");
        _setObjection(id);
        _run(id, true);
    }
}
