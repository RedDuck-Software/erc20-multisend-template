// The app enforces one active network selected with VITE_CHAIN.
// Token selection happens in the UI so the template can send any ERC20 token.
const CHAINS = {
  mainnet: {
    key: 'mainnet',
    chainId: 1,
    hexChainId: '0x1',
    name: 'Ethereum Mainnet',
    native: 'ETH',
    explorer: 'https://etherscan.io',
  },
  sepolia: {
    key: 'sepolia',
    chainId: 11155111,
    hexChainId: '0xaa36a7',
    name: 'Sepolia',
    native: 'ETH',
    explorer: 'https://sepolia.etherscan.io',
  },
};

const selected = (import.meta.env.VITE_CHAIN || 'mainnet').toLowerCase();

export const CHAIN = CHAINS[selected] || CHAINS.mainnet;

// Uniswap Permit2 is deployed at the same canonical address on supported EVM networks.
export const PERMIT2_ADDRESS = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
