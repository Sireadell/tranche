// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {FlakyProcessor} from "./FlakyProcessor.sol";
import {MockDollar} from "./MockTokens.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface ITrancheAttack {
    function poke(uint256 id) external;
    function accept(uint256 id, bytes32 h) external;
    function cancel(uint256 id) external;
    function declareDone(uint256 id, address t) external;
    function withdrawCredit(address token) external;
    function rescue(uint256 id) external;
    function confirm(uint256 id, uint8 part, address signer, bytes calldata sig) external;
    function object(uint256 id, address signer, bytes calldata sig) external;
}

/// Test only: a processor that misbehaves on demand once a deal exists.
contract HostileProcessor is FlakyProcessor {
    // 0 normal, 1 burn all gas, 2 huge answer, 3 bad offsets, 4 answer too long in bytes,
    // 5 revert with a huge message
    uint8 public stepMode;
    // 0 normal, 1 burn all gas, 2 huge answer, 3 value above 160 bits
    uint8 public ownerAttack;

    function setStepMode(uint8 m) external {
        stepMode = m;
    }

    function setOwnerAttack(uint8 m) external {
        ownerAttack = m;
    }

    function step(uint256 id, bytes calldata state, bytes calldata inputs)
        external
        view
        override
        returns (bytes memory newState, bytes memory outputs)
    {
        uint8 m = stepMode;
        if (m == 1) {
            uint256 i;
            while (true) {
                i++;
            }
        }
        if (m == 2) {
            assembly {
                return(0, 200000)
            }
        }
        if (m == 3) {
            assembly {
                mstore(0, 0xffffffffffffffff)
                mstore(32, 0x40)
                mstore(64, 0)
                mstore(96, 0)
                return(0, 128)
            }
        }
        if (m == 4) {
            newState = new bytes(65);
            outputs = new bytes(1);
            return (newState, outputs);
        }
        if (m == 5) {
            revert(string(new bytes(50000)));
        }
        if (m == 6) {
            // an expensive but honest chip: burns about 2M gas, then answers normally
            uint256 g = gasleft();
            while (g - gasleft() < 2_000_000) {}
        }
        require(!broken, "flaky: broken");
        (newState, outputs) = _stepInternal(id, state, inputs);
    }

    function ownerOf(uint256 id) external view override returns (address) {
        uint8 m = ownerAttack;
        if (m == 1) {
            uint256 i;
            while (true) {
                i++;
            }
        }
        if (m == 2) {
            assembly {
                return(0, 300000)
            }
        }
        if (m == 3) {
            assembly {
                mstore(0, not(0))
                return(0, 32)
            }
        }
        if (m == 4) return msg.sender; // the escrow itself
        return _ownerOfInternal(id);
    }
}

/// Test only: a dollar token that tells the receiver "you got paid" before returning.
contract HookToken is MockDollar {
    constructor() MockDollar("Hook token", "HOOK") {}

    function approve(address spender, uint256 amount) external returns (bool) {
        _approve(spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _move(msg.sender, to, amount);
        if (to.code.length > 0) {
            // A failing hook must not undo the payment.
            (bool ok,) = to.call(abi.encodeWithSignature("onPaid()"));
            ok;
        }
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        _pull(from, to, amount);
        return true;
    }
}

/// Test only: a payee or payer contract that tries every function the moment it is paid.
contract ReentrantActor {
    ITrancheAttack public tranche;
    uint256 public dealId;
    address public token;
    uint256 public attempts;
    uint256 public successes;
    bool public armed;

    function setup(address t, uint256 id, address tok) external {
        tranche = ITrancheAttack(t);
        dealId = id;
        token = tok;
    }

    function arm(bool a) external {
        armed = a;
    }

    function forward(address to, bytes calldata data) external {
        (bool ok, bytes memory ret) = to.call(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function approveToken(address tok, address spender) external {
        IERC20(tok).approve(spender, type(uint256).max);
    }

    function callAccept(uint256 id, bytes32 h) external {
        tranche.accept(id, h);
    }

    function callCancel(uint256 id) external {
        tranche.cancel(id);
    }

    function callWithdraw() external {
        tranche.withdrawCredit(token);
    }

    function _try(bytes memory data) internal {
        attempts++;
        (bool ok,) = address(tranche).call(data);
        if (ok) successes++;
    }

    function onPaid() external {
        if (!armed) return;
        _try(abi.encodeCall(ITrancheAttack.poke, (dealId)));
        _try(abi.encodeCall(ITrancheAttack.accept, (dealId, bytes32(0))));
        _try(abi.encodeCall(ITrancheAttack.cancel, (dealId)));
        _try(abi.encodeCall(ITrancheAttack.declareDone, (dealId, address(this))));
        _try(abi.encodeCall(ITrancheAttack.withdrawCredit, (token)));
        _try(abi.encodeCall(ITrancheAttack.rescue, (dealId)));
        _try(abi.encodeCall(ITrancheAttack.confirm, (dealId, 1, address(this), "")));
        _try(abi.encodeCall(ITrancheAttack.object, (dealId, address(this), "")));
    }
}

/// Test only: a contract wallet that misbehaves when asked to check a signature.
contract BadWallet1271 {
    uint8 public mode; // 0 revert, 1 burn gas, 2 return the right word but with junk after, 3 always yes

    constructor(uint8 m) {
        mode = m;
    }

    function isValidSignature(bytes32, bytes calldata) external view returns (bytes4) {
        if (mode == 0) revert("no");
        if (mode == 1) {
            uint256 i;
            while (true) {
                i++;
            }
        }
        return bytes4(0x1626ba7e);
    }
}
