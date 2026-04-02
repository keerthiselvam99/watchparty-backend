const { createRoom, getRoom, addUser, removeUser, setUserReady, setUserDisplayName, safeUsers } = require('./roomManager')
const { getCurrentTimestamp, getPausedTimestamp, generateStartAt } = require('../sync/timeEngine')
const { canTransition, isHost, sendError } = require('../utils/validate')
const { v4: uuidv4 } = require('uuid')

// clients: Map<userId, WebSocket>
// roomClients: Map<roomId, Set<userId>>
const clients = new Map()
const roomClients = new Map()

function broadcast(roomId, payload, excludeUserId = null) {
  const members = roomClients.get(roomId)
  if (!members) return
  const msg = JSON.stringify(payload)
  for (const uid of members) {
    if (uid === excludeUserId) continue
    const ws = clients.get(uid)
    if (ws && ws.readyState === 1) ws.send(msg)
  }
}

function sendTo(userId, payload) {
  const ws = clients.get(userId)
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(payload))
}

function fullStatePayload(room) {
  return {
    event: 'room:state:update',
    data: {
      state: room.state,
      hostId: room.hostId,
      platform: room.platform,
      timestamp: getCurrentTimestamp(room),
      startAt: room.startedAt,
      serverNow: Date.now(),
      users: safeUsers(room)
    }
  }
}

function schedulePlay(room, startAt, io) {
  const delay = startAt - Date.now()
  if (room.countdownTimer) clearTimeout(room.countdownTimer)

  room.countdownTimer = setTimeout(() => {
    // Validate transition is still valid (room may have been paused during countdown)
    if (!canTransition(room.state, 'playing')) return

    room.state = 'playing'
    room.startedAt = startAt
    room.countdownTimer = null

    broadcast(room.id, {
      event: 'sync:play',
      data: {
        timestamp: room.baseTimestamp,
        startedAt: startAt,
        serverNow: Date.now()
      }
    })
  }, Math.max(0, delay))
}

