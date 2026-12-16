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

    if (peers.length === 0) {
      callback?.({ success: false, error: 'Room not found' })
      return
    }

    if (socket.data.roomCode) {
      await socket.leave(socket.data.roomCode)
    }

    await socket.join(roomCode)
    socket.data.roomCode = roomCode

    callback?.({
      success: true,
      roomCode,
      peerId: socket.id,
      peers: peers.map(peer => ({
        peerId: peer.id
      }))
    })

    socket.to(roomCode).emit('peer:joined', {
      peerId: socket.id
    })

    app.log.info(`${socket.id} joined ${roomCode}`)
  })

  socket.on('webrtc:offer', ({ target, offer }) => {
    if (socket.data.roomCode) {
      io.to(target).emit('webrtc:offer', {
        from: socket.id,
        offer
      })
    }
  })

  socket.on('webrtc:answer', ({ target, answer }) => {
    if (socket.data.roomCode) {
      io.to(target).emit('webrtc:answer', {
        from: socket.id,
        answer
      })
    }
  })

  socket.on('webrtc:ice-candidate', ({ target, candidate }) => {
    if (socket.data.roomCode) {
      io.to(target).emit('webrtc:ice-candidate', {
        from: socket.id,
        candidate
      })
    }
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
