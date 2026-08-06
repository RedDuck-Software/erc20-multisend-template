export const ERC20_ABI = [
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 value) returns (bool)',
];

// Uniswap Permit2 SignatureTransfer, batched variant. One typed-data signature
// authorizes the selected token transfers for the current transaction.
export const PERMIT2_ABI = [
  'function permitTransferFrom(((address token,uint256 amount)[] permitted,uint256 nonce,uint256 deadline) permit, (address to,uint256 requestedAmount)[] transferDetails, address owner, bytes signature)',
];