function handleMessage(ws, userId, rawData) {
  let parsed
  try {
    parsed = JSON.parse(rawData)
  } catch {
    return sendError(ws, 'PARSE_ERROR', 'Invalid JSON')
  }

  const { event, data = {}, meta = {} } = parsed
  const roomId = meta.roomId

  switch (event) {

    // ─── TIME SYNC ────────────────────────────────────────────────
    case 'time:sync': {
      ws.send(JSON.stringify({
        event: 'time:sync',
        data: { clientTime: data.clientTime, serverTime: Date.now() }
      }))
      break
    }

    // ─── CREATE ROOM ──────────────────────────────────────────────
    case 'room:create': {
      const newRoomId = uuidv4().slice(0, 6).toUpperCase()
      const room = createRoom(newRoomId, userId, data.platform)
      if (data.displayName) setUserDisplayName(newRoomId, userId, data.displayName)

      clients.set(userId, ws)
      roomClients.set(newRoomId, new Set([userId]))
      ws.roomId = newRoomId
      ws.userId = userId

      ws.send(JSON.stringify({
        event: 'room:create',
        data: { roomId: newRoomId, hostId: userId },
        meta: { serverNow: Date.now() }
      }))
      break
    }

    // ─── JOIN ROOM ────────────────────────────────────────────────
    case 'room:join': {
      const room = getRoom(data.roomId)
      if (!room) return sendError(ws, 'ROOM_NOT_FOUND', 'Room does not exist')

      addUser(data.roomId, userId)
      if (data.displayName) setUserDisplayName(data.roomId, userId, data.displayName)
      clients.set(userId, ws)

      if (!roomClients.has(data.roomId)) roomClients.set(data.roomId, new Set())
      roomClients.get(data.roomId).add(userId)
      ws.roomId = data.roomId
      ws.userId = userId

      // Send full state to joining user
      sendTo(userId, fullStatePayload(room))

      // Notify others
      broadcast(data.roomId, {
        event: 'room:user:joined',
        data: { userId, users: safeUsers(room) }
      }, userId)
      break
    }

    // ─── READY ────────────────────────────────────────────────────
    case 'user:ready': {
      const room = getRoom(roomId)
      if (!room) return sendError(ws, 'ROOM_NOT_FOUND', '')

      setUserReady(roomId, userId, data.ready)
      broadcast(roomId, {
        event: 'room:ready:update',
        data: { users: safeUsers(room), serverNow: Date.now() }
      })
      break
    }

    // ─── START SYNC (HOST ONLY) ───────────────────────────────────
    case 'sync:start': {
      const room = getRoom(roomId)
      if (!room) return sendError(ws, 'ROOM_NOT_FOUND', '')
      if (!isHost(room, userId)) return sendError(ws, 'NOT_HOST', 'Only host can start sync')
      if (!canTransition(room.state, 'countdown')) {
        return sendError(ws, 'INVALID_STATE', `Cannot start from state: ${room.state}`)
      }

      const timestamp = typeof data.timestamp === 'number' ? data.timestamp : 0
      const bufferMs = typeof data.bufferMs === 'number' ? data.bufferMs : 5000
      const startAt = generateStartAt(bufferMs)

      room.state = 'countdown'
      room.baseTimestamp = timestamp

      broadcast(roomId, {
        event: 'sync:countdown',
        data: { timestamp, startAt, serverNow: Date.now() }
      })

      schedulePlay(room, startAt)
      break
    }

    // ─── PAUSE (HOST ONLY) ────────────────────────────────────────
    case 'sync:pause': {
      const room = getRoom(roomId)
      if (!room) return sendError(ws, 'ROOM_NOT_FOUND', '')
      if (!isHost(room, userId)) return sendError(ws, 'NOT_HOST', '')
      if (!canTransition(room.state, 'paused')) {
        return sendError(ws, 'INVALID_STATE', `Cannot pause from state: ${room.state}`)
      }

      // Derive timestamp before state change
      const pausedAt = getPausedTimestamp(room)
      room.baseTimestamp = pausedAt
      room.state = 'paused'
      room.startedAt = null

      broadcast(roomId, {
        event: 'sync:pause',
        data: { state: 'paused', timestamp: pausedAt, serverNow: Date.now() }
      })
      break
    }

    // ─── RESYNC REQUEST (ANY USER) ────────────────────────────────
    case 'sync:request': {
      const room = getRoom(roomId)
      if (!room) return sendError(ws, 'ROOM_NOT_FOUND', '')
      if (room.state !== 'playing') {
        return sendError(ws, 'INVALID_STATE', `Cannot resync from state: ${room.state}`)
      }

      // Per-user resync — do NOT modify room state or baseTimestamp
      const ts = getCurrentTimestamp(room)
      const startAt = generateStartAt(3000)

      // Only the requester gets the countdown
      sendTo(userId, {
        event: 'sync:countdown',
        data: { timestamp: ts, startAt, serverNow: Date.now(), resync: true }
      })

      // After countdown, send play back to requester only
      const delay = startAt - Date.now()
      setTimeout(() => {
        // Recalculate current timestamp at play time for accuracy
        const currentTs = getCurrentTimestamp(room)
        sendTo(userId, {
          event: 'sync:play',
          data: {
            timestamp: room.baseTimestamp,
            startedAt: room.startedAt,
            serverNow: Date.now(),
            resync: true
          }
        })
      }, Math.max(0, delay))
      break
    }

    // ─── SESSION RESTORE (on app resume) ─────────────────────────
    case 'session:restore': {
      const room = getRoom(data.roomId)
      if (!room) return sendError(ws, 'ROOM_NOT_FOUND', '')

      // Re-register in case socket was replaced
      clients.set(userId, ws)
      if (roomClients.has(data.roomId)) roomClients.get(data.roomId).add(userId)
      ws.roomId = data.roomId
      ws.userId = userId

      sendTo(userId, fullStatePayload(room))
      break
    }

    // ─── CHAT ─────────────────────────────────────────────────────
    case 'chat:send': {
      const room = getRoom(roomId)
      if (!room) return sendError(ws, 'ROOM_NOT_FOUND', '')
      if (!data.message || typeof data.message !== 'string') return
      if (data.message.trim().length === 0 || data.message.length > 500) return

      const chatUser = room.users.find(u => u.id === userId)
      broadcast(roomId, {
        event: 'chat:message',
        data: {
          userId,
          displayName: chatUser?.displayName || '',
          message: data.message.trim(),
          sentAt: Date.now()   // server-stamped, not client
        }
      })
      break
    }

    // ─── REACTIONS ────────────────────────────────────────────────
    case 'reaction:send': {
      const room = getRoom(roomId)
      if (!room) return sendError(ws, 'ROOM_NOT_FOUND', '')

      const ALLOWED_REACTIONS = ['❤️', '😂', '😮', '🔥', '👏', '😢']
      if (!ALLOWED_REACTIONS.includes(data.type)) return

      broadcast(roomId, {
        event: 'reaction:broadcast',
        data: { userId, type: data.type, sentAt: Date.now() }
      })
      break
    }

    default:
      sendError(ws, 'UNKNOWN_EVENT', `Unknown event: ${event}`)
  }
}

function handleDisconnect(ws) {
  const { userId, roomId } = ws
  if (!userId || !roomId) return

  const room = getRoom(roomId)
  const wasHost = room?.hostId === userId

  const updatedRoom = removeUser(roomId, userId)
  clients.delete(userId)
  roomClients.get(roomId)?.delete(userId)

  if (!updatedRoom) return // room was deleted (empty)

  // Notify room of departure
  broadcast(roomId, {
    event: 'room:user:left',
    data: { userId, users: safeUsers(updatedRoom), serverNow: Date.now() }
  })

  // Notify if host changed
  if (wasHost) {
    broadcast(roomId, {
      event: 'host:change',
      data: { newHostId: updatedRoom.hostId, serverNow: Date.now() }
    })
  }
}

module.exports = { handleMessage, handleDisconnect }
