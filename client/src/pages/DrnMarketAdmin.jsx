import React, { useCallback, useEffect, useState } from 'react';

const API = '/api/game-explorer/admin/network/market';

const initialConfig = {
  normalBandPercent: 2,
  correctionBandPercent: 5,
  emergencyBandPercent: 10,
  maxAdjustmentPercent: 1,
  maxSellPerCycle: 1000,
  maxBurnPerCycle: 1000,
  maxBuybackKesPerCycle: 100,
  intervalMs: 5000
};

function makeRef(prefix) {
  return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
}

export default function DrnMarketAdmin() {
  const [status, setStatus] = useState(null);
  const [config, setConfig] = useState(initialConfig);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [backingAmount, setBackingAmount] = useState('5000');
  const [targetPrice, setTargetPrice] = useState('0.017677368538');
  const [interventionAmount, setInterventionAmount] = useState('2000');

  const request = useCallback(async (path, options = {}) => {
    const token = localStorage.getItem('drissnow-auth-token');
    const response = await fetch(`${API}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {})
      }
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.success === false) {
      throw new Error(data.message || `Request failed (${response.status})`);
    }
    return data;
  }, []);

  const refresh = useCallback(async () => {
    try {
      const data = await request('/status');
      setStatus(data);
      if (data.config) {
        setConfig({
          normalBandPercent: data.config.normal_band_percent,
          correctionBandPercent: data.config.correction_band_percent,
          emergencyBandPercent: data.config.emergency_band_percent,
          maxAdjustmentPercent: data.config.max_adjustment_percent,
          maxSellPerCycle: data.config.max_sell_per_cycle,
          maxBurnPerCycle: data.config.max_burn_per_cycle,
          maxBuybackKesPerCycle: data.config.max_buyback_kes_per_cycle,
          intervalMs: data.config.interval_ms
        });
      }
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, [request]);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 2000);
    return () => clearInterval(timer);
  }, [refresh]);

  async function perform(action, successMessage) {
    setLoading(true);
    setError('');
    setMessage('');
    try {
      await action();
      setMessage(successMessage);
      await refresh();
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  const post = (path, body) => request(path, {
    method: 'POST',
    body: JSON.stringify(body)
  });

  const updateConfig = key => value =>
    setConfig(old => ({ ...old, [key]: value }));

  const money = value =>
    Number(value || 0).toLocaleString('en-KE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });

  const tokenAmount = value =>
    Number(value || 0).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 8
    });

  const field = (label, key, step = 'any') => (
    <label className="drn-field">
      <span>{label}</span>
      <input
        type="number"
        min="0"
        step={step}
        value={config[key] ?? ''}
        onChange={e => updateConfig(key)(e.target.value)}
      />
    </label>
  );

  const card = (label, value, sub) => (
    <div className="drn-card" key={label}>
      <span>{label}</span>
      <strong>{value}</strong>
      {sub && <small>{sub}</small>}
    </div>
  );

  const enabled = Number(status?.config?.enabled) === 1;
  const marketPrice = Number(status?.market?.market_price || 0);
  const target = Number(status?.config?.target_price_kes_per_drn || 0);
  const deviation = target > 0
    ? ((marketPrice - target) / target) * 100
    : null;

  const absDeviation = deviation === null ? null : Math.abs(deviation);
  const normalBand = Number(status?.config?.normal_band_percent || 2);
  const correctionBand = Number(status?.config?.correction_band_percent || 5);
  const emergencyBand = Number(status?.config?.emergency_band_percent || 10);

  const marketBand = absDeviation === null ? 'UNAVAILABLE'
    : absDeviation >= emergencyBand ? 'EMERGENCY'
    : absDeviation >= correctionBand ? 'CORRECTION'
    : absDeviation >= normalBand ? 'WATCH'
    : 'NORMAL';

  const lastTick = status?.config?.last_tick_at
    ? new Date(String(status.config.last_tick_at).replace(' ', 'T'))
    : null;

  const tickAgeSeconds = lastTick && !Number.isNaN(lastTick.getTime())
    ? Math.max(0, Math.floor((Date.now() - lastTick.getTime()) / 1000))
    : null;

  const stats = status?.tradeStats || [];
  const countEvents = (type, eventStatus = 'applied') =>
    Number(stats.find(x =>
      x.event_type === type && x.status === eventStatus
    )?.total || 0);

  const recentTrades = status?.recentTrades || [];
  const bandColor = marketBand === 'EMERGENCY' ? '#ef4444'
    : marketBand === 'CORRECTION' ? '#f59e0b'
    : marketBand === 'WATCH' ? '#eab308'
    : marketBand === 'NORMAL' ? '#22c55e' : '#9ca3af';

  return (
    <main className="drn-market-page">
      <style>{`
        .drn-market-page{max-width:1100px;margin:0 auto;padding:22px;color:var(--text-primary,#f4f4f5)}
        .drn-market-page h1{font-size:24px;margin:0 0 6px}
        .drn-muted{color:var(--text-secondary,#9ca3af);font-size:13px}
        .drn-status{display:flex;align-items:center;gap:10px;margin:16px 0}
        .drn-pill{border-radius:20px;padding:6px 12px;font-size:12px;font-weight:700;background:#343434}
        .drn-pill.on{background:#14532d;color:#bbf7d0}
        .drn-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin:16px 0 24px}
        .drn-card,.drn-panel{background:var(--surface-secondary,#202124);border:1px solid var(--border-color,#34363a);border-radius:12px;padding:15px}
        .drn-card span,.drn-field span{display:block;font-size:12px;color:var(--text-secondary,#aaa);margin-bottom:8px}
        .drn-card strong{display:block;font-size:20px;overflow-wrap:anywhere}
        .drn-card small{display:block;color:var(--text-secondary,#999);margin-top:5px}
        .drn-panel{margin:16px 0}
        .drn-panel h2{font-size:17px;margin:0 0 14px}
        .drn-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}
        .drn-field input{width:100%;box-sizing:border-box;padding:11px;border-radius:8px;border:1px solid var(--border-color,#555);background:var(--surface-primary,#171717);color:inherit}
        .drn-actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:14px}
        .drn-actions button{padding:11px 16px;border:0;border-radius:8px;background:#2563eb;color:white;font-weight:700}
        .drn-actions button.secondary{background:#444}
        .drn-actions button.danger{background:#991b1b}
        .drn-actions button:disabled{opacity:.5}
        .drn-notice{padding:12px;border-radius:8px;margin:12px 0;background:#164e32;color:#dcfce7}
        .drn-error{padding:12px;border-radius:8px;margin:12px 0;background:#7f1d1d;color:#fee2e2}
        .drn-warning{padding:12px;border-radius:8px;background:#713f12;color:#fef3c7;font-size:13px;line-height:1.5}
        @media(max-width:600px){.drn-market-page{padding:14px}.drn-card strong{font-size:17px}}
      `}</style>

      <h1>DRN / KES Market Engine</h1>
      <div className="drn-muted">Demo market controller · Automatic refresh every 5 seconds</div>

      <div className="drn-status">
        <span className={`drn-pill ${enabled ? 'on' : ''}`}>
          {enabled ? 'ENGINE RUNNING' : 'ENGINE PAUSED'}
        </span>
        <span className="drn-muted">Real market remains disabled</span>
      </div>

      {message && <div className="drn-notice">{message}</div>}
      {error && <div className="drn-error">{error}</div>}

      <section className="drn-panel">
        <h2>Live market monitor</h2>
        <div className="drn-muted">
          Database-backed controller telemetry · Refreshes every 2 seconds
        </div>

        <div className="drn-grid">
          {card('Current AMM price', marketPrice ? marketPrice.toFixed(12) : '—', 'KES per DRN')}
          {card('Target price', target ? target.toFixed(12) : '—', 'KES per DRN')}
          {card('Price deviation', deviation === null ? '—' : `${deviation >= 0 ? '+' : ''}${deviation.toFixed(4)}%`, 'From target')}
          {card('Market band', marketBand, `${normalBand}% / ${correctionBand}% / ${emergencyBand}% thresholds`)}
          {card('Applied buybacks', countEvents('market_buyback'), 'Successful controller buybacks')}
          {card('Applied sales', countEvents('market_sale'), 'Successful controller sales')}
          {card('Skipped / blocked', stats.filter(x => ['skipped','blocked'].includes(x.status)).reduce((sum,x) => sum + Number(x.total || 0), 0), 'Controller events')}
          {card('Failed events', stats.reduce((sum,x) => sum + (x.status === 'failed' ? Number(x.total || 0) : 0), 0), 'Requires investigation')}
        </div>

        <div className="drn-status">
          <span className={`drn-pill ${enabled ? 'on' : ''}`}>
            {enabled ? 'DEMO ENGINE ON' : 'DEMO ENGINE PAUSED'}
          </span>
          <span className="drn-pill" style={{ background: bandColor, color: '#111827' }}>
            {marketBand} BAND
          </span>
          <span className="drn-muted">
            Last tick: {tickAgeSeconds === null ? 'Not recorded' : `${tickAgeSeconds}s ago`}
          </span>
          <span className="drn-muted">Real engine: OFF</span>
        </div>

        <div className="drn-grid">
          {card('Intervention KES available', `KSh ${money(status?.intervention?.available)}`, `Total: KSh ${money(status?.intervention?.balance)}`)}
          {card('Fresh DRN available', tokenAmount(status?.inventory?.available), `Total: ${tokenAmount(status?.inventory?.balance)}`)}
          {card('Recovered DRN', tokenAmount(status?.recovered?.balance), `Available: ${tokenAmount(status?.recovered?.available)}`)}
          {card('Backing KES reserved', `KSh ${money(status?.backing?.reserved_balance)}`, `Total: KSh ${money(status?.backing?.balance)}`)}
          {card('AMM KES reserve', `KSh ${money(status?.market?.kes_reserve)}`)}
          {card('AMM DRN reserve', tokenAmount(status?.market?.drn_reserve))}
        </div>

        <h2 style={{ marginTop: 22 }}>Recent controller activity</h2>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--text-secondary,#aaa)' }}>
                <th style={{ padding: 9 }}>Time</th>
                <th style={{ padding: 9 }}>Event</th>
                <th style={{ padding: 9 }}>Status</th>
                <th style={{ padding: 9 }}>Price</th>
                <th style={{ padding: 9 }}>Deviation</th>
                <th style={{ padding: 9 }}>KES</th>
                <th style={{ padding: 9 }}>DRN</th>
              </tr>
            </thead>
            <tbody>
              {recentTrades.length ? recentTrades.map((trade, index) => (
                <tr key={`${trade.event_type}-${trade.created_at}-${index}`}
                    style={{ borderTop: '1px solid var(--border-color,#34363a)' }}>
                  <td style={{ padding: 9, whiteSpace: 'nowrap' }}>
                    {trade.created_at ? new Date(String(trade.created_at).replace(' ', 'T')).toLocaleTimeString() : '—'}
                  </td>
                  <td style={{ padding: 9 }}>{String(trade.event_type || '').replaceAll('_', ' ')}</td>
                  <td style={{ padding: 9 }}>{trade.status}</td>
                  <td style={{ padding: 9 }}>{Number(trade.market_price || 0).toFixed(10)}</td>
                  <td style={{ padding: 9 }}>
                    {trade.price_deviation_percent == null ? '—' : `${Number(trade.price_deviation_percent).toFixed(3)}%`}
                  </td>
                  <td style={{ padding: 9 }}>{trade.amount_kes == null ? '—' : money(trade.amount_kes)}</td>
                  <td style={{ padding: 9 }}>{trade.amount_drn == null ? '—' : tokenAmount(trade.amount_drn)}</td>
                </tr>
              )) : (
                <tr><td colSpan="7" style={{ padding: 12, color: 'var(--text-secondary,#aaa)' }}>
                  No controller activity returned yet.
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <div className="drn-grid">
        {card('AMM spot price', target ? marketPrice.toFixed(12) : 'Unavailable', 'KES per DRN')}
        {card('Target price', target ? target.toFixed(12) : 'Not initialized', 'KES per DRN')}
        {card('Price deviation', deviation === null ? '—' : `${deviation.toFixed(3)}%`)}
        {card('AMM KES reserve', `KSh ${money(status?.market?.kes_reserve)}`)}
        {card('AMM DRN reserve', tokenAmount(status?.market?.drn_reserve))}
        {card('Backing KES', `KSh ${money(status?.backing?.balance)}`, `Reserved: KSh ${money(status?.backing?.reserved_balance)}`)}
        {card('Intervention KES', `KSh ${money(status?.intervention?.balance)}`, `Reserved: KSh ${money(status?.intervention?.reserved_balance)}`)}
        {card('Fresh DRN inventory', tokenAmount(status?.inventory?.balance), `Reserved: ${tokenAmount(status?.inventory?.reserved_balance)}`)}
      </div>

      <section className="drn-panel">
        <h2>1. Initialize backed demo supply</h2>
        <div className="drn-warning">
          Initialization transfers KES from the unreserved demo house treasury
          and issues fresh DRN against that backing. Do this only once for the
          initial allocation. It does not rewrite legacy balances.
        </div>
        <div className="drn-fields" style={{ marginTop: 14 }}>
          <label className="drn-field">
            <span>Backing allocation (KES)</span>
            <input type="number" min="1" step="0.01" value={backingAmount}
              onChange={e => setBackingAmount(e.target.value)} />
          </label>
          <label className="drn-field">
            <span>Target price (KES per DRN)</span>
            <input type="number" min="0.000000000001" step="any"
              value={targetPrice} onChange={e => setTargetPrice(e.target.value)} />
          </label>
        </div>
        <div className="drn-actions">
          <button disabled={loading || !!status?.config?.target_price_kes_per_drn}
            onClick={() => perform(
              () => post('/initialize', {
                walletType: 'demo',
                kesAmount: backingAmount,
                targetPrice,
                referenceId: makeRef('initial')
              }),
              'Fresh demo DRN issuance initialized.'
            )}>
            Initialize demo backing and DRN
          </button>
        </div>
      </section>

      <section className="drn-panel">
        <h2>2. Fund market intervention</h2>
        <div className="drn-muted">
          This KES is separate from the backing wallet and is used only for
          below-target AMM buybacks.
        </div>
        <div className="drn-fields" style={{ marginTop: 14 }}>
          <label className="drn-field">
            <span>Intervention funding (KES)</span>
            <input type="number" min="1" step="0.01"
              value={interventionAmount}
              onChange={e => setInterventionAmount(e.target.value)} />
          </label>
        </div>
        <div className="drn-actions">
          <button disabled={loading}
            onClick={() => perform(
              () => post('/intervention/fund', {
                amount: interventionAmount,
                referenceId: makeRef('intervention')
              }),
              'Intervention wallet funded.'
            )}>
            Fund intervention wallet
          </button>
        </div>
      </section>

      <section className="drn-panel">
        <h2>3. Controller limits</h2>
        <div className="drn-muted">
          Configure while paused. A zero sell, burn, or buyback limit disables
          that action.
        </div>
        <div className="drn-fields" style={{ marginTop: 14 }}>
          {field('Normal band (%)', 'normalBandPercent', '0.1')}
          {field('Correction band (%)', 'correctionBandPercent', '0.1')}
          {field('Emergency stop band (%)', 'emergencyBandPercent', '0.1')}
          {field('Maximum pool adjustment per tick (%)', 'maxAdjustmentPercent', '0.01')}
          {field('Maximum DRN sale per tick', 'maxSellPerCycle', '0.00000001')}
          {field('Maximum DRN burn per tick', 'maxBurnPerCycle', '0.00000001')}
          {field('Maximum buyback KES per tick', 'maxBuybackKesPerCycle', '0.01')}
          {field('Worker interval (milliseconds)', 'intervalMs', '1000')}
        </div>
        <div className="drn-actions">
          <button className="secondary" disabled={loading || enabled}
            onClick={() => perform(
              () => post('/configure', config),
              'Controller limits saved.'
            )}>
            Save controller limits
          </button>
          <button className="secondary" disabled={loading} onClick={refresh}>
            Refresh status
          </button>
        </div>
      </section>

      <section className="drn-panel">
        <h2>4. Engine control</h2>
        <div className="drn-warning">
          Enabling allows automatic AMM trades. Keep the engine paused until
          backing, intervention funds, inventory, target price and limits have
          been checked.
        </div>
        <div className="drn-actions">
          <button disabled={loading || enabled || !target}
            onClick={() => perform(
              () => post('/enable', { enabled: true }),
              'Demo market engine enabled.'
            )}>
            Enable demo engine
          </button>
          <button className="danger" disabled={loading || !enabled}
            onClick={() => perform(
              () => post('/enable', { enabled: false }),
              'Demo market engine paused.'
            )}>
            Pause engine
          </button>
        </div>
      </section>
    </main>
  );
}
