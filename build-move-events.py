from pathlib import Path
import re
import shutil
from datetime import datetime

route_file = Path("src/routes/credits.js")
migration = Path("migrations/006_gameplay_smoothing.sql")

src = route_file.read_text()

marker = "// PROVABLY FAIR: create commitment before player selects ODD/EVEN."

if "router.post('/game/move-events'" in src:
    print("Move-event route already exists. No duplicate added.")
    raise SystemExit(0)

if marker not in src:
    raise SystemExit("Could not locate route insertion point. No files changed.")

merge_start = src.find("router.post('/game/merge-events'")
merge_end = src.find(marker)

if merge_start < 0 or merge_end < 0:
    raise SystemExit("Could not locate merge endpoint.")

merge_block = src[merge_start:merge_end]
pool_match = re.search(r'(\w+)\.getConnection\(\)', merge_block)

if not pool_match:
    raise SystemExit("Could not identify the database connection pool. No files changed.")

pool = pool_match.group(1)

route = f"""
// Record every successful board move for gameplay-driven rate smoothing.
router.post('/game/move-events', async (req, res) => {{
  let conn;

  try {{
    const playerId =
      req.playerId ||
      req.user?.playerId ||
      req.user?.id ||
      req.auth?.playerId ||
      req.player?.id;

    const {{ sessionId, eventId, mergeCount }} = req.body || {{}};

    if (!playerId || !sessionId || !eventId ||
        !Number.isInteger(mergeCount) || mergeCount < 0 || mergeCount > 64) {{
      return res.status(400).json({{
        success: false,
        message: 'Invalid move-event payload'
      }});
    }}

    const uuidPattern =
      /^[0-9a-f]{{8}}-[0-9a-f]{{4}}-[1-8][0-9a-f]{{3}}-[89ab][0-9a-f]{{3}}-[0-9a-f]{{12}}$/i;

    if (!uuidPattern.test(sessionId) || !uuidPattern.test(eventId)) {{
      return res.status(400).json({{
        success: false,
        message: 'Invalid session or event ID'
      }});
    }}

    conn = await {pool}.getConnection();
    await conn.beginTransaction();

    const [games] = await conn.execute(
      `SELECT id, completed_at
         FROM game_sessions
        WHERE id = ? AND player_id = ?
        FOR UPDATE`,
      [sessionId, playerId]
    );

    if (!games.length || games[0].completed_at) {{
      await conn.rollback();
      return res.status(404).json({{
        success: false,
        message: 'Active game session not found'
      }});
    }}

    const [duplicates] = await conn.execute(
      `SELECT event_id, merge_count, period_index
         FROM game_move_events
        WHERE game_session_id = ? AND event_id = ?`,
      [sessionId, eventId]
    );

    if (duplicates.length) {{
      if (Number(duplicates[0].merge_count) !== mergeCount) {{
        await conn.rollback();
        return res.status(409).json({{
          success: false,
          message: 'Move event ID already used with different data'
        }});
      }}

      await conn.commit();
      return res.json({{
        success: true,
        duplicate: true,
        periodIndex: Number(duplicates[0].period_index)
      }});
    }}

    const [economies] = await conn.execute(
      `SELECT id, gas_balance, gas_consumed, started_at,
              last_gas_update, expires_at
         FROM economy_sessions
        WHERE game_session_id = ?
          AND player_id = ?
          AND status = 'active'
          AND interest_mode = 'collatz'
        ORDER BY id DESC
        LIMIT 1
        FOR UPDATE`,
      [sessionId, playerId]
    );

    if (!economies.length) {{
      await conn.rollback();
      return res.status(409).json({{
        success: false,
        message: 'No active Collatz economy session'
      }});
    }}

    const economy = economies[0];

    const [periodRows] = await conn.execute(
      `SELECT COALESCE(MAX(period_index), 0) AS latest_period
         FROM economy_rate_periods
        WHERE session_id = ?`,
      [economy.id]
    );

    const latestPeriod = Number(periodRows[0].latest_period || 0);
    const gasBalance = Number(economy.gas_balance || 0);
    let periodIndex;

    if (gasBalance > 0) {{
      const [elapsedRows] = await conn.execute(
        `SELECT GREATEST(
            0,
            TIMESTAMPDIFF(
              SECOND,
              COALESCE(last_gas_update, started_at),
              LEAST(NOW(6), COALESCE(expires_at, NOW(6)))
            )
         ) AS elapsed_seconds
         FROM economy_sessions
        WHERE id = ?`,
        [economy.id]
      );

      const elapsed = Math.min(
        gasBalance,
        Math.max(0, Number(elapsedRows[0]?.elapsed_seconds || 0))
      );

      const runtime = Number(economy.gas_consumed || 0) + elapsed;
      periodIndex = Math.max(latestPeriod + 1, Math.floor(runtime / 5) + 1);
    }} else {{
      periodIndex = latestPeriod + 1;
    }}

    const [sequenceRows] = await conn.execute(
      `SELECT COALESCE(MAX(move_sequence), 0) + 1 AS next_sequence
         FROM game_move_events
        WHERE game_session_id = ?`,
      [sessionId]
    );

    const moveSequence = Number(sequenceRows[0].next_sequence);

    await conn.execute(
      `INSERT INTO game_move_events (
         game_session_id, event_id, move_sequence,
         merge_count, period_index
       ) VALUES (?, ?, ?, ?, ?)`,
      [sessionId, eventId, moveSequence, mergeCount, periodIndex]
    );

    await conn.commit();

    return res.status(201).json({{
      success: true,
      duplicate: false,
      moveSequence,
      periodIndex
    }});

  }} catch (err) {{
    if (conn) await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {{
      return res.status(409).json({{
        success: false,
        message: 'Duplicate move event'
      }});
    }}
    console.error('Move event recording error:', err);
    return res.status(500).json({{
      success: false,
      message: 'Could not record move event'
    }});
  }} finally {{
    if (conn) conn.release();
  }}
}});

"""

backup = route_file.with_name(
    route_file.name + ".move-events-backup-" +
    datetime.now().strftime("%Y%m%d_%H%M%S")
)
shutil.copy2(route_file, backup)
route_file.write_text(src.replace(marker, route + "\n" + marker, 1))

if not migration.exists():
    migration.write_text("""CREATE TABLE IF NOT EXISTS game_move_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  game_session_id CHAR(36) NOT NULL,
  event_id CHAR(36) NOT NULL,
  move_sequence INT UNSIGNED NOT NULL,
  merge_count INT UNSIGNED NOT NULL DEFAULT 0,
  period_index INT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_move_event (game_session_id, event_id),
  UNIQUE KEY uq_move_sequence (game_session_id, move_sequence),
  KEY idx_move_session_period (game_session_id, period_index),
  CONSTRAINT fk_move_game_session FOREIGN KEY (game_session_id)
    REFERENCES game_sessions(id) ON DELETE CASCADE
) ENGINE=InnoDB;

ALTER TABLE economy_rate_periods
  ADD COLUMN smoothing_factor DECIMAL(8,6) NOT NULL DEFAULT 0.300000,
  ADD COLUMN move_count INT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN merge_efficiency DECIMAL(8,6) NOT NULL DEFAULT 0.000000;

ALTER TABLE provably_fair_periods
  ADD COLUMN smoothing_factor DECIMAL(8,6) NOT NULL DEFAULT 0.300000,
  ADD COLUMN move_count INT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN merge_efficiency DECIMAL(8,6) NOT NULL DEFAULT 0.000000;
""")

print("MOVE-EVENT ROUTE ADDED")
print("Database pool:", pool)
print("Backup:", backup)
print("Migration:", migration)
