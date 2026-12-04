import { useCallback, useEffect, useState } from 'react'
import {
  getWallet,
  createWallet,
  getWalletTransactions,
  depositRealWallet,
  transferWallet,
  getNativeWallet,
  getNativeWalletTransactions
} from '../api/api'

export default function FinancialWallet() {
  const [wallets, setWallets] = useState([])
  const [selectedId, setSelectedId] = useState('')
  const [transactions, setTransactions] = useState([])
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const [walletType, setWalletType] = useState('demo')
  const [walletName, setWalletName] = useState('My Demo Wallet')
  const [depositAmount, setDepositAmount] = useState('1000')
  const [transferFromId, setTransferFromId] = useState('')
  const [transferToId, setTransferToId] = useState('')
  const [transferAmount, setTransferAmount] = useState('')
  const [transferLoading, setTransferLoading] = useState(false)
  const [transferMessage, setTransferMessage] = useState('')
  const [transactionFilter, setTransactionFilter] = useState('all')
  const [transactionSearch, setTransactionSearch] = useState('')
  const [nativeWalletType, setNativeWalletType] = useState('demo')
  const [nativeData, setNativeData] = useState(null)
  const [nativeTransactions, setNativeTransactions] = useState([])
  const [nativeLoading, setNativeLoading] = useState(true)
  const [nativeError, setNativeError] = useState('')

  const realWallets = wallets.filter(
    wallet => wallet.wallet_type === 'real' && wallet.status === 'active'
  )


  const selectedWallet = wallets.find(w => w.id === selectedId)

  const filteredTransactions = transactions.filter(tx => {
    const type = tx.transaction_type || ''
    const matchesType =
      transactionFilter === 'all' || type === transactionFilter

    const search = transactionSearch.trim().toLowerCase()
    const matchesSearch = !search || [
      type,
      tx.description,
      tx.reference_id,
      tx.status
    ].some(value => String(value || '').toLowerCase().includes(search))

    return matchesType && matchesSearch
  })

  const transactionLabel = type => {
    const labels = {
      transfer_in: 'INCOMING TRANSFER',
      transfer_out: 'OUTGOING TRANSFER',
      deposit: 'DEPOSIT',
      withdrawal: 'WITHDRAWAL',
      economy_allocation: 'ECONOMY ALLOCATION',
      economy_return: 'ECONOMY RETURN',
      refund: 'REFUND',
      adjustment: 'BALANCE ADJUSTMENT'
    }

    return labels[type] || String(type || 'transaction')
      .replaceAll('_', ' ')
      .toUpperCase()
  }

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')

    try {
      const response = await getWallet()
      const list = response.wallets || response.data?.wallets || []

      setWallets(list)

      setSelectedId(current =>
        list.some(w => w.id === current) ? current : (list[0]?.id || '')
      )
    } catch (err) {
      setError(err.message || 'Unable to load wallets.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  useEffect(() => {
    if (!selectedId) {
      setTransactions([])
      return
    }

    let cancelled = false

    getWalletTransactions(selectedId, 50)
      .then(response => {
        if (!cancelled) {
          setTransactions(
            response.transactions || response.data?.transactions || []
          )
        }
      })
      .catch(err => {
        if (!cancelled) setError(err.message || 'Unable to load transactions.')
      })

    return () => {
      cancelled = true
    }
  }, [selectedId])

  useEffect(() => {
    let cancelled = false;

    async function loadNativeWallet() {
      setNativeLoading(true);
      setNativeError('');

      try {
        const [walletResponse, transactionResponse] = await Promise.all([
          getNativeWallet(nativeWalletType),
          getNativeWalletTransactions(nativeWalletType, 1, 20)
        ]);

        if (cancelled) return;

        setNativeData(walletResponse.wallet || walletResponse.data?.wallet
          ? {
              wallet: walletResponse.wallet || walletResponse.data?.wallet,
              market: walletResponse.market || walletResponse.data?.market,
              supply: walletResponse.supply || walletResponse.data?.supply
            }
          : walletResponse.data || null
        );

        setNativeTransactions(
          transactionResponse.transactions ||
          transactionResponse.data?.transactions || []
        );
      } catch (err) {
        if (!cancelled) {
          setNativeError(err.message || 'Unable to load DRN wallet.');
        }
      } finally {
        if (!cancelled) setNativeLoading(false);
      }
    }

    loadNativeWallet();

    return () => {
      cancelled = true;
    };
  }, [nativeWalletType]);

  async function handleCreate(event) {
    event.preventDefault()

    if (!walletName.trim()) return

    if (walletType === 'real') {
      const amount = Number(depositAmount)

      if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) {
        setError('Enter an amount between KSh 0.01 and KSh 1,000,000.')
        return
      }
    }

    setCreating(true)
    setError('')

    try {
      const response = await createWallet(walletType, walletName.trim())
      const wallet = response.wallet || response.data?.wallet

      if (!wallet) {
        throw new Error('Wallet creation returned no wallet details.')
      }

      if (walletType === 'real') {
        try {
          const idempotencyKey =
            globalThis.crypto?.randomUUID?.() ||
            `${Date.now()}-${Math.random().toString(36).slice(2)}`

          await depositRealWallet(
            wallet.id,
            depositAmount,
            idempotencyKey
          )
        } catch (depositError) {
          await refresh()
          setSelectedId(wallet.id)
          setError(
            `Wallet created, but simulated deposit failed: ${depositError.message}.`
          )
          return
        }
      }

      await refresh()
      setSelectedId(wallet.id)
      setDepositAmount('1000')

    } catch (err) {
      setError(err.message || 'Unable to create wallet.')
    } finally {
      setCreating(false)
    }
  }

  async function handleTransfer(event) {
    event.preventDefault()

    const fromId = transferFromId || realWallets[0]?.id
    const toId = transferToId || realWallets.find(w => w.id !== fromId)?.id
    const amount = Number(transferAmount)

    if (!fromId || !toId || fromId === toId) {
      setError('Select two different active REAL wallets.')
      return
    }

    if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) {
      setError('Enter a valid transfer amount.')
      return
    }

    setTransferLoading(true)
    setError('')
    setTransferMessage('')

    try {
      const idempotencyKey =
        globalThis.crypto?.randomUUID?.() ||
        `${Date.now()}-${Math.random().toString(36).slice(2)}`

      await transferWallet(fromId, toId, transferAmount, idempotencyKey)

      setTransferMessage('Transfer completed successfully.')
      setTransferAmount('')
      await refresh()

      if (selectedId === fromId) {
        const response = await getWalletTransactions(fromId, 50)
        setTransactions(
          response.transactions || response.data?.transactions || []
        )
      }
    } catch (err) {
      setError(err.message || 'Unable to complete wallet transfer.')
    } finally {
      setTransferLoading(false)
    }
  }

  const money = (amount, currency = 'KES') =>
    `${currency} ${Number(amount || 0).toLocaleString('en-KE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })}`

  return (
    <section style={{
      maxWidth: 950,
      margin: '0 auto',
      padding: 20,
      color: 'inherit'
    }}>
      <h2>My Wallets</h2>
      <p style={{ opacity: .7 }}>
        Manage separate demo and real-money wallets. Each wallet has its own
        balance and transaction history.
      </p>

      {error && <p role="alert" style={{ color: '#e66' }}>{error}</p>}

      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
        gap: 14,
        margin: '22px 0'
      }}>
        {wallets.map(wallet => (
          <button
            key={wallet.id}
            type="button"
            onClick={() => setSelectedId(wallet.id)}
            style={{
              textAlign: 'left',
              padding: 18,
              borderRadius: 14,
              border: selectedId === wallet.id
                ? '2px solid #36b7a0'
                : '1px solid rgba(128,128,128,.35)',
              background: wallet.wallet_type === 'demo'
                ? 'rgba(43,130,170,.12)'
                : 'rgba(38,150,100,.12)',
              color: 'inherit',
              cursor: 'pointer'
            }}
          >
            <strong>{wallet.wallet_name}</strong>
            <div style={{
              fontSize: 12,
              opacity: .7,
              margin: '7px 0'
            }}>
              {(wallet.wallet_type || 'real').toUpperCase()} ·
              {' '}{wallet.status}
            </div>
            <div style={{ fontSize: 21, fontWeight: 800 }}>
              {money(wallet.balance, wallet.currency)}
            </div>
          </button>
        ))}
      </div>

      <section style={{
        border: '1px solid rgba(128,128,128,.3)',
        borderRadius: 14,
        padding: 18,
        margin: '24px 0',
        background: 'rgba(45,145,125,.06)'
      }}>
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12
        }}>
          <div>
            <h3 style={{ margin: 0 }}>DrissNow Network Token</h3>
            <small style={{ opacity: .65 }}>Native asset · DRN</small>
          </div>

          <select
            value={nativeWalletType}
            onChange={event => setNativeWalletType(event.target.value)}
            aria-label="DRN wallet environment"
            style={{ padding: 10, borderRadius: 8 }}
          >
            <option value="demo">DEMO DRN</option>
            <option value="real">REAL DRN</option>
          </select>
        </div>

        {nativeLoading && <p>Loading DRN wallet...</p>}

        {nativeError && (
          <p role="alert" style={{ color: '#e66' }}>{nativeError}</p>
        )}

        {!nativeLoading && nativeData && (
          <>
            <div style={{
              margin: '18px 0',
              padding: 16,
              borderRadius: 12,
              background: 'rgba(45,145,125,.10)'
            }}>
              <small style={{ opacity: .7 }}>Available DRN balance</small>
              <div style={{
                fontSize: 30,
                fontWeight: 800,
                marginTop: 5,
                overflowWrap: 'anywhere'
              }}>
                {Number(nativeData.wallet?.balance || 0).toLocaleString('en-KE', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 8
                })} DRN
              </div>
              <small style={{ opacity: .65 }}>
                {nativeData.wallet?.wallet_type?.toUpperCase()} wallet
              </small>
            </div>

            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))',
              gap: 12
            }}>
              <div>
                <small style={{ opacity: .65 }}>DRN market price</small>
                <div style={{ fontWeight: 700 }}>
                  {nativeData.market?.price_kes == null
                    ? 'Not priced'
                    : 'KSh ' + Number(nativeData.market.price_kes).toLocaleString('en-KE', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 8
                      })}
                </div>
                <small style={{ opacity: .6 }}>
                  {nativeData.market?.price_status === 'priced'
                    ? 'Pool-derived indicative price'
                    : 'Liquidity pool not yet priced'}
                </small>
              </div>

              <div>
                <small style={{ opacity: .65 }}>Network gas rate</small>
                <div style={{ fontWeight: 700 }}>
                  {Number(nativeData.market?.gas_price_drn_per_second || 0).toFixed(8)} DRN/s
                </div>
              </div>

              <div>
                <small style={{ opacity: .65 }}>Total minted</small>
                <div style={{ fontWeight: 700 }}>
                  {Number(nativeData.supply?.total_minted || 0).toLocaleString('en-KE')} DRN
                </div>
              </div>
            </div>
          </>
        )}

        {!nativeLoading && !nativeError && nativeTransactions.length === 0 && (
          <p style={{ opacity: .65, marginBottom: 0 }}>
            No DRN transactions in this wallet yet.
          </p>
        )}

        {nativeTransactions.length > 0 && (
          <div style={{ marginTop: 22 }}>
            <h4 style={{ marginBottom: 8 }}>DRN transaction history</h4>
            {nativeTransactions.map((tx, index) => {
              const incoming = [
                'transfer_in',
                'session_issuance',
                'admin_credit',
                'pool_buy'
              ].includes(tx.entry_type);

              return (
                <div
                  key={tx.id || index}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 12,
                    padding: '12px 2px',
                    borderBottom: '1px solid rgba(128,128,128,.18)'
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <strong>{String(tx.entry_type || 'transaction').replaceAll('_', ' ').toUpperCase()}</strong>
                    <small style={{
                      display: 'block',
                      opacity: .6,
                      marginTop: 4,
                      overflowWrap: 'anywhere'
                    }}>
                      {tx.description || tx.reference_id || ''}
                    </small>
                    <small style={{ display: 'block', opacity: .55, marginTop: 3 }}>
                      {tx.created_at || ''}
                    </small>
                  </div>
                  <strong style={{
                    flexShrink: 0,
                    color: incoming ? '#218b79' : '#d58b45'
                  }}>
                    {incoming ? '+' : '−'}
                    {Number(tx.amount || 0).toLocaleString('en-KE', {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 8
                    })} DRN
                  </strong>
                </div>
              );
            })}
          </div>
        )}

        <p style={{ fontSize: 11, opacity: .55, marginBottom: 0 }}>
          DRN is separate from your KES wallet. The displayed KES price is indicative and depends on available pool reserves.
        </p>
      </section>

      {loading && <p>Loading wallets...</p>}

      {!loading && wallets.length === 0 && (
        <p>No wallets yet. Create your first wallet below.</p>
      )}

      <form
        onSubmit={handleCreate}
        style={{
          border: '1px solid rgba(128,128,128,.3)',
          borderRadius: 14,
          padding: 18,
          margin: '22px 0'
        }}
      >
        <h3 style={{ marginTop: 0 }}>Create a wallet</h3>

        <label style={{ display: 'block', marginBottom: 7 }}>
          Wallet type
        </label>
        <select
          value={walletType}
          onChange={event => {
            const type = event.target.value
            setWalletType(type)
            setWalletName(type === 'demo' ? 'My Demo Wallet' : 'My Real Wallet')
          }}
          style={{
            width: '100%',
            padding: 12,
            marginBottom: 14,
            borderRadius: 8
          }}
        >
          <option value="demo">DEMO — simulated funds</option>
          <option value="real">REAL — actual funds</option>
        </select>

        <label style={{ display: 'block', marginBottom: 7 }}>
          Wallet name
        </label>
        <input
          value={walletName}
          onChange={event => setWalletName(event.target.value)}
          maxLength={80}
          required
          style={{
            width: '100%',
            boxSizing: 'border-box',
            padding: 12,
            marginBottom: 14,
            borderRadius: 8
          }}
        />

        {walletType === 'real' && (

          <>

            <label style={{ display: 'block', marginBottom: 7 }}>

              Initial deposit amount (KSh)

            </label>

            <input

              type="number"

              min="0.01"

              max="1000000"

              step="0.01"

              value={depositAmount}

              onChange={event => setDepositAmount(event.target.value)}

              required

              style={{

                width: '100%',

                boxSizing: 'border-box',

                padding: 12,

                marginBottom: 14,

                borderRadius: 8

              }}

            />

          </>

        )}


        <button
          type="submit"
          disabled={creating}
          style={{
            padding: '12px 20px',
            border: 0,
            borderRadius: 9,
            background: '#218b79',
            color: 'white',
            fontWeight: 700
          }}
        >
          {creating ? 'Creating...' : 'Create wallet'}
        </button>

        <p style={{ fontSize: 12, opacity: .65 }}>
          Demo wallets start with KSh 10,000. You can create a maximum of 2 REAL wallets. REAL deposits in this development version are simulated and do not collect actual money.
        </p>
      </form>

      {realWallets.length >= 2 && (
        <form
          onSubmit={handleTransfer}
          style={{
            border: '1px solid rgba(128,128,128,.3)',
            borderRadius: 14,
            padding: 18,
            margin: '22px 0'
          }}
        >
          <h3 style={{ marginTop: 0 }}>Transfer between REAL wallets</h3>
          <p style={{ opacity: .7, fontSize: 13 }}>
            Move funds between your own active REAL wallets.
          </p>

          {transferMessage && (
            <p role="status" style={{ color: '#218b79' }}>
              {transferMessage}
            </p>
          )}

          <label style={{ display: 'block', marginBottom: 7 }}>
            From wallet
          </label>
          <select
            value={transferFromId || realWallets[0]?.id || ''}
            onChange={event => {
              setTransferFromId(event.target.value)
              if (event.target.value === transferToId) setTransferToId('')
            }}
            style={{
              width: '100%',
              padding: 12,
              marginBottom: 14,
              borderRadius: 8
            }}
          >
            {realWallets.map(wallet => (
              <option key={wallet.id} value={wallet.id}>
                {wallet.wallet_name} — {money(wallet.balance, wallet.currency)}
              </option>
            ))}
          </select>

          <label style={{ display: 'block', marginBottom: 7 }}>
            To wallet
          </label>
          <select
            value={
              transferToId && transferToId !== (transferFromId || realWallets[0]?.id)
                ? transferToId
                : (realWallets.find(w => w.id !== (transferFromId || realWallets[0]?.id))?.id || '')
            }
            onChange={event => setTransferToId(event.target.value)}
            style={{
              width: '100%',
              padding: 12,
              marginBottom: 14,
              borderRadius: 8
            }}
          >
            {realWallets
              .filter(wallet => wallet.id !== (transferFromId || realWallets[0]?.id))
              .map(wallet => (
                <option key={wallet.id} value={wallet.id}>
                  {wallet.wallet_name} — {money(wallet.balance, wallet.currency)}
                </option>
              ))}
          </select>

          <label style={{ display: 'block', marginBottom: 7 }}>
            Amount (KSh)
          </label>
          <input
            type="number"
            min="0.01"
            max="1000000"
            step="0.01"
            value={transferAmount}
            onChange={event => setTransferAmount(event.target.value)}
            required
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: 12,
              marginBottom: 14,
              borderRadius: 8
            }}
          />

          <button
            type="submit"
            disabled={transferLoading}
            style={{
              padding: '12px 20px',
              border: 0,
              borderRadius: 9,
              background: '#218b79',
              color: 'white',
              fontWeight: 700
            }}
          >
            {transferLoading ? 'Transferring...' : 'Transfer funds'}
          </button>
        </form>
      )}

      {realWallets.length === 1 && (
        <p style={{ opacity: .7 }}>
          Create a second active REAL wallet to enable wallet transfers.
        </p>
      )}

      {selectedWallet && (
        <div>
          <h3>{selectedWallet.wallet_name} — Transactions</h3>
          <p style={{ opacity: .7 }}>
            {selectedWallet.wallet_type.toUpperCase()} wallet ·
            {' '}{money(selectedWallet.balance, selectedWallet.currency)}
          </p>

          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 10,
            margin: '16px 0'
          }}>
            <select
              value={transactionFilter}
              onChange={event => setTransactionFilter(event.target.value)}
              style={{
                width: '100%',
                padding: 11,
                borderRadius: 8
              }}
            >
              <option value="all">All transactions</option>
              <option value="deposit">Deposits</option>
              <option value="withdrawal">Withdrawals</option>
              <option value="transfer_in">Incoming transfers</option>
              <option value="transfer_out">Outgoing transfers</option>
              <option value="economy_allocation">Economy allocations</option>
              <option value="economy_return">Economy returns</option>
              <option value="refund">Refunds</option>
              <option value="adjustment">Adjustments</option>
            </select>

            <input
              type="search"
              value={transactionSearch}
              onChange={event => setTransactionSearch(event.target.value)}
              placeholder="Search description or reference..."
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: 11,
                borderRadius: 8
              }}
            />
          </div>

          {transactions.length === 0 && (
            <p style={{ opacity: .7 }}>No transactions in this wallet yet.</p>
          )}

          {transactions.length > 0 && filteredTransactions.length === 0 && (
            <p style={{ opacity: .7 }}>
              No transactions match your filters.
            </p>
          )}

          {filteredTransactions.map((tx, index) => {
            const incoming = tx.transaction_type === 'transfer_in'
            const outgoing = tx.transaction_type === 'transfer_out'
            const positive = incoming ||
              tx.transaction_type === 'deposit' ||
              tx.transaction_type === 'economy_return' ||
              tx.transaction_type === 'refund'

            return (
              <div
                key={tx.id || index}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 12,
                  padding: '15px 4px',
                  borderBottom: '1px solid rgba(128,128,128,.2)'
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <strong style={{
                    color: incoming ? '#218b79' :
                      outgoing ? '#d58b45' : 'inherit'
                  }}>
                    {transactionLabel(tx.transaction_type)}
                  </strong>

                  <small style={{
                    display: 'block',
                    opacity: .7,
                    marginTop: 5,
                    overflowWrap: 'anywhere'
                  }}>
                    {tx.description || ''}
                  </small>

                  <small style={{
                    display: 'block',
                    opacity: .6,
                    marginTop: 4,
                    overflowWrap: 'anywhere'
                  }}>
                    {tx.created_at || ''}
                  </small>

                  {tx.reference_id && (
                    <small style={{
                      display: 'block',
                      opacity: .55,
                      marginTop: 4,
                      overflowWrap: 'anywhere'
                    }}>
                      Ref: {tx.reference_id}
                    </small>
                  )}

                  {tx.balance_after != null && (
                    <small style={{
                      display: 'block',
                      opacity: .65,
                      marginTop: 4
                    }}>
                      Balance after: {money(
                        tx.balance_after,
                        selectedWallet.currency
                      )}
                    </small>
                  )}
                </div>

                <div style={{
                  textAlign: 'right',
                  flexShrink: 0
                }}>
                  <strong style={{
                    color: positive ? '#218b79' :
                      outgoing ? '#d58b45' : 'inherit'
                  }}>
                    {incoming ? '+' : outgoing ? '−' :
                      positive ? '+' : ''}
                    {money(tx.amount, selectedWallet.currency)}
                  </strong>

                  <small style={{
                    display: 'block',
                    opacity: .65,
                    marginTop: 5
                  }}>
                    {tx.status}
                  </small>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
