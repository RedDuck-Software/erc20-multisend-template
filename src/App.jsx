import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BrowserProvider,
  Contract,
  MaxUint256,
  formatUnits,
  getAddress,
  hexlify,
  randomBytes,
} from 'ethers';
import { CHAIN, PERMIT2_ADDRESS } from './config.js';
import { ERC20_ABI, PERMIT2_ABI } from './lib/abi.js';
import { parseRecipients, dedupeRows } from './lib/csv.js';

const STORAGE_TOKEN_KEY = 'erc20-multisend-token';
const ONE_HOUR = 3600;
const APPROVAL_THRESHOLD = 2n ** 200n;

const short = (a) => (a ? `${a.slice(0, 6)}...${a.slice(-4)}` : '');
const deadlineFromNow = () => BigInt(Math.floor(Date.now() / 1000) + ONE_HOUR);
const freshProvider = () => new BrowserProvider(window.ethereum);

function normalizeTokenAddress(value) {
  try {
    return getAddress(String(value || '').trim());
  } catch {
    return null;
  }
}

function describeError(e) {
  const code = e?.code;
  if (code === 4001 || code === 'ACTION_REJECTED') return null;
  if (code === 'INSUFFICIENT_FUNDS') return 'Not enough ETH to pay for gas.';
  if (code === 'NETWORK_ERROR') return 'Network error. Check your connection and try again.';

  const raw =
    e?.reason ||
    e?.revert?.args?.[0] ||
    e?.info?.error?.message ||
    e?.shortMessage ||
    e?.message ||
    'Unknown error';
  const text = String(raw);

  if (/insufficient allowance|transferfrom|allowance/i.test(text)) {
    return 'Permit2 allowance is too low. Approve Permit2 for this token and try again.';
  }
  if (/insufficient balance|exceeds balance/i.test(text)) {
    return 'Token balance is too low for this send.';
  }
  if (/signature|invalid signer|InvalidNonce|nonce/i.test(text)) {
    return 'Signature or nonce problem. Try signing again.';
  }
  if (/deadline|expired|SignatureExpired/i.test(text)) {
    return 'The signature expired. Try again.';
  }
  return text.length > 200 ? `${text.slice(0, 200)}...` : text;
}

const fmtEth = (wei) => Number(formatUnits(wei, 18)).toFixed(6);

function isBlockGasLimitError(e, blockGasLimit) {
  const t = String(
    e?.info?.error?.message || e?.error?.message || e?.shortMessage || e?.message || '',
  ).toLowerCase();
  if (
    t.includes('block gas limit') ||
    t.includes('gas required exceeds') ||
    t.includes('intrinsic gas too high') ||
    (t.includes('gas limit') && t.includes('exceed'))
  ) {
    return true;
  }
  const required = t.match(/requires at least\s+(\d+)\s+gas/);
  if (required && blockGasLimit != null) {
    try {
      return BigInt(required[1]) > BigInt(blockGasLimit);
    } catch {
      return false;
    }
  }
  return false;
}

