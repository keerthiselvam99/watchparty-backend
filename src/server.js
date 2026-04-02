const http = require('http')
const { WebSocketServer } = require('ws')
const { handleMessage, handleDisconnect } = require('./rooms/roomEvents')
const admin = require('firebase-admin')
const path = require('path')
const fs = require('fs')

const PORT = process.env.PORT || 3000

// Initialize Firebase Admin — load service account if available
// In production, use FIREBASE_SERVICE_ACCOUNT env var (JSON string)
const serviceAccountEnv = process.env.FIREBASE_SERVICE_ACCOUNT
const serviceAccountPath = path.join(__dirname, '..', 'serviceAccount.json')

if (serviceAccountEnv) {
  admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(serviceAccountEnv))
  })
  console.log('[firebase] Initialized from env var')
} else if (fs.existsSync(serviceAccountPath)) {
  admin.initializeApp({
    credential: admin.credential.cert(require(serviceAccountPath))
  })
  console.log('[firebase] Initialized from serviceAccount.json')
} else {
  console.warn('[firebase] No credentials found — token verification disabled (dev mode)')
}

// HTTP server for health checks + WS upgrade
const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ status: 'ok' }))
    return
  }
  res.writeHead(200, { 'Content-Type': 'text/plain' })
  res.end('WatchParty Backend')
})

const wss = new WebSocketServer({ server })

wss.on('connection', async (ws, req) => {
  const url = new URL(req.url, `http://localhost`)
  const userId = url.searchParams.get('userId')
  const token = url.searchParams.get('token')

  if (!userId) {
    ws.close(4001, 'Missing userId')
    return
  }

  // Verify Firebase token if available and Firebase is initialized
  if (token && admin.apps.length > 0) {
    try {
      const decoded = await admin.auth().verifyIdToken(token)
      ws.user = {
        uid: decoded.uid,
        name: decoded.name || 'Anonymous',
        picture: decoded.picture || ''
      }
      if (decoded.uid !== userId) {
        console.warn(`[auth] userId mismatch: query=${userId} token=${decoded.uid}`)
        ws.close(4003, 'userId mismatch')
        return
      }
      console.log(`[connect] verified userId=${userId} name=${ws.user.name}`)
    } catch (err) {
      console.warn(`[auth] Invalid token for userId=${userId}: ${err.message}`)
      ws.close(4002, 'Invalid token')
      return
    }
  } else {
    ws.user = { uid: userId, name: 'User', picture: '' }
    console.log(`[connect] userId=${userId} (unverified)`)
  }

  ws.userId = userId
  ws.roomId = null

  ws.on('message', (data) => {
    try {
      handleMessage(ws, userId, data.toString())
    } catch (err) {
      console.error(`[error] userId=${userId}`, err.message)
    }
  })

  ws.on('close', () => {
    console.log(`[disconnect] userId=${userId}`)
    handleDisconnect(ws)
  })

  ws.on('error', (err) => {
    console.error(`[ws error] userId=${userId}`, err.message)
  })
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[server] Running on port ${PORT}`)
})
