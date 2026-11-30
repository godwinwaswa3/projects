import { useCallback, useEffect, useState } from 'react'
import { getWallet, getWalletTransactions } from '../api/api'

export default function FinancialWallet() {
  const [wallet, setWallet] = useState(null)
  const [transactions, setTransactions] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')

    try {
      const [walletResponse, transactionResponse] = await Promise.all([
        getWallet(),
        getWalletTransactions(50)
      ])

      const walletData =
        walletResponse.wallet ||
        walletResponse.data?.wallet ||
        walletResponse

      const transactionData =
        transactionResponse.transactions ||
        transactionResponse.data?.transactions ||
        []

      setWallet(walletData)
      setTransactions(Array.isArray(transactionData) ? transactionData : [])
    } catch (err) {
      setError(err.message || 'Unable to load financial wallet.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  const currency = wallet?.currency || 'KES'
  const balance = Number(wallet?.balance || 0)

  return (
    <section style={{
      maxWidth: 850,
      margin: '0 auto',
      padding: '20px',
      color: 'inherit'
    }}>
      <div style={{
        borderRadius: 18,
        padding: 24,
        background: 'linear-gradient(135deg, #172b42, #214b53)',
        color: '#fff',
        marginBottom: 22
      }}>
        <span style={{ opacity: .8, fontSize: 13 }}>
          FINANCIAL ACCOUNT BALANCE
        </span>

        <div style={{
          fontSize: 'clamp(30px, 7vw, 44px)',
          fontWeight: 800,
          margin: '12px 0'
        }}>
          {loading
            ? 'Loading...'
            : `${currency} ${balance.toLocaleString('en-KE', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
              })}`}
        </div>

        <p style={{ margin: 0, opacity: .8 }}>
          Actual wallet funds deposited into your Drissnow account.
        </p>

        <button
          type="button"
          onClick={refresh}
          disabled={loading}
          style={{
            marginTop: 18,
            padding: '10px 18px',
            border: '1px solid rgba(255,255,255,.4)',
            borderRadius: 9,
            background: 'rgba(255,255,255,.12)',
            color: '#fff',
            fontWeight: 700
          }}
        >
          {loading ? 'Refreshing...' : 'Refresh balance'}
        </button>
      </div>

      {error && (
        <p role="alert" style={{ color: '#e66' }}>{error}</p>
      )}

      <div style={{
        border: '1px solid #39445d',
        borderRadius: 14,
        padding: 18,
        marginBottom: 22
      }}>
        <h3 style={{ marginTop: 0 }}>Account funds</h3>
        <p style={{ opacity: .75, lineHeight: 1.6 }}>
          This balance represents your actual financial wallet funds.
          Game investments are allocated from this balance and returned
          through economy settlement.
        </p>
      </div>

      <div>
        <h3>Financial transaction history</h3>

        {loading && <p>Loading transactions...</p>}

        {!loading && transactions.length === 0 && (
          <p style={{ opacity: .7 }}>No financial transactions yet.</p>
        )}

        {transactions.map((transaction, index) => (
          <div
            key={transaction.id || transaction.reference_id || index}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              padding: '14px 4px',
              borderBottom: '1px solid rgba(128,128,128,.25)'
            }}
          >
            <div style={{ minWidth: 0 }}>
              <strong style={{ display: 'block' }}>
                {(transaction.transaction_type || 'transaction')
                  .replaceAll('_', ' ')
                  .toUpperCase()}
              </strong>
              <small style={{ opacity: .65 }}>
                {transaction.description || transaction.created_at || ''}
              </small>
            </div>

            <div style={{ textAlign: 'right', flexShrink: 0 }}>
              <strong>
                {currency} {Number(transaction.amount || 0).toLocaleString(
                  'en-KE',
                  { minimumFractionDigits: 2, maximumFractionDigits: 2 }
                )}
              </strong>
              <small style={{ display: 'block', opacity: .65 }}>
                {transaction.status || 'completed'}
              </small>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