export default function App() {
  const [account, setAccount] = useState(null);
  const [walletChainId, setWalletChainId] = useState(null);
  const [tokenAddressInput, setTokenAddressInput] = useState(() => {
    if (typeof window === 'undefined') return '';
    return window.localStorage.getItem(STORAGE_TOKEN_KEY) || '';
  });
  const [tokenError, setTokenError] = useState('');

  const [token, setToken] = useState(null);
  const [balance, setBalance] = useState(null);
  const [permit2Allowance, setPermit2Allowance] = useState(null);

  const [csvText, setCsvText] = useState('');
  const [fileInputKey, setFileInputKey] = useState(0);
  const [log, setLog] = useState([]);
  const [busy, setBusy] = useState(null);
  const [dupDialog, setDupDialog] = useState(false);

  const hasWallet = Boolean(typeof window !== 'undefined' && window.ethereum);
  const wrongNetwork = Boolean(account && walletChainId != null && walletChainId !== CHAIN.chainId);
  const tokenInputAddress = useMemo(() => normalizeTokenAddress(tokenAddressInput), [tokenAddressInput]);
  const tokenReady = Boolean(token && tokenInputAddress && token.address === tokenInputAddress);
  const decimals = tokenReady ? token.decimals : null;
  const symbol = tokenReady ? token.symbol : null;

  const addLog = useCallback((entry) => {
    setLog((l) => [...l, { id: Date.now() + Math.random(), ...entry }]);
  }, []);

  const parsed = useMemo(() => {
    if (decimals == null || !csvText.trim()) {
      return { rows: [], errors: [], total: 0n, ignored: 0, duplicates: [] };
    }
    return parseRecipients(csvText, decimals);
  }, [csvText, decimals]);

  const total = parsed.total;
  const totalFmt = decimals != null ? formatUnits(total, decimals) : '0';
  const deduped = useMemo(() => dedupeRows(parsed.rows), [parsed.rows]);
  const dedupedTotal = useMemo(() => deduped.reduce((s, r) => s + r.amountRaw, 0n), [deduped]);
  const enoughBalance = balance !== null && total > 0n && balance >= total;
  const canAfford = balance !== null && dedupedTotal > 0n && balance >= dedupedTotal;
  const permit2Enabled = permit2Allowance !== null && permit2Allowance > APPROVAL_THRESHOLD;
  const needsApproval = permit2Allowance !== null && !permit2Enabled;

  const syncWallet = useCallback(async () => {
    if (!hasWallet) return;
    try {
      const [accs, chainIdHex] = await Promise.all([
        window.ethereum.request({ method: 'eth_accounts' }),
        window.ethereum.request({ method: 'eth_chainId' }),
      ]);
      setAccount(accs[0] ?? null);
      setWalletChainId(parseInt(chainIdHex, 16));
    } catch {
      /* ignore wallet sync errors */
    }
  }, [hasWallet]);

  useEffect(() => {
    if (!hasWallet) return undefined;
    syncWallet();
    const onAccounts = (accs) => setAccount(accs[0] ?? null);
    const onChain = (chainIdHex) => setWalletChainId(parseInt(chainIdHex, 16));
    window.ethereum.on('accountsChanged', onAccounts);
    window.ethereum.on('chainChanged', onChain);
    return () => {
      window.ethereum.removeListener('accountsChanged', onAccounts);
      window.ethereum.removeListener('chainChanged', onChain);
    };
  }, [hasWallet, syncWallet]);

  const connect = async () => {
    if (!hasWallet) {
      addLog({ type: 'err', text: 'No injected wallet found.' });
      return;
    }
    try {
      const accs = await window.ethereum.request({ method: 'eth_requestAccounts' });
      const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
      setAccount(accs[0] ?? null);
      setWalletChainId(parseInt(chainIdHex, 16));
    } catch (e) {
      if (e?.code !== 4001) {
        addLog({ type: 'err', text: `Failed to connect: ${e.shortMessage || e.message}` });
      }
    }
  };

  const disconnect = async () => {
    try {
      await window.ethereum?.request({
        method: 'wallet_revokePermissions',
        params: [{ eth_accounts: {} }],
      });
    } catch {
      /* wallet does not support revoke */
    }
    setAccount(null);
    setWalletChainId(null);
    setToken(null);
    setBalance(null);
    setPermit2Allowance(null);
  };

  const switchNetwork = async () => {
    try {
      await window.ethereum.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: CHAIN.hexChainId }],
      });
    } catch (e) {
      if (e?.code !== 4001) {
        addLog({ type: 'err', text: `Failed to switch network: ${e.shortMessage || e.message}` });
      }
    }
  };

  const refreshState = useCallback(
    async (tokenAddress, owner = account) => {
      if (!owner) return null;
      const c = new Contract(tokenAddress, ERC20_ABI, freshProvider());
      const [bal, alw] = await Promise.all([
        c.balanceOf(owner),
        c.allowance(owner, PERMIT2_ADDRESS),
      ]);
      setBalance(bal);
      setPermit2Allowance(alw);
      return { balance: bal, allowance: alw };
    },
    [account],
  );

  useEffect(() => {
    if (!account || wrongNetwork || !tokenReady) return;
    refreshState(token.address).catch((e) => {
      const msg = describeError(e);
      if (msg) addLog({ type: 'err', text: `Failed to refresh token state: ${msg}` });
    });
  }, [account, wrongNetwork, tokenReady, token?.address, refreshState, addLog]);

  const onTokenAddressChange = (e) => {
    const value = e.target.value;
    setTokenAddressInput(value);
    setTokenError('');
    if (normalizeTokenAddress(value) !== token?.address) {
      setToken(null);
      setBalance(null);
      setPermit2Allowance(null);
    }
  };

  const loadToken = useCallback(async () => {
    if (!account || wrongNetwork || busy) return;
    const tokenAddress = normalizeTokenAddress(tokenAddressInput);
    if (!tokenAddress) {
      setTokenError('Enter a valid ERC20 contract address.');
      return;
    }

    setBusy('token');
    setTokenError('');
    try {
      const c = new Contract(tokenAddress, ERC20_ABI, freshProvider());
      const [sym, dec, name] = await Promise.all([
        c.symbol().catch(() => 'TOKEN'),
        c.decimals(),
        c.name().catch(() => ''),
      ]);
      const decimalsNumber = Number(dec);
      if (!Number.isInteger(decimalsNumber) || decimalsNumber < 0 || decimalsNumber > 255) {
        throw new Error('Token decimals are invalid.');
      }

      const nextToken = {
        address: tokenAddress,
        symbol: String(sym || 'TOKEN'),
        decimals: decimalsNumber,
        name: String(name || ''),
      };
      setToken(nextToken);
      window.localStorage.setItem(STORAGE_TOKEN_KEY, tokenAddress);
      await refreshState(tokenAddress);
      addLog({ type: 'ok', text: `Loaded ${nextToken.symbol} on ${CHAIN.name}.` });
    } catch (e) {
      const msg = describeError(e) || 'Failed to read token metadata.';
      setToken(null);
      setBalance(null);
      setPermit2Allowance(null);
      setTokenError(msg);
      addLog({ type: 'err', text: `Token load failed: ${msg}` });
    } finally {
      setBusy(null);
    }
  }, [account, wrongNetwork, busy, tokenAddressInput, refreshState, addLog]);

  const onFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setCsvText(String(reader.result || ''));
    reader.readAsText(file);
  };

  const clearCsv = () => {
    setCsvText('');
    setFileInputKey((k) => k + 1);
  };

  const approvePermit2 = async () => {
    if (!tokenReady || wrongNetwork || busy) return;
    setBusy('approve');
    try {
      const provider = freshProvider();
      const net = await provider.getNetwork();
      if (Number(net.chainId) !== CHAIN.chainId) {
        addLog({ type: 'err', text: `Wrong network. Switch your wallet to ${CHAIN.name}.` });
        return;
      }

      const signer = await provider.getSigner();
      const owner = await signer.getAddress();
      setAccount(owner);

      const tokenR = new Contract(token.address, ERC20_ABI, provider);
      const currentAllowance = await tokenR.allowance(owner, PERMIT2_ADDRESS);
      setPermit2Allowance(currentAllowance);
      if (currentAllowance > APPROVAL_THRESHOLD) {
        addLog({ type: 'ok', text: 'Permit2 is already approved for this token.' });
        return;
      }

      const tokenW = new Contract(token.address, ERC20_ABI, signer);
      const sendApproval = async (amount, label) => {
        let gasLimit;
        try {
          gasLimit = await tokenW.approve.estimateGas(PERMIT2_ADDRESS, amount);
        } catch (simErr) {
          const why = describeError(simErr) || 'the wallet rejected the check';
          throw new Error(`${label} check failed: ${why}`);
        }

        const gasLimitBuffered = (gasLimit * 12n) / 10n;
        const fee = await provider.getFeeData();
        const gasPrice = fee.maxFeePerGas ?? fee.gasPrice ?? 0n;
        const ethBal = await provider.getBalance(owner);
        if (gasPrice > 0n && ethBal < gasLimitBuffered * gasPrice) {
          addLog({
            type: 'err',
            text: `Not enough ETH for gas: need ~${fmtEth(gasLimitBuffered * gasPrice)} ETH, have ${fmtEth(ethBal)}.`,
          });
          return false;
        }

        const tx = await tokenW.approve(PERMIT2_ADDRESS, amount, { gasLimit: gasLimitBuffered });
        addLog({ type: 'link', text: `${label} transaction sent`, href: `${CHAIN.explorer}/tx/${tx.hash}` });
        const rcpt = await tx.wait();
        if (rcpt.status === 0) {
          addLog({ type: 'err', text: `${label} transaction reverted on-chain.` });
          return false;
        }
        return true;
      };

      addLog({ type: 'muted', text: `Approve Permit2 for ${token.symbol} in your wallet.` });
      let approved = false;
      try {
        approved = await sendApproval(MaxUint256, 'Approval');
      } catch (firstErr) {
        if (currentAllowance <= 0n) throw firstErr;
        addLog({ type: 'muted', text: 'This token requires resetting the existing allowance first.' });
        const reset = await sendApproval(0n, 'Allowance reset');
        if (!reset) return;
        approved = await sendApproval(MaxUint256, 'Approval');
      }

      if (!approved) return;
      const state = await refreshState(token.address, owner);
      if (state?.allowance > APPROVAL_THRESHOLD) {
        addLog({ type: 'ok', text: 'Permit2 approval complete.' });
      } else {
        addLog({ type: 'err', text: 'Approval finished, but the allowance still looks too low.' });
      }
    } catch (e) {
      const msg = describeError(e);
      if (msg) addLog({ type: 'err', text: `Approval failed: ${msg}` });
    } finally {
      setBusy(null);
    }
  };

  const send = () => {
    if (!tokenReady || wrongNetwork || parsed.rows.length === 0 || !permit2Enabled || busy) return;
    if (parsed.duplicates.length > 0) {
      setDupDialog(true);
      return;
    }
    runSend(parsed.rows);
  };

  const runSend = async (recipientRows) => {
    setDupDialog(false);
    if (!tokenReady || wrongNetwork || recipientRows.length === 0 || !permit2Enabled) return;
    setBusy('send');
    try {
      const provider = freshProvider();
      const net = await provider.getNetwork();
      if (Number(net.chainId) !== CHAIN.chainId) {
        addLog({ type: 'err', text: `Wrong network. Switch your wallet to ${CHAIN.name}.` });
        return;
      }

      const signer = await provider.getSigner();
      const owner = await signer.getAddress();
      setAccount(owner);

      const permitted = recipientRows.map((r) => ({ token: token.address, amount: r.amountRaw }));
      const transferDetails = recipientRows.map((r) => ({ to: r.address, requestedAmount: r.amountRaw }));
      const sendTotal = recipientRows.reduce((sum, r) => sum + r.amountRaw, 0n);
      const totalStr = formatUnits(sendTotal, decimals);

      const tokenR = new Contract(token.address, ERC20_ABI, provider);
      const [freshBal, freshAllowance] = await Promise.all([
        tokenR.balanceOf(owner),
        tokenR.allowance(owner, PERMIT2_ADDRESS),
      ]);
      setBalance(freshBal);
      setPermit2Allowance(freshAllowance);

      if (freshBal < sendTotal) {
        addLog({
          type: 'err',
          text: `Balance too low: need ${totalStr} ${symbol}, have ${formatUnits(freshBal, decimals)}.`,
        });
        return;
      }
      if (freshAllowance < sendTotal) {
        addLog({ type: 'err', text: 'Permit2 approval is missing or too low for this batch.' });
        return;
      }

      const nonce = BigInt(hexlify(randomBytes(32)));
      const deadline = deadlineFromNow();
      const domain = { name: 'Permit2', chainId: CHAIN.chainId, verifyingContract: PERMIT2_ADDRESS };
      const types = {
        PermitBatchTransferFrom: [
          { name: 'permitted', type: 'TokenPermissions[]' },
          { name: 'spender', type: 'address' },
          { name: 'nonce', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ],
        TokenPermissions: [
          { name: 'token', type: 'address' },
          { name: 'amount', type: 'uint256' },
        ],
      };
      const message = { permitted, spender: owner, nonce, deadline };

      addLog({ type: 'muted', text: `Sign transfer of ${totalStr} ${symbol} to ${recipientRows.length} recipient(s).` });
      const signature = await signer.signTypedData(domain, types, message);

      const permit2 = new Contract(PERMIT2_ADDRESS, PERMIT2_ABI, signer);
      const args = [{ permitted, nonce, deadline }, transferDetails, owner, signature];

      addLog({ type: 'muted', text: 'Checking transaction gas.' });
      const latestBlock = await provider.getBlock('latest');
      const blockGasLimit = latestBlock?.gasLimit ?? 30_000_000n;
      const tooManyMsg =
        `Too many recipients for one transaction. It does not fit in one block ` +
        `(block gas limit ~${Number(blockGasLimit).toLocaleString()} gas). ` +
        `Split the list into smaller batches and send them separately.`;

      let gasLimit;
      try {
        gasLimit = await permit2.permitTransferFrom.estimateGas(...args);
      } catch (simErr) {
        if (isBlockGasLimitError(simErr, blockGasLimit)) {
          addLog({ type: 'err', text: tooManyMsg });
          return;
        }
        const why = describeError(simErr) || 'the wallet rejected the check';
        addLog({ type: 'err', text: `Check failed. Nothing was sent. ${why}` });
        return;
      }

      if (gasLimit > blockGasLimit) {
        addLog({ type: 'err', text: tooManyMsg });
        return;
      }

      let gasLimitBuffered = (gasLimit * 12n) / 10n;
      if (gasLimitBuffered > blockGasLimit) gasLimitBuffered = blockGasLimit;

      const fee = await provider.getFeeData();
      const gasPrice = fee.maxFeePerGas ?? fee.gasPrice ?? 0n;
      const ethBal = await provider.getBalance(owner);
      if (gasPrice > 0n && ethBal < gasLimitBuffered * gasPrice) {
        addLog({
          type: 'err',
          text: `Not enough ETH for gas: need ~${fmtEth(gasLimitBuffered * gasPrice)} ETH, have ${fmtEth(ethBal)}.`,
        });
        return;
      }

      const tx = await permit2.permitTransferFrom(...args, { gasLimit: gasLimitBuffered });
      addLog({ type: 'link', text: 'Multisend transaction sent', href: `${CHAIN.explorer}/tx/${tx.hash}` });
      const rcpt = await tx.wait();
      if (rcpt.status === 0) {
        addLog({ type: 'err', text: 'Transaction reverted on-chain. No tokens were sent.' });
        return;
      }
      await refreshState(token.address, owner);
      addLog({ type: 'ok', text: `Done. Sent ${totalStr} ${symbol} to ${recipientRows.length} recipient(s) in block ${rcpt.blockNumber}.` });
    } catch (e) {
      const msg = describeError(e);
      if (msg) addLog({ type: 'err', text: `Multisend failed: ${msg}` });
    } finally {
      setBusy(null);
    }
  };

  const ready =
    account && !wrongNetwork && tokenReady &&
    parsed.rows.length > 0 && parsed.errors.length === 0 && canAfford;
  const canApprove = account && !wrongNetwork && tokenReady && needsApproval && !busy;
  const canSend = ready && permit2Enabled && !busy;

  return (
    <main className="wrap">
      <header className="head">
        <h1>ERC20 Multisend</h1>
        <div className="head-right">
          <span className="badge">{CHAIN.name}</span>
          {account ? (
            <>
              <span className="badge" title={account}>{short(account)}</span>
              <button className="btn ghost" onClick={disconnect}>Disconnect</button>
            </>
          ) : (
            <button className="btn" onClick={connect}>Connect wallet</button>
          )}
        </div>
      </header>

      {!hasWallet && (
        <div className="warn">No injected wallet detected. Install MetaMask or another EIP-1193 wallet.</div>
      )}

      {wrongNetwork && (
        <div className="warn">
          <span>Wallet is on a different network. This app operates on {CHAIN.name}.</span>
          <button className="btn" onClick={switchNetwork}>Switch to {CHAIN.name}</button>
        </div>
      )}

      {hasWallet && !account && (
        <section className="card hero">
          <h2>Connect wallet</h2>
          <p>Connect on {CHAIN.name} to prepare a token batch.</p>
          <button className="btn primary big" onClick={connect}>Connect wallet</button>
        </section>
      )}

      {account && !wrongNetwork && (
        <>
          <section className="card">
            <h2><span className="step">1</span> Token</h2>
            <label className="label" htmlFor="token-address">Token contract</label>
            <div className="row token-row">
              <input
                id="token-address"
                className="input"
                value={tokenAddressInput}
                placeholder="0x..."
                spellCheck="false"
                onChange={onTokenAddressChange}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') loadToken();
                }}
              />
              <button className="btn primary" type="button" onClick={loadToken} disabled={Boolean(busy) || !tokenAddressInput.trim()}>
                {busy === 'token' ? 'Loading...' : tokenReady ? 'Reload token' : 'Load token'}
              </button>
            </div>
            {tokenError && (
              <div className="errors">
                <div>{tokenError}</div>
              </div>
            )}
            {tokenReady && (
              <div className="token-info">
                <span><span className="k">Contract</span>
                  <b><a href={`${CHAIN.explorer}/token/${token.address}`} target="_blank" rel="noreferrer">{short(token.address)} - explorer</a></b>
                </span>
                <span><span className="k">Symbol</span><b>{symbol}</b></span>
                {token.name && <span><span className="k">Name</span><b>{token.name}</b></span>}
                <span><span className="k">Decimals</span><b>{decimals}</b></span>
                {balance !== null && (
                  <span><span className="k">Balance</span><b>{formatUnits(balance, decimals)}</b></span>
                )}
                <span><span className="k">Permit2</span><b>{permit2Enabled ? 'approved' : 'needs approval'}</b></span>
              </div>
            )}
          </section>

          {tokenReady && (
            <section className="card">
              <h2><span className="step">2</span> Permit2 Approval</h2>
              <p className="hint">
                Permit2 needs one ERC20 allowance for this token. Each batch after that uses one typed-data signature and one transaction.
              </p>
              <div className="summary">
                <div className="box">
                  <div className="k">Token</div>
                  <div className="v">{symbol}</div>
                </div>
                <div className="box">
                  <div className="k">Status</div>
                  <div className={`v ${permit2Enabled ? 'good' : 'bad'}`}>{permit2Enabled ? 'approved' : 'needed'}</div>
                </div>
              </div>
              <div className="row actions">
                <button className="btn primary" type="button" onClick={approvePermit2} disabled={!canApprove}>
                  {busy === 'approve' ? 'Approving...' : permit2Enabled ? 'Approved' : 'Approve Permit2'}
                </button>
                <button className="btn ghost" type="button" onClick={() => refreshState(token.address)} disabled={Boolean(busy)}>
                  Refresh
                </button>
              </div>
            </section>
          )}

          {tokenReady && (
            <section className="card">
              <h2><span className="step">3</span> Recipients</h2>
              <label className="label" htmlFor="recipient-rows">Rows</label>
              <textarea
                id="recipient-rows"
                className="textarea"
                value={csvText}
                placeholder={'0x0000000000000000000000000000000000000000,100\n0x1111111111111111111111111111111111111111,250.5'}
                spellCheck="false"
                onChange={(e) => setCsvText(e.target.value)}
              />
              <div className="row file-row">
                <input key={fileInputKey} className="file" type="file" accept=".csv,.txt" onChange={onFile} />
                <button className="btn ghost" type="button" onClick={clearCsv} disabled={!csvText.trim()}>
                  Clear
                </button>
              </div>

              {parsed.errors.length > 0 && (
                <div className="errors">
                  {parsed.errors.map((er, i) => <div key={i}>{er}</div>)}
                </div>
              )}

              {parsed.ignored > 0 && (
                <p className="hint" style={{ marginTop: 10 }}>
                  {parsed.ignored} empty row(s) ignored.
                </p>
              )}

              {parsed.duplicates.length > 0 && (
                <p className="hint" style={{ marginTop: 10 }}>
                  {parsed.duplicates.length} duplicate address(es). Choose how to handle them when sending.
                </p>
              )}

              {parsed.rows.length > 0 && (
                <div className="preview">
                  <table>
                    <thead>
                      <tr><th>#</th><th>Address</th><th style={{ textAlign: 'right' }}>Amount</th></tr>
                    </thead>
                    <tbody>
                      {parsed.rows.map((r, i) => (
                        <tr key={`${r.address}-${i}`}>
                          <td className="muted">{i + 1}</td>
                          <td className="addr">{r.address}</td>
                          <td className="amt">{r.amountText}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {tokenReady && (
            <section className="card">
              <h2><span className="step">4</span> Send</h2>
              {parsed.rows.length > 0 && (
                <div className="summary">
                  <div className="box"><div className="k">Recipients</div><div className="v">{parsed.rows.length}</div></div>
                  <div className="box"><div className="k">Total</div><div className="v">{totalFmt} {symbol}</div></div>
                  <div className="box">
                    <div className="k">Balance</div>
                    <div className={`v ${enoughBalance ? 'good' : 'bad'}`}>{enoughBalance ? 'enough' : 'low'}</div>
                  </div>
                  <div className="box">
                    <div className="k">Permit2</div>
                    <div className={`v ${permit2Enabled ? 'good' : 'bad'}`}>{permit2Enabled ? 'ready' : 'needed'}</div>
                  </div>
                </div>
              )}
              {parsed.rows.length > 250 && (
                <p className="hint" style={{ marginTop: 12 }}>
                  {parsed.rows.length} recipients may exceed the block gas limit. Split large batches if the gas check fails.
                </p>
              )}
              <div className="row actions">
                <button className="btn primary" onClick={send} disabled={!canSend}>
                  {busy === 'send' ? 'Sending...' : 'Send multisend'}
                </button>
              </div>
            </section>
          )}
        </>
      )}

      {log.length > 0 && (
        <section className="card">
          <h2>Log</h2>
          <div className="log">
            {log.map((e) => (
              <div key={e.id} className={e.type === 'ok' ? 'ok' : e.type === 'err' ? 'err' : 'muted'}>
                {e.type === 'link' ? <a href={e.href} target="_blank" rel="noreferrer">{e.text}</a> : e.text}
              </div>
            ))}
          </div>
        </section>
      )}

      {dupDialog && (() => {
        const extra = parsed.rows.length - deduped.length;
        return (
          <div className="modal-overlay" role="dialog" aria-modal="true" onClick={() => setDupDialog(false)}>
            <div className="modal" onClick={(e) => e.stopPropagation()}>
              <h3>Duplicate addresses found</h3>
              <p>
                {parsed.duplicates.length} address(es) appear more than once
                ({extra} extra row{extra === 1 ? '' : 's'}).
              </p>
              <ul className="dup-list">
                {parsed.duplicates.map((d) => (
                  <li key={d.address}><span className="addr">{d.address}</span> x{d.count}</li>
                ))}
              </ul>
              <div className="modal-actions">
                <button className="btn ghost" onClick={() => setDupDialog(false)}>Cancel</button>
                <button className="btn" onClick={() => runSend(deduped)}>
                  Send once per address ({formatUnits(dedupedTotal, decimals)} {symbol})
                </button>
                <button
                  className="btn primary"
                  onClick={() => runSend(parsed.rows)}
                  disabled={balance !== null && total > balance}
                  title={balance !== null && total > balance ? 'Balance too low for every row' : undefined}
                >
                  Send every row ({totalFmt} {symbol})
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </main>
  );
}
