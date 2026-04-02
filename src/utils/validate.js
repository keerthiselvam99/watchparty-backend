// State machine enforcement — all transition checks live here.
// If it's not in VALID_TRANSITIONS, the server rejects it.

const VALID_TRANSITIONS = {
  lobby:            ['countdown'],
  countdown:        ['playing'],
  playing:          ['paused', 'resync_countdown'],
  paused:           ['countdown'],
  resync_countdown: ['playing']
}

function canTransition(currentState, nextState) {
  return VALID_TRANSITIONS[currentState]?.includes(nextState) ?? false
}

function isHost(room, userId) {
  return room.hostId === userId
}

// Standardized error sender
function sendError(ws, code, message) {
  ws.send(JSON.stringify({
    event: 'error',
    data: { code, message },
    meta: { serverNow: Date.now() }
  }))
}

module.exports = { canTransition, isHost, sendError }
