from pathlib import Path
import shutil
from datetime import datetime

ROOT = Path.cwd()
stamp = datetime.now().strftime("%Y%m%d_%H%M%S")

def patch_file(relative, replacements):
    path = ROOT / relative
    if not path.exists():
        raise SystemExit(f"STOP: missing file: {relative}")

    original = path.read_text()
    updated = original

    for old, new, description in replacements:
        count = updated.count(old)
        if count != 1:
            raise SystemExit(
                f"STOP: {relative}: expected one match for "
                f"{description}, found {count}. No changes made to this file."
            )
        updated = updated.replace(old, new, 1)

    if updated != original:
        backup = path.with_name(path.name + ".risk-backup-" + stamp)
        shutil.copy2(path, backup)
        path.write_text(updated)
        print(f"PATCHED {relative}")
        print(f"BACKUP  {backup.name}")
    else:
        print(f"UNCHANGED {relative}")

# 1. Provably fair calculation and proof record.
patch_file("src/services/provably-fair.js", [
    (
        "const MAX_RATE = 12;",
        "const MAX_RATE = 100;",
        "maximum risk constant"
    ),
    (
        """  const nonce = Number(periodIndex);
  const message = [
    fairness.client_seed,
    gameSessionId,
    String(nonce),
    eventDigest
  ].join(':');""",
        """  const nonce = Number(periodIndex);
  const riskPercent = Math.min(
    100,
    Math.max(1, Number(maxRate) || 12)
  );

  const message = [
    fairness.client_seed,
    gameSessionId,
    String(nonce),
    eventDigest,
    String(riskPercent)
  ].join(':');""",
        "proof message and selected risk"
    ),
    (
        """.update(`${fairness.client_seed}:${gameSessionId}:${nonce}:${eventDigest}`)
    .digest('hex');""",
        """.update(`${fairness.client_seed}:${gameSessionId}:${nonce}:${eventDigest}:${riskPercent}`)
    .digest('hex');""",
        "outcome digest and selected risk"
    ),
    (
        """  const cap = Math.min(MAX_RATE, Math.max(0, Number(maxRate) || MAX_RATE));
  const magnitude = events.length
    ? Math.min(cap, 0.5 + 2 * Math.log2(1 + events.length))
    : 0;""",
        """  // The selected risk is the maximum gain/loss percentage
  // for an active five-second period containing game events.
  // At 100% risk, an adverse result can reduce the balance to zero.
  const magnitude = events.length ? riskPercent : 0;""",
        "old event-count rate formula"
    ),
    (
        """       hmac_digest, random_byte, outcome, player_position,
       rate_percent, balance_before, balance_after
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,""",
        """       hmac_digest, random_byte, outcome, player_position,
       risk_percent, rate_percent, balance_before, balance_after
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,""",
        "proof insert columns"
    ),
    (
        """      fairness.server_seed_hash, fairness.client_seed,
      events.length, eventDigest, hmac.toString('hex'),
      randomByte, outcome, position, rate, before, after""",
        """      fairness.server_seed_hash, fairness.client_seed,
      events.length, eventDigest, hmac.toString('hex'),
      randomByte, outcome, position, riskPercent, rate, before, after""",
        "proof insert values"
    )
])

# 2. Backend game start, session restore, and risk validation.
patch_file("src/routes/credits.js", [
    (
        """         e.interest_rate,
         e.compound_seconds,
         e.plot_interval_seconds
       FROM game_sessions g""",
        """         e.interest_rate,
         e.compound_seconds,
         e.plot_interval_seconds,
         e.collatz_max_rate AS risk_percent
       FROM game_sessions g""",
        "existing game session risk selection"
    ),
    (
        """        tradingPosition: existing.trading_position,
        economySessionId: Number(existing.economy_session_id),""",
        """        tradingPosition: existing.trading_position,
        riskPercent: Number(existing.risk_percent || 12),
        economySessionId: Number(existing.economy_session_id),""",
        "existing session response risk"
    ),
    (
        """            plotIntervalSeconds: Number(existing.plot_interval_seconds),
            durationSeconds: Number(existing.duration_seconds || 0)""",
        """            plotIntervalSeconds: Number(existing.plot_interval_seconds),
            durationSeconds: Number(existing.duration_seconds || 0),
            riskPercent: Number(existing.risk_percent || 12)""",
        "existing session config risk"
    ),
    (
        """    // 4. Validate the requested wallet allocation.
    const initialAmount = String(req.body?.initialAmount ?? '').trim();""",
        """    // Validate the selected risk percentage.
    const riskPercent = Number(req.body?.riskPercent ?? 12);

    if (
      !Number.isInteger(riskPercent) ||
      riskPercent < 1 ||
      riskPercent > 100
    ) {
      await conn.rollback();
      return res.status(400).json({
        success: false,
        message: 'Risk must be a whole number between 1 and 100.'
      });
    }

    // 4. Validate the requested wallet allocation.
    const initialAmount = String(req.body?.initialAmount ?? '').trim();""",
        "risk validation"
    ),
    (
        """         0.50000000,
         12.00000000,
         0.30000000,""",
        """         0.50000000,
         ?,
         0.30000000,""",
        "session risk database parameter"
    ),
    (
        """        purchasedGasAmount,
        gasAmount
      ]
    );""",
        """        purchasedGasAmount,
        gasAmount,
        riskPercent
      ]
    );""",
        "session risk parameter binding"
    ),
    (
        """      gameSessionId,
      economySessionId,
      gasPurchased: purchasedGasAmount,""",
        """      gameSessionId,
      economySessionId,
      riskPercent,
      gasPurchased: purchasedGasAmount,""",
        "game start log risk"
    ),
    (
        """      gameSessionId,
      economySessionId,
      gasPurchased: purchasedGasAmount,""",
        """      gameSessionId,
      economySessionId,
      riskPercent,
      gasPurchased: purchasedGasAmount,""",
        "game start response risk"
    ),
    (
        """          plotIntervalSeconds,
          durationSeconds: gasAmount
        }""",
        """          plotIntervalSeconds,
          durationSeconds: gasAmount,
          riskPercent
        }""",
        "new session config risk"
    ),
    (
        """         g.game_over AS gameOver
       FROM game_sessions g""",
        """         g.game_over AS gameOver,
         e.collatz_max_rate AS riskPercent
       FROM game_sessions g""",
        "current session query risk"
    ),
    (
        """        tradingPosition: sessions[0].tradingPosition,
        economySessionId: sessions[0].economySessionId,""",
        """        tradingPosition: sessions[0].tradingPosition,
        riskPercent: Number(sessions[0].riskPercent || 12),
        economySessionId: sessions[0].economySessionId,""",
        "current session response risk"
    )
])

