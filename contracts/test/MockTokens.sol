// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// Shared by the two dollar token doubles: 6 decimals, open mint, blocklist switch.
abstract contract MockDollar {
    string public name;
    string public symbol;
    uint8 public constant decimals = 6;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => bool) public blocked;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor(string memory n, string memory s) {
        name = n;
        symbol = s;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        totalSupply += amount;
        emit Transfer(address(0), to, amount);
    }

    function setBlocked(address who, bool b) external {
        blocked[who] = b;
    }

    function _approve(address spender, uint256 amount) internal {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
    }

    function _move(address from, address to, uint256 amount) internal {
        require(!blocked[from] && !blocked[to], "blocked");
        require(balanceOf[from] >= amount, "balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }

    function _pull(address from, address to, uint256 amount) internal {
        uint256 a = allowance[from][msg.sender];
        require(a >= amount, "allowance");
        if (a != type(uint256).max) allowance[from][msg.sender] = a - amount;
        _move(from, to, amount);
    }
}

/// USDT style: transfer, transferFrom and approve return nothing.
contract MockUSDT is MockDollar {
    constructor() MockDollar("Tether USD", "USDT") {}

    function approve(address spender, uint256 amount) external {
        _approve(spender, amount);
    }

    function transfer(address to, uint256 amount) external {
        _move(msg.sender, to, amount);
    }

    function transferFrom(address from, address to, uint256 amount) external {
        _pull(from, to, amount);
    }
}

/// USD0 style: returns a bool as the standard says.
contract MockUSDT0 is MockDollar {
    constructor() MockDollar("USDT0", "USDT0") {}

    function approve(address spender, uint256 amount) external returns (bool) {
        _approve(spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _move(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        _pull(from, to, amount);
        return true;
    }
}

/// Takes 1 percent of every transferFrom. Used to prove deposits are balance checked.
contract MockFeeToken is MockDollar {
    constructor() MockDollar("Fee token", "FEE") {}

    function approve(address spender, uint256 amount) external returns (bool) {
        _approve(spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _move(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 cut = amount / 100;
        _pull(from, to, amount - cut);
        _pull(from, address(0xdead), cut);
        return true;
    }
}
