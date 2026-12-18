import Fastify from 'fastify'
import { Server } from 'socket.io'
import { randomBytes } from 'node:crypto'

const app = Fastify({ logger: true })

const io = new Server(app.server, {
  cors: {
    origin: true,
    methods: ['GET', 'POST']
  }
})

const port = Number(process.env.PORT ?? 4317)

function generateRoomCode() {
  return randomBytes(3).toString('hex').toUpperCase()
}

app.get('/health', async () => ({
  name: 'GhostLink',
  status: 'running',
  signaling: 'active'
}))

io.on('connection', socket => {
  app.log.info(`Connected: ${socket.id}`)

  socket.on('room:create', async (callback) => {
    const previousRoom = socket.data.roomCode as string | undefined
    if (previousRoom) {
      await socket.leave(previousRoom)
      socket.to(previousRoom).emit('peer:left', { peerId: socket.id })
      delete socket.data.roomCode
    }

    let roomCode = generateRoomCode()

    while ((await io.in(roomCode).fetchSockets()).length > 0) {
      roomCode = generateRoomCode()
    }

    await socket.join(roomCode)
    socket.data.roomCode = roomCode

    callback?.({
      success: true,
      roomCode,
      peerId: socket.id,
      peers: []
    })

    app.log.info(`Room created: ${roomCode}`)
  })

  socket.on('room:join', async (rawCode, callback) => {
    const roomCode = String(rawCode ?? '').trim().toUpperCase()

    if (!/^[A-F0-9]{6}$/.test(roomCode)) {
      callback?.({ success: false, error: 'Invalid room code' })
      return
    }

    const peers = await io.in(roomCode).fetchSockets()
    const otherPeers = peers.filter(peer => peer.id !== socket.id)

    if (otherPeers.length === 0) {
      callback?.({ success: false, error: 'Room not found' })
      return
    }

    if (socket.data.roomCode) {
      const previousRoom = socket.data.roomCode as string
      await socket.leave(previousRoom)
      socket.to(previousRoom).emit('peer:left', { peerId: socket.id })
    }

    await socket.join(roomCode)
    socket.data.roomCode = roomCode

    callback?.({
      success: true,
      roomCode,
      peerId: socket.id,
      peers: otherPeers.map(peer => ({
        peerId: peer.id
      }))
    })

    socket.to(roomCode).emit('peer:joined', {
      peerId: socket.id
    })

    app.log.info(`${socket.id} joined ${roomCode}`)
  })

  async function relayToRoomPeer(
    event: 'webrtc:offer' | 'webrtc:answer' | 'webrtc:ice-candidate',
    target: unknown,
    payload: Record<string, unknown>
  ) {
    const roomCode = socket.data.roomCode as string | undefined
    if (!roomCode || typeof target !== 'string' || target === socket.id) return

    const roomPeers = await io.in(roomCode).fetchSockets()
    const targetIsInRoom = roomPeers.some(peer => peer.id === target)
    if (!targetIsInRoom) return

    io.to(target).emit(event, { from: socket.id, ...payload })
  }

  socket.on('webrtc:offer', async ({ target, offer }) => {
    await relayToRoomPeer('webrtc:offer', target, { offer })
  })

  socket.on('webrtc:answer', async ({ target, answer }) => {
    await relayToRoomPeer('webrtc:answer', target, { answer })
  })

  socket.on('webrtc:ice-candidate', async ({ target, candidate }) => {
    await relayToRoomPeer('webrtc:ice-candidate', target, { candidate })
  })

  socket.on('room:leave', async () => {
    const roomCode = socket.data.roomCode

    if (roomCode) {
      await socket.leave(roomCode)
      socket.to(roomCode).emit('peer:left', {
        peerId: socket.id
      })
      delete socket.data.roomCode
    }
  })

  socket.on('disconnect', () => {
    const roomCode = socket.data.roomCode

    if (roomCode) {
      socket.to(roomCode).emit('peer:left', {
        peerId: socket.id
      })
    }

    app.log.info(`Disconnected: ${socket.id}`)
  })
})

try {
  await app.listen({ host: '0.0.0.0', port })
  app.log.info(`GhostLink signaling server running on ${port}`)
} catch (error) {
  app.log.error(error)
  process.exit(1)
}
