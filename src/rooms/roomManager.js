// In-memory room store
// Each room holds all state needed for sync decisions

const rooms = new Map()

/**
 * Room shape:
 * {
 *   id: string,
 *   hostId: string,
 *   platform: string,
 *   state: 'lobby' | 'countdown' | 'playing' | 'paused' | 'resync_countdown',
 *   baseTimestamp: number,   // seconds — last known sync start point
 *   startedAt: number|null,  // server epoch ms when play last began
 *   users: [{ id, joinOrder, ready }],
 *   countdownTimer: Timeout|null
 * }
 */

function createRoom(roomId, hostId, platform = 'other') {
  const room = {
    id: roomId,
    hostId,
    platform,
    state: 'lobby',
    baseTimestamp: 0,
    startedAt: null,
    users: [{ id: hostId, joinOrder: 0, ready: false, displayName: '' }],
    countdownTimer: null
  }
  rooms.set(roomId, room)
  return room
}

function getRoom(roomId) {
  return rooms.get(roomId) || null
}

function addUser(roomId, userId) {
  const room = getRoom(roomId)
  if (!room) return null
  if (room.users.find(u => u.id === userId)) return room // already in room

  const joinOrder = room.users.length
  room.users.push({ id: userId, joinOrder, ready: false, displayName: '' })
  return room
}

function removeUser(roomId, userId) {
  const room = getRoom(roomId)
  if (!room) return null

  room.users = room.users.filter(u => u.id !== userId)

  // If room is now empty, clean it up
  if (room.users.length === 0) {
    if (room.countdownTimer) clearTimeout(room.countdownTimer)
    rooms.delete(roomId)
    return null
  }

  // If removed user was host, promote lowest joinOrder remaining
  if (room.hostId === userId) {
    const next = room.users.reduce((min, u) =>
      u.joinOrder < min.joinOrder ? u : min, room.users[0]
    )
    room.hostId = next.id
  }

  return room
}

function setUserReady(roomId, userId, ready) {
  const room = getRoom(roomId)
  if (!room) return null
  const user = room.users.find(u => u.id === userId)
  if (user) user.ready = ready
  return room
}

function setUserDisplayName(roomId, userId, displayName) {
  const room = getRoom(roomId)
  if (!room) return null
  const user = room.users.find(u => u.id === userId)
  if (user && displayName) user.displayName = displayName
  return room
}

function safeUsers(room) {
  return room.users.map(({ id, ready, displayName }) => ({ id, ready, displayName: displayName || '' }))
}

module.exports = { createRoom, getRoom, addUser, removeUser, setUserReady, setUserDisplayName, safeUsers }
