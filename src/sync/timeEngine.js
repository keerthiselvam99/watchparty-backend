// Time engine — single source of timestamp truth
// All calculations happen here. Never inline these in event handlers.

/**
 * Current playback position in seconds.
 * Only valid when state === 'playing'.
 */
function getCurrentTimestamp(room) {
  if (room.state !== 'playing' || room.startedAt === null) {
    return room.baseTimestamp
  }
  return room.baseTimestamp + (Date.now() - room.startedAt) / 1000
}

/**
 * Snapshot timestamp at the moment of pause.
 * Call this BEFORE changing state to 'paused'.
 */
function getPausedTimestamp(room) {
  if (room.startedAt === null) return room.baseTimestamp
  return room.baseTimestamp + (Date.now() - room.startedAt) / 1000
}

/**
 * Generate a startAt for a countdown.
 * bufferMs gives clients time to prepare (default 5s).
 */
function generateStartAt(bufferMs = 5000) {
  return Date.now() + bufferMs
}

module.exports = { getCurrentTimestamp, getPausedTimestamp, generateStartAt }
