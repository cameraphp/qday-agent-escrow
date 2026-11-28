// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title MockERC20 — LOCAL TESTING ONLY
/// @notice A deliberately simple ERC-20 used by local tests and the local demo.
///         It is NOT tUSD8 and must never be deployed to Aevum Testnet as if it
///         were. Anyone can mint. Failure modes let tests prove that the escrow
///         handles misbehaving tokens.
contract MockERC20 {
    enum FailureMode {
        None, // behave like a normal ERC-20
        ReturnFalse, // transfer/transferFrom return false without moving funds
        Revert, // transfer/transferFrom revert
        NoReturnValue, // succeed but return no data (USDT-style)
        TakeFee // move 1% less than requested (fee-on-transfer)
    }

    string public name;
    string public symbol;
    uint8 public immutable decimals;
    uint256 public totalSupply;
    FailureMode public failureMode;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor(string memory name_, string memory symbol_, uint8 decimals_) {
        name = name_;
        symbol = symbol_;
        decimals = decimals_;
    }

    function setFailureMode(FailureMode mode) external {
        failureMode = mode;
    }

    function mint(address to, uint256 amount) external {
        totalSupply += amount;
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        return _transferWithMode(msg.sender, to, amount);
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        FailureMode mode = failureMode;
        if (mode == FailureMode.Revert) revert("MockERC20: forced revert");
        if (mode == FailureMode.ReturnFalse) return false;
        uint256 allowed = allowance[from][msg.sender];
        require(allowed >= amount, "MockERC20: allowance");
        allowance[from][msg.sender] = allowed - amount;
        return _transferWithMode(from, to, amount);
    }

    function _transferWithMode(address from, address to, uint256 amount) private returns (bool) {
        FailureMode mode = failureMode;
        if (mode == FailureMode.Revert) revert("MockERC20: forced revert");
        if (mode == FailureMode.ReturnFalse) return false;

        uint256 delivered = mode == FailureMode.TakeFee ? amount - amount / 100 : amount;
        require(balanceOf[from] >= amount, "MockERC20: balance");
        balanceOf[from] -= amount;
        balanceOf[to] += delivered;
        totalSupply -= amount - delivered;
        emit Transfer(from, to, delivered);

        if (mode == FailureMode.NoReturnValue) {
            // Return zero bytes to emulate non-standard tokens.
            assembly {
                return(0, 0)
            }
        }
        return true;
    }
}
