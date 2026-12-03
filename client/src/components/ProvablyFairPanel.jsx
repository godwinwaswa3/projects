import React from 'react';

export default function ProvablyFairPanel({
  commitment,
  clientSeed,
  loading,
  error,
  onRefresh
}) {
  const copy = async (value) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
    } catch (e) {
      console.error('Clipboard unavailable:', e);
    }
  };

  return (
    <section className="provably-fair-panel">
      <div className="provably-fair-heading">
        <div>
          <h3>Provably Fair</h3>
          <p>Cryptographically committed game outcomes</p>
        </div>
        <span className={
          loading ? 'pf-status pending' :
          error ? 'pf-status error' :
          commitment ? 'pf-status ready' : 'pf-status pending'
        }>
          {loading ? 'Preparing' : error ? 'Unavailable' :
            commitment ? 'Committed' : 'Not ready'}
        </span>
      </div>

      {error && (
        <div className="pf-error" role="alert">
          {error}
        </div>
      )}

      <div className="pf-field">
        <label>Server seed commitment (SHA-256)</label>
        <div className="pf-value">
          <code>{commitment?.hash || 'Waiting for commitment...'}</code>
          <button
            type="button"
            disabled={!commitment?.hash}
            onClick={() => copy(commitment.hash)}
          >
            Copy
          </button>
        </div>
      </div>

      <div className="pf-field">
        <label>Client seed</label>
        <div className="pf-value">
          <code>{clientSeed || 'Waiting for client seed...'}</code>
          <button
            type="button"
            disabled={!clientSeed}
            onClick={() => copy(clientSeed)}
          >
            Copy
          </button>
        </div>
      </div>

      <div className="pf-explanation">
        The server commits to its secret seed before the game.
        The seed is revealed after settlement so the result can
        be independently verified.
      </div>

      <button
        type="button"
        className="pf-refresh"
        onClick={onRefresh}
        disabled={loading}
      >
        {loading ? 'Preparing...' : 'Refresh commitment'}
      </button>
    </section>
  );
}