# 3. Frontend API: send risk in both game-start helpers.
api_path = ROOT / "client/src/api/api.js"
if not api_path.exists():
    raise SystemExit("STOP: missing client/src/api/api.js")

api = api_path.read_text()
old_signature = """  commitmentId,
  clientSeed
) {"""
new_signature = """  commitmentId,
  clientSeed,
  riskPercent = 12
) {"""

if api.count(old_signature) != 2:
    raise SystemExit(
        "STOP: expected exactly two game-start API function signatures."
    )

api = api.replace(old_signature, new_signature)

old_body = """      commitmentId,
      clientSeed
    })"""
new_body = """      commitmentId,
      clientSeed,
      riskPercent
    })"""

if api.count(old_body) != 2:
    raise SystemExit(
        "STOP: expected exactly two game-start API request bodies."
    )

api = api.replace(old_body, new_body)
backup = api_path.with_name(api_path.name + ".risk-backup-" + stamp)
shutil.copy2(api_path, backup)
api_path.write_text(api)
print("PATCHED client/src/api/api.js")
print(f"BACKUP  {backup.name}")

# 4. Frontend state, API call, investment submission, and restore.
patch_file("client/src/App.jsx", [
    (
        """  const [tradingPosition, setTradingPosition] = useState('odd')
  const [investmentWalletBalance,""",
        """  const [tradingPosition, setTradingPosition] = useState('odd')
  const [riskPercent, setRiskPercent] = useState(12)
  const [investmentWalletBalance,""",
        "risk state"
    ),
    (
        """const createGameSession = useCallback((initialAmount, walletId, position, commitmentId, clientSeed) => {""",
        """const createGameSession = useCallback((initialAmount, walletId, position, commitmentId, clientSeed, selectedRisk) => {""",
        "game session callback argument"
    ),
    (
        """    initialAmount, walletId, position, commitmentId, clientSeed
  ).then(response => {""",
        """    initialAmount, walletId, position, commitmentId, clientSeed, selectedRisk
  ).then(response => {""",
        "game session API call"
    ),
    (
        """        fairness.commitmentId,
        fairness.clientSeed
      )""",
        """        fairness.commitmentId,
        fairness.clientSeed,
        riskPercent
      )""",
        "investment submission risk"
    ),
    (
        """    setTradingPosition(result.session.tradingPosition || 'odd')

    // Resuming an existing game""",
        """    setTradingPosition(result.session.tradingPosition || 'odd')
    setRiskPercent(Number(result.session.riskPercent || 12))

    // Resuming an existing game""",
        "restore saved risk"
    ),
    (
        """              EVEN — benefit when even transitions dominate
            </label>
          </fieldset>""",
        """              EVEN — benefit when even transitions dominate
            </label>
          </fieldset>

          <div className="risk-control">
            <label htmlFor="investment-risk">
              RISK: <strong>{riskPercent}%</strong>
            </label>
            <input
              id="investment-risk"
              type="range"
              min="1"
              max="100"
              step="1"
              value={riskPercent}
              onChange={event => setRiskPercent(Number(event.target.value))}
              disabled={investmentLoading}
            />
            <p className="account-description">
              Higher risk increases both gains and losses. At 100%, an adverse
              period can wipe out the remaining invested balance.
            </p>
          </div>""",
        "risk slider in investment modal"
    )
])

# 5. Migration to record the selected risk for every proof period.
migration = ROOT / "migrations/005_user_selectable_risk.sql"
if migration.exists():
    raise SystemExit(
        "STOP: migrations/005_user_selectable_risk.sql already exists. "
        "Inspect it before proceeding."
    )

migration.write_text("""ALTER TABLE provably_fair_periods
  ADD COLUMN risk_percent DECIMAL(5,2) NOT NULL DEFAULT 12.00
  AFTER player_position;
""")
print(f"CREATED {migration}")
print("PATCH COMPLETE")
