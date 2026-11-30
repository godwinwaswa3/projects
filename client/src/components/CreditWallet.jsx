
import { useEffect, useState } from 'react'
import {
  redeemCreditCode,
  useCredit
} from '../api/api'

export default function CreditWallet({
  credits,
  loading,
  onRefresh
}) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [messageType, setMessageType] = useState('')

  useEffect(() => {
    if (!message) return

    const timeout = setTimeout(() => {
      setMessage('')
      setMessageType('')
    }, 5000)

    return () => clearTimeout(timeout)
  }, [message, messageType])

  async function handleRedeem(event) {
    event.preventDefault()

    if (!code.trim()) {
      setMessage('Enter a redemption code.')
      setMessageType('error')
      return
    }

    setBusy(true)
    setMessage('')
    setMessageType('')

    try {
      const result = await redeemCreditCode(code.trim())

      setMessage(
        result.message || 'Code redeemed successfully!'
      )

      setMessageType('success')
      setCode('')

      await onRefresh()
    } catch (error) {
      setMessage(error.message || 'Redemption failed.')
      setMessageType('error')
    } finally {
      setBusy(false)
    }
  }

  async function handleUseCredit() {
    if (credits === null || credits < 1) {
      setMessage('You have no credits available.')
      setMessageType('error')
      return
    }

    setBusy(true)
    setMessage('')
    setMessageType('')

    try {
      const result = await useCredit()

      setMessage(
        result.message || 'One credit used successfully.'
      )

      setMessageType('success')

      await onRefresh()
    } catch (error) {
      setMessage(error.message || 'Unable to use credit.')
      setMessageType('error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="wallet-card">
      <div className="wallet-header">
        <div>
          <span className="eyebrow">YOUR WALLET</span>
          <h2>Peanut Credits</h2>
        </div>

        <div className="wallet-symbol">✦</div>
      </div>

      <div className="wallet-balance">
        <span>AVAILABLE BALANCE</span>

        <strong>
          {loading
            ? '...'
            : credits !== null
              ? credits.toLocaleString()
              : '--'}
        </strong>

        <small>Peanut Credits</small>
      </div>

      <button
        className="wallet-refresh"
        onClick={onRefresh}
        disabled={busy || loading}
      >
        ↻ Refresh balance
      </button>

      <div className="wallet-divider" />

      <form
        className="wallet-redeem-form"
        onSubmit={handleRedeem}
      >
        <label htmlFor="credit-code">
          REDEEM A CODE
        </label>

        <input
          id="credit-code"
          value={code}
          onChange={event => setCode(event.target.value)}
          placeholder="Enter your code"
          autoComplete="off"
          disabled={busy}
        />

        <button
          type="submit"
          className="wallet-primary-button"
          disabled={busy || !code.trim()}
        >
          {busy ? 'Processing...' : 'Redeem code'}
        </button>
      </form>

      <div className="wallet-divider" />

      <div className="wallet-use-section">
        <div>
          <strong>Use a credit</strong>
          <p>Spend one credit from your wallet.</p>
        </div>

        <button
          className="wallet-use-button"
          onClick={handleUseCredit}
          disabled={busy || loading || !credits}
        >
          Use 1 credit
        </button>
      </div>

      {message && (
        <div
          className={`wallet-message ${messageType}`}
          role="status"
        >
          {message}
        </div>
      )}
    </section>
  )
}
