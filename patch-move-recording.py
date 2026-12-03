from pathlib import Path
from datetime import datetime
import shutil

api = Path("client/src/api/api.js")
app = Path("client/src/App.jsx")

a = api.read_text()
b = app.read_text()

# Add API helper.
if "export function recordMoveEvent(" not in a:
    marker = "export function recordMergeEvent("
    pos = a.find(marker)
    if pos < 0:
        raise SystemExit("STOP: Merge API helper not found")

    end = a.find("\n}", pos)
    if end < 0:
        raise SystemExit("STOP: Could not locate end of merge API helper")

    end += 2
    helper = """

export function recordMoveEvent(sessionId, eventId, mergeCount) {
  return apiRequest('/api/credits/game/move-events', {
    method: 'POST',
    body: JSON.stringify({ sessionId, eventId, mergeCount })
  })
}"""
    a = a[:end] + helper + a[end:]

# Add import.
if "recordMoveEvent" not in b:
    marker = "  recordMergeEvent"
    pos = b.find(marker)
    if pos < 0:
        raise SystemExit("STOP: recordMergeEvent import not found")
    end = pos + len(marker)
    b = b[:end] + ",\n  recordMoveEvent" + b[end:]

# Generate one stable move ID per successful move.
if "const moveEvent = {" not in b:
    marker = """      const mergeEvents = result.mergedTiles.map(mergedTile => ({
        eventId: globalThis.crypto.randomUUID(),
        mergedTile
      }))"""
    if marker not in b:
        raise SystemExit("STOP: Merge event creation block not found")
    b = b.replace(marker, marker + """

      const moveEvent = {
        eventId: globalThis.crypto.randomUUID(),
        mergeCount: result.mergedTiles.length
      }""", 1)

# Record the move after saving its matching board state.
if "await recordMoveEvent(" not in b:
    marker = "          // Record actual merges sequentially after the matching board save."
    if marker not in b:
        raise SystemExit("STOP: Merge recording comment not found")
    b = b.replace(marker, """          // Record this successful move, including moves without merges.
          await recordMoveEvent(
            session.sessionId,
            moveEvent.eventId,
            moveEvent.mergeCount
          )

""" + marker, 1)

stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
shutil.copy2(api, f"{api}.move-backup-{stamp}")
shutil.copy2(app, f"{app}.move-backup-{stamp}")

api.write_text(a)
app.write_text(b)

print("PATCH COMPLETE: move-event helper and client recording added.")
print(f"Backups created with suffix: move-backup-{stamp}")
