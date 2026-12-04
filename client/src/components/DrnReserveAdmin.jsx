import { useCallback, useEffect, useState } from 'react'

const BASE = '/api/game-explorer'

function drnAdminAuthHeaders(extra = {}) {
  const token = localStorage.getItem('drissnow-auth-token')
  return {
    ...extra,
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  }
}

export default function DrnReserveAdmin() {
  const [walletType, setWalletType] = useState('demo')
  const [drnAmount, setDrnAmount] = useState('')
  const [haircut, setHaircut] = useState('10')
  const [minimumPoolKes, setMinimumPoolKes] = useState('1000')
  const [maxAge, setMaxAge] = useState('60')
  const [network, setNetwork] = useState(null)
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const response = await fetch(
        `${BASE}/network/economy?walletType=${walletType}`,
        { credentials: 'include', headers: drnAdminAuthHeaders() }
      )
      const json = await response.json()
      if (!response.ok || !json.success) {
        throw new Error(json.message || 'Unable to load network reserve.')
      }
      setNetwork(json.network)
    } catch (err) {
      setError(err.message)
    }
  }, [walletType])

  useEffect(() => {
    load()
  }, [load])

  async function submit(path, body, confirmation) {
    if (!window.confirm(confirmation)) return

    setLoading(true)
    setError('')
    setMessage('')

    try {
      const response = await fetch(`${BASE}${path}`, {
        method: 'POST',
        credentials: 'include',
        headers: drnAdminAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(body)
      })
      const json = await response.json()

      if (!response.ok || !json.success) {
        throw new Error(json.message || 'Admin operation failed.')
      }

      setMessage(json.message || 'Operation completed successfully.')
      await load()
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  const reserve = network?.drnHouseReserve

  return (
    <section className="drn-admin-panel">
      <h3>DRN Reserve Administration</h3>
      <p>Manage existing DRN inventory and collateral backing independently for demo and real wallets.</p>

      <label>
        Wallet
        <select value={walletType} onChange={e => setWalletType(e.target.value)}>
          <option value="demo">Demo</option>
          <option value="real">Real</option>
        </select>
      </label>

      <div className="drn-admin-status">
        <div><span>Market KES</span><strong>{network?.poolKes ?? '—'}</strong></div>
        <div><span>Market DRN</span><strong>{network?.poolDrn ?? '—'}</strong></div>
        <div><span>House DRN</span><strong>{reserve?.balanceDrn ?? '—'}</strong></div>
        <div><span>Reserved DRN</span><strong>{reserve?.reservedDrn ?? '—'}</strong></div>
        <div><span>Available DRN</span><strong>{reserve?.availableDrn ?? '—'}</strong></div>
        <div><span>Backing</span><strong>{reserve?.backingEnabled ? 'Enabled' : 'Disabled'}</strong></div>
      </div>

      <div className="drn-admin-action">
        <h4>Fund market pool — initial DRN seed</h4>
        <p>Seed the demo market at the confirmed rate of 50 DRN per KES.</p>
        <div className="drn-admin-status">
          <div><span>KES contribution</span><strong>KES 5,000</strong></div>
          <div><span>DRN to mint</span><strong>250,000 DRN</strong></div>
          <div><span>Exchange rate</span><strong>50 DRN / KES</strong></div>
        </div>
        <button
          type="button"
          disabled={loading || walletType !== 'demo'}
          onClick={() => submit(
            '/admin/network/pool/fund',
            {
              walletType: 'demo',
              kesAmount: '5000.00',
              drnAmount: '250000.00000000',
              description: 'Initial demo DRN market seed at 50 DRN per KES'
            },
            'CONFIRM DEMO FUNDING: Debit KES 5,000 from the demo house treasury and mint 250,000 DRN into the demo market pool. The real pool will not be changed.'
          )}
        >
          {loading ? 'Processing…' : 'Fund demo pool — KES 5,000'}
        </button>
        {walletType !== 'demo' && (
          <p>Select Demo to perform the confirmed initial seed.</p>
        )}
      </div>

      <div className="drn-admin-action">
        <h4>Allocate existing pool DRN</h4>
        <label>
          DRN amount
          <input
            type="number"
            min="0.00000001"
            step="0.00000001"
            value={drnAmount}
            onChange={e => setDrnAmount(e.target.value)}
            placeholder="Amount to transfer"
          />
        </label>
        <button
          type="button"
          disabled={loading || !drnAmount || Number(drnAmount) <= 0}
          onClick={() => submit(
            '/admin/network/pool/allocate-house',
            {
              walletType,
              drnAmount,
              requestId: crypto.randomUUID(),
              description: `Admin allocation to ${walletType} DRN house reserve`
            },
            `Transfer ${drnAmount} DRN from the ${walletType} market pool to the house reserve? This does not mint DRN.`
          )}
        >
          {loading ? 'Processing…' : 'Allocate DRN'}
        </button>
      </div>

      <div className="drn-admin-action">
        <h4>Collateral backing settings</h4>
        <label>
          Haircut percentage (1–50%)
          <input type="number" min="1" max="50" value={haircut}
            onChange={e => setHaircut(e.target.value)} />
        </label>
        <label>
          Minimum market KES liquidity
          <input type="number" min="0.01" step="0.01" value={minimumPoolKes}
            onChange={e => setMinimumPoolKes(e.target.value)} />
        </label>
        <label>
          Maximum price age in seconds (10–3600)
          <input type="number" min="10" max="3600" value={maxAge}
            onChange={e => setMaxAge(e.target.value)} />
        </label>

        <button
          type="button"
          disabled={loading}
          onClick={() => submit(
            '/admin/network/drn-backing',
            {
              walletType,
              enabled: true,
              haircutPercent: Number(haircut),
              minimumPoolKes: Number(minimumPoolKes),
              maxPriceAgeSeconds: Number(maxAge)
            },
            `Enable DRN collateral backing for the ${walletType} wallet? The server will reject this if reserve, pool or price requirements are not met.`
          )}
        >
          Enable DRN backing
        </button>

        <button
          type="button"
          disabled={loading}
          className="drn-admin-disable"
          onClick={() => submit(
            '/admin/network/drn-backing',
            { walletType, enabled: false },
            `Disable new DRN collateral reservations for ${walletType}? Existing reservations will remain tracked.`
          )}
        >
          Disable new backing
        </button>
      </div>

      {message && <p className="drn-admin-success">{message}</p>}
      {error && <p className="drn-admin-error">{error}</p>}

      <button type="button" onClick={load} disabled={loading}>
        Refresh reserve status
      </button>
    </section>
  )
}
