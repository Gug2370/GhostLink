import { useEffect, useRef, useState } from 'react'
import { io, Socket } from 'socket.io-client'
import './App.css'

const SERVER = `http://${window.location.hostname}:4317`

type Transfer = {
  id: number
  name: string
  size: string
}

function App() {
  const socketRef = useRef<Socket | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const [connection, setConnection] = useState('Connecting...')
  const [roomCode, setRoomCode] = useState('')
  const [joinCode, setJoinCode] = useState('')
  const [roomStatus, setRoomStatus] = useState('No room joined')
  const [peers, setPeers] = useState<string[]>([])
  const [transfers, setTransfers] = useState<Transfer[]>([])
  const [message, setMessage] = useState('')

  useEffect(() => {
    const socket = io(SERVER)
    socketRef.current = socket

    socket.on('connect', () => setConnection('Online'))
    socket.on('disconnect', () => setConnection('Offline'))

    socket.on('peer:joined', ({ peerId }: { peerId: string }) => {
      setPeers(old => old.includes(peerId) ? old : [...old, peerId])
      setMessage('A new peer joined your room.')
    })

    socket.on('peer:left', ({ peerId }: { peerId: string }) => {
      setPeers(old => old.filter(id => id !== peerId))
      setMessage('A peer left the room.')
    })

    return () => {
      socket.disconnect()
      socketRef.current = null
    }
  }, [])

  function createRoom() {
    const socket = socketRef.current
    if (!socket?.connected) {
      setMessage('Server is not connected.')
      return
    }

    socket.emit('room:create', (result: {
      success: boolean
      roomCode?: string
      error?: string
    }) => {
      if (!result.success || !result.roomCode) {
        setMessage(result.error || 'Could not create room.')
        return
      }

      setRoomCode(result.roomCode)
      setPeers([])
      setRoomStatus('Hosting room')
      setMessage('Room created successfully.')
    })
  }

  function joinRoom() {
    const socket = socketRef.current
    if (!socket?.connected) {
      setMessage('Server is not connected.')
      return
    }

    socket.emit('room:join', joinCode, (result: {
      success: boolean
      roomCode?: string
      peers?: { peerId: string }[]
      error?: string
    }) => {
      if (!result.success || !result.roomCode) {
        setMessage(result.error || 'Could not join room.')
        return
      }

      setRoomCode(result.roomCode)
      setPeers((result.peers || []).map(peer => peer.peerId))
      setRoomStatus('Joined room')
      setMessage('Successfully joined room.')
    })
  }

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(roomCode)
      setMessage('Room code copied.')
    } catch {
      setMessage('Could not copy code.')
    }
  }

  function leaveRoom() {
    socketRef.current?.emit('room:leave')
    setRoomCode('')
    setPeers([])
    setRoomStatus('No room joined')
    setMessage('You left the room.')
  }

  function addFiles(files: FileList | null) {
    if (!files) return

    const selected = Array.from(files).map((file, index) => ({
      id: Date.now() + index,
      name: file.name,
      size: (file.size / 1024 / 1024).toFixed(2) + ' MB'
    }))

    setTransfers(old => [...selected, ...old])
  }

  return (
    <main className="app">
      <header className="topbar">
        <a className="brand" href="#">
          <span className="brand-icon">G</span>
          <span>GHOST<span className="green">LINK</span></span>
        </a>
        <div className="top-status">
          <span className={`status-dot ${connection === 'Online' ? '' : 'offline'}`} />
          SERVER {connection.toUpperCase()}
        </div>
      </header>

      <section className="hero">
        <div className="eyebrow"><span /> PRIVATE FILE NETWORK</div>
        <h1>Share without<br /><span>boundaries.</span></h1>
        <p className="hero-copy">Connect directly. Share freely. No accounts. No unnecessary uploads.</p>
        <div className="hero-tags">
          <span>PEER TO PEER</span>
          <span>WEBRTC READY</span>
          <span>PRIVATE ROOMS</span>
        </div>
      </section>

      <section className="workspace">
        <div className="section-heading">
          <div>
            <span className="section-index">01 / CONNECTION</span>
            <h2>Establish a connection</h2>
          </div>
          <span className="live-label">● {connection.toUpperCase()}</span>
        </div>

        <div className="connection-grid">
          <div className="panel">
            <div className="panel-icon">＋</div>
            <span className="panel-label">HOST A ROOM</span>
            <h3>Create a new room</h3>
            <p>Generate a real room code and invite someone to connect.</p>
            <button className="primary-button" onClick={createRoom}>
              CREATE ROOM <span>↗</span>
            </button>
          </div>

          <div className="panel">
            <div className="panel-icon">⌁</div>
            <span className="panel-label">JOIN A ROOM</span>
            <h3>Enter a room code</h3>
            <p>Enter an invitation code to join an existing room.</p>
            <div className="join-form">
              <input
                value={joinCode}
                onChange={e => setJoinCode(e.target.value.toUpperCase())}
                placeholder="ENTER ROOM CODE"
                maxLength={6}
              />
              <button onClick={joinRoom}>JOIN ↗</button>
            </div>
          </div>
        </div>

        {roomCode && (
          <div className="room-banner">
            <div>
              <span className="section-index">{roomStatus.toUpperCase()}</span>
              <h3>{roomCode}</h3>
              <p>{peers.length} other peer(s) in this room.</p>
            </div>
            <div className="room-actions">
              <button className="copy-button" onClick={copyCode}>COPY CODE</button>
              <button className="copy-button" onClick={leaveRoom}>LEAVE ROOM</button>
            </div>
          </div>
        )}

        {message && <p className="system-message">{message}</p>}
      </section>

      <section className="workspace">
        <div className="section-heading">
          <div>
            <span className="section-index">02 / TRANSFER</span>
            <h2>Your transfer station</h2>
          </div>
          <span className="transfer-count">{transfers.length} FILES</span>
        </div>

        <div
          className="drop-zone"
          onClick={() => fileInput.current?.click()}
          onDragOver={e => e.preventDefault()}
          onDrop={e => {
            e.preventDefault()
            addFiles(e.dataTransfer.files)
          }}
        >
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={e => addFiles(e.target.files)}
          />
          <div className="upload-icon">↑</div>
          <h3>Drop files into the network</h3>
          <p>Drag and drop files here or <span>browse your device</span></p>
          <small>FILE SELECTION READY — TRANSFER IMPLEMENTATION NEXT</small>
        </div>

        <div className="transfer-list">
          <div className="transfer-header">
            <span>FILE NAME</span><span>SIZE</span><span>STATUS</span>
          </div>
          {transfers.length === 0 ? (
            <div className="empty-state">No files selected.</div>
          ) : transfers.map(file => (
            <div className="transfer-row" key={file.id}>
              <span className="file-name">▤ {file.name}</span>
              <span>{file.size}</span>
              <span className="ready-status">● Selected</span>
            </div>
          ))}
        </div>
      </section>

      <section className="bottom-grid">
        <div className="mini-panel">
          <span className="section-index">03 / NETWORK</span>
          <h3>Connection status</h3>
          <div className="network-line">
            <span className={`status-dot ${connection === 'Online' ? '' : 'offline'}`} />
            Signaling server: <strong>{connection}</strong>
          </div>
          <div className="network-line">
            <span className="status-dot" />
            Other peers: <strong>{peers.length}</strong>
          </div>
        </div>
        <div className="mini-panel">
          <span className="section-index">04 / PROTOCOL</span>
          <h3>Built for direct sharing.</h3>
          <p>Socket.IO handles room signaling. WebRTC will carry files directly between connected browsers.</p>
        </div>
      </section>

      <footer>
        <span>GHOSTLINK <span className="green">///</span> 0.1.0</span>
        <span>YOUR FILES. YOUR CONNECTION.</span>
      </footer>
    </main>
  )
}

export default App
