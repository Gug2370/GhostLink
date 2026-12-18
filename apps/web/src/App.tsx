import { useCallback, useEffect, useRef, useState } from 'react'
import { io, Socket } from 'socket.io-client'
import './App.css'

const SERVER = window.location.origin
const CHUNK_SIZE = 64 * 1024
const RTC_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
}

type Transfer = {
  id: string
  name: string
  size: number
  direction: 'outgoing' | 'incoming'
  status: string
  progress: number
  detail?: string
  url?: string
}

type SelectedFile = { id: string; file: File }

type IncomingFile = {
  id: string
  name: string
  size: number
  type: string
  received: number
  chunks: BlobPart[]
}

type PeerConnectionEntry = {
  pc: RTCPeerConnection
  channel?: RTCDataChannel
  pendingCandidates: RTCIceCandidateInit[]
  pendingReceipts: Map<string, () => void>
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function App() {
  const socketRef = useRef<Socket | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const peerConnections = useRef<Map<string, PeerConnectionEntry>>(new Map())
  const incomingFiles = useRef<Map<string, IncomingFile>>(new Map())
  const selectedFilesRef = useRef<SelectedFile[]>([])
  const [connection, setConnection] = useState('Connecting...')
  const [roomCode, setRoomCode] = useState('')
  const [joinCode, setJoinCode] = useState('')
  const [roomStatus, setRoomStatus] = useState('No room joined')
  const [peers, setPeers] = useState<string[]>([])
  const [connectedPeers, setConnectedPeers] = useState<string[]>([])
  const [selectedFiles, setSelectedFiles] = useState<SelectedFile[]>([])
  const [transfers, setTransfers] = useState<Transfer[]>([])
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)

  const updateTransfer = useCallback((id: string, patch: Partial<Transfer>) => {
    setTransfers(old => old.map(item => item.id === id ? { ...item, ...patch } : item))
  }, [])

  const closePeer = useCallback((peerId: string) => {
    const entry = peerConnections.current.get(peerId)
    if (entry) {
      entry.channel?.close()
      entry.pc.close()
      peerConnections.current.delete(peerId)
    }
    setConnectedPeers(old => old.filter(id => id !== peerId))
  }, [])

  const closeAllPeers = useCallback(() => {
    for (const peerId of peerConnections.current.keys()) closePeer(peerId)
    peerConnections.current.clear()
    setConnectedPeers([])
  }, [closePeer])

  const receiveDataChannel = useCallback((peerId: string, channel: RTCDataChannel) => {
    const entry = peerConnections.current.get(peerId)
    if (entry) entry.channel = channel
    channel.binaryType = 'arraybuffer'
    channel.bufferedAmountLowThreshold = 512 * 1024
    let activeIncomingId: string | null = null

    channel.onopen = () => {
      setConnectedPeers(old => old.includes(peerId) ? old : [...old, peerId])
    }
    channel.onclose = () => {
      setConnectedPeers(old => old.filter(id => id !== peerId))
    }
    channel.onerror = () => setMessage(`Data connection problem with peer ${peerId.slice(0, 6)}.`)

    channel.onmessage = event => {
      if (typeof event.data === 'string') {
        try {
          const packet = JSON.parse(event.data) as {
            kind: string; id: string; name?: string; size?: number; type?: string
          }
          if (packet.kind === 'file-start' && packet.id && typeof packet.size === 'number') {
            activeIncomingId = packet.id
            incomingFiles.current.set(packet.id, {
              id: packet.id,
              name: packet.name || 'received-file',
              size: packet.size,
              type: packet.type || 'application/octet-stream',
              received: 0,
              chunks: []
            })
            setTransfers(old => [{
              id: `in-${packet.id}`,
              name: packet.name || 'received-file',
              size: packet.size || 0,
              direction: 'incoming',
              status: 'Receiving',
              progress: 0,
              detail: `From ${peerId.slice(0, 8)}`
            }, ...old])
          } else if (packet.kind === 'file-received') {
            const acknowledge = entry?.pendingReceipts.get(packet.id)
            if (acknowledge) {
              entry?.pendingReceipts.delete(packet.id)
              acknowledge()
            }
          } else if (packet.kind === 'file-end') {
            const incoming = incomingFiles.current.get(packet.id)
            if (!incoming) return
            const blob = new Blob(incoming.chunks, { type: incoming.type })
            const url = URL.createObjectURL(blob)
            updateTransfer(`in-${packet.id}`, {
              status: 'Received',
              progress: 100,
              url,
              detail: `From ${peerId.slice(0, 8)}`
            })
            incomingFiles.current.delete(packet.id)
            activeIncomingId = null
            channel.send(JSON.stringify({ kind: 'file-received', id: packet.id }))
            setMessage(`Received ${incoming.name}.`)
          }
        } catch {
          setMessage('Received an unreadable transfer message.')
        }
        return
      }

      const incoming = activeIncomingId ? incomingFiles.current.get(activeIncomingId) : undefined
      if (!incoming) return
      const chunk = event.data as BlobPart
      incoming.chunks.push(chunk)
      incoming.received += chunk instanceof ArrayBuffer ? chunk.byteLength : chunk instanceof Blob ? chunk.size : 0
      updateTransfer(`in-${incoming.id}`, {
        progress: incoming.size ? Math.min(99, Math.round(incoming.received / incoming.size * 100)) : 99
      })
    }
  }, [updateTransfer])

  const ensurePeer = useCallback((peerId: string) => {
    let entry = peerConnections.current.get(peerId)
    if (entry) return entry

    const pc = new RTCPeerConnection(RTC_CONFIG)
    entry = { pc, pendingCandidates: [], pendingReceipts: new Map() }
    peerConnections.current.set(peerId, entry)

    pc.onicecandidate = event => {
      if (event.candidate) {
        socketRef.current?.emit('webrtc:ice-candidate', {
          target: peerId,
          candidate: event.candidate.toJSON()
        })
      }
    }
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed' || pc.connectionState === 'disconnected') {
        setConnectedPeers(old => old.filter(id => id !== peerId))
      }
    }
    pc.ondatachannel = event => receiveDataChannel(peerId, event.channel)

    return entry
  }, [receiveDataChannel])

  const flushCandidates = useCallback(async (entry: PeerConnectionEntry) => {
    const queued = entry.pendingCandidates.splice(0)
    for (const candidate of queued) {
      try { await entry.pc.addIceCandidate(candidate) } catch (error) {
        console.warn('Could not add queued ICE candidate', error)
      }
    }
  }, [])

  const makeOffer = useCallback(async (peerId: string) => {
    const entry = ensurePeer(peerId)
    if (entry.pc.signalingState !== 'stable') return
    const channel = entry.pc.createDataChannel('ghostlink-files', { ordered: true })
    receiveDataChannel(peerId, channel)
    const offer = await entry.pc.createOffer()
    await entry.pc.setLocalDescription(offer)
    socketRef.current?.emit('webrtc:offer', { target: peerId, offer: entry.pc.localDescription })
  }, [ensurePeer, receiveDataChannel])

  useEffect(() => {
    const socket = io(SERVER)
    socketRef.current = socket

    socket.on('connect', () => setConnection('Online'))
    socket.on('disconnect', () => {
      setConnection('Offline')
      closeAllPeers()
    })
    socket.on('peer:joined', ({ peerId }: { peerId: string }) => {
      setPeers(old => old.includes(peerId) ? old : [...old, peerId])
      setMessage('A new peer joined your room.')
      if (socket.id && socket.id < peerId) {
        void makeOffer(peerId).catch(error => {
          console.error(error)
          setMessage('Could not start a peer connection.')
        })
      } else {
        ensurePeer(peerId)
      }
    })
    socket.on('peer:left', ({ peerId }: { peerId: string }) => {
      setPeers(old => old.filter(id => id !== peerId))
      closePeer(peerId)
      setMessage('A peer left the room.')
    })
    socket.on('webrtc:offer', async ({ from, offer }: { from: string; offer: RTCSessionDescriptionInit }) => {
      try {
        const entry = ensurePeer(from)
        await entry.pc.setRemoteDescription(offer)
        await flushCandidates(entry)
        const answer = await entry.pc.createAnswer()
        await entry.pc.setLocalDescription(answer)
        socket.emit('webrtc:answer', { target: from, answer: entry.pc.localDescription })
      } catch (error) {
        console.error('Offer handling failed', error)
        setMessage('Could not establish a peer connection. Please rejoin the room.')
      }
    })
    socket.on('webrtc:answer', async ({ from, answer }: { from: string; answer: RTCSessionDescriptionInit }) => {
      try {
        const entry = peerConnections.current.get(from)
        if (!entry) return
        await entry.pc.setRemoteDescription(answer)
        await flushCandidates(entry)
      } catch (error) {
        console.error('Answer handling failed', error)
      }
    })
    socket.on('webrtc:ice-candidate', async ({ from, candidate }: { from: string; candidate: RTCIceCandidateInit }) => {
      const entry = ensurePeer(from)
      if (!entry.pc.remoteDescription) entry.pendingCandidates.push(candidate)
      else {
        try { await entry.pc.addIceCandidate(candidate) } catch (error) {
          console.warn('Could not add ICE candidate', error)
        }
      }
    })

    return () => {
      socket.removeAllListeners()
      socket.disconnect()
      closeAllPeers()
      socketRef.current = null
    }
  }, [closeAllPeers, closePeer, ensurePeer, flushCandidates, makeOffer])

  function createRoom() {
    const socket = socketRef.current
    if (!socket?.connected) {
      setMessage('Server is not connected.')
      return
    }
    socket.emit('room:create', (result: { success: boolean; roomCode?: string; error?: string }) => {
      if (!result.success || !result.roomCode) {
        setMessage(result.error || 'Could not create room.')
        return
      }
      closeAllPeers()
      setRoomCode(result.roomCode)
      setPeers([])
      setRoomStatus('Hosting room')
      setMessage('Room created successfully. Share the code with your peers.')
    })
  }

  function joinRoom() {
    const socket = socketRef.current
    if (!socket?.connected) {
      setMessage('Server is not connected.')
      return
    }
    if (joinCode.trim().length !== 6) {
      setMessage('Enter the six-character room code.')
      return
    }
    socket.emit('room:join', joinCode, (result: {
      success: boolean; roomCode?: string; peers?: { peerId: string }[]; error?: string
    }) => {
      if (!result.success || !result.roomCode) {
        setMessage(result.error || 'Could not join room.')
        return
      }
      closeAllPeers()
      setRoomCode(result.roomCode)
      const otherPeers = (result.peers || []).map(peer => peer.peerId)
      setPeers(otherPeers)
      setRoomStatus('Joined room')
      setMessage('Joined room. Establishing direct peer connections...')
      for (const peerId of otherPeers) {
        if (socket.id && socket.id < peerId) {
          void makeOffer(peerId).catch(error => {
            console.error(error)
            setMessage('Could not start a peer connection.')
          })
        } else {
          ensurePeer(peerId)
        }
      }
    })
  }

  async function copyCode() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(roomCode)
      } else {
        const textArea = document.createElement('textarea')
        textArea.value = roomCode
        textArea.style.position = 'fixed'
        textArea.style.opacity = '0'
        document.body.appendChild(textArea)
        textArea.select()
        const copied = document.execCommand('copy')
        textArea.remove()
        if (!copied) throw new Error('Copy failed')
      }
      setMessage('Room code copied.')
    } catch {
      setMessage(`Copy unavailable. Room code: ${roomCode}`)
    }
  }

  function leaveRoom() {
    socketRef.current?.emit('room:leave')
    closeAllPeers()
    setRoomCode('')
    setPeers([])
    setRoomStatus('No room joined')
    setMessage('You left the room.')
  }

  function addFiles(files: FileList | null) {
    if (!files?.length) return
    const added = Array.from(files).map(file => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      file
    }))
    setSelectedFiles(old => {
      const next = [...old, ...added]
      selectedFilesRef.current = next
      return next
    })
    setMessage(`${added.length} file${added.length === 1 ? '' : 's'} selected.`)
    if (fileInput.current) fileInput.current.value = ''
  }

  function removeSelected(id: string) {
    setSelectedFiles(old => {
      const next = old.filter(item => item.id !== id)
      selectedFilesRef.current = next
      return next
    })
  }

  async function waitForBuffer(channel: RTCDataChannel) {
    if (channel.bufferedAmount < 1024 * 1024) return
    await new Promise<void>(resolve => {
      const timeout = window.setTimeout(resolve, 1000)
      channel.addEventListener('bufferedamountlow', () => {
        window.clearTimeout(timeout)
        resolve()
      }, { once: true })
    })
  }

  async function sendFileToPeer(file: File, transferId: string, peerId: string, onProgress: (sent: number) => void) {
    const entry = peerConnections.current.get(peerId)
    const channel = entry?.channel
    if (!channel || channel.readyState !== 'open') throw new Error('Peer is not connected')
    channel.send(JSON.stringify({
      kind: 'file-start',
      id: transferId,
      name: file.name,
      size: file.size,
      type: file.type || 'application/octet-stream'
    }))
    let sent = 0
    while (sent < file.size) {
      if (channel.readyState !== 'open') throw new Error('Connection closed')
      await waitForBuffer(channel)
      const chunk = await file.slice(sent, sent + CHUNK_SIZE).arrayBuffer()
      channel.send(chunk)
      sent += chunk.byteLength
      onProgress(sent)
    }
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        entry.pendingReceipts.delete(transferId)
        reject(new Error('Recipient did not confirm the file.'))
      }, 120_000)
      entry.pendingReceipts.set(transferId, () => {
        window.clearTimeout(timeout)
        resolve()
      })
      try {
        channel.send(JSON.stringify({ kind: 'file-end', id: transferId }))
      } catch (error) {
        window.clearTimeout(timeout)
        entry.pendingReceipts.delete(transferId)
        reject(error)
      }
    })
  }

  async function sendFiles() {
    const files = selectedFilesRef.current
    const recipients = connectedPeers
    if (!roomCode) {
      setMessage('Create or join a room before sending files.')
      return
    }
    if (!files.length) {
      setMessage('Select at least one file first.')
      return
    }
    if (!recipients.length) {
      setMessage('No peers are connected yet. Keep the room open until a peer connects.')
      return
    }

    setSending(true)
    for (const selected of files) {
      const transferId = `${Date.now()}-${Math.random().toString(36).slice(2)}`
      const file = selected.file
      setTransfers(old => [{
        id: transferId,
        name: file.name,
        size: file.size,
        direction: 'outgoing',
        status: 'Sending',
        progress: 0,
        detail: `To ${recipients.length} peer${recipients.length === 1 ? '' : 's'}`
      }, ...old])
      const progressByPeer = new Map<string, number>()
      const tasks = recipients.map(peerId => sendFileToPeer(file, transferId, peerId, sent => {
        progressByPeer.set(peerId, sent)
        const total = recipients.reduce((sum, id) => sum + (progressByPeer.get(id) || 0), 0)
        const percent = file.size ? Math.floor(total / (file.size * recipients.length) * 100) : 100
        updateTransfer(transferId, { progress: percent })
      }))
      const results = await Promise.allSettled(tasks)
      const succeeded = results.filter(result => result.status === 'fulfilled').length
      const failed = results.length - succeeded
      updateTransfer(transferId, {
        status: failed === 0 ? 'Sent' : succeeded ? 'Partially sent' : 'Failed',
        progress: succeeded === recipients.length ? 100 : Math.floor(succeeded / recipients.length * 100),
        detail: `${succeeded} sent${failed ? ` · ${failed} failed` : ''}`
      })
    }
    setSelectedFiles([])
    selectedFilesRef.current = []
    setSending(false)
    setMessage('File transfer finished.')
  }

  const activePeerCount = connectedPeers.length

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
          <span>WEBRTC DATA CHANNELS</span>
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
            <button className="primary-button" onClick={createRoom}>CREATE ROOM <span>↗</span></button>
          </div>
          <div className="panel">
            <div className="panel-icon">⌁</div>
            <span className="panel-label">JOIN A ROOM</span>
            <h3>Enter a room code</h3>
            <p>Enter an invitation code to join an existing room.</p>
            <div className="join-form">
              <input
                value={joinCode}
                onChange={event => setJoinCode(event.target.value.toUpperCase().replace(/[^A-F0-9]/g, ''))}
                placeholder="ENTER ROOM CODE"
                maxLength={6}
                aria-label="Room code"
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
              <p>{peers.length} other peer(s) in this room · {activePeerCount} direct connection(s) ready.</p>
            </div>
            <div className="room-actions">
              <button className="copy-button" onClick={copyCode}>COPY CODE</button>
              <button className="copy-button" onClick={leaveRoom}>LEAVE ROOM</button>
            </div>
          </div>
        )}
        {message && <p className="system-message" role="status">{message}</p>}
      </section>

      <section className="workspace">
        <div className="section-heading">
          <div>
            <span className="section-index">02 / TRANSFER</span>
            <h2>Your transfer station</h2>
          </div>
          <span className="transfer-count">{selectedFiles.length + transfers.length} ITEMS</span>
        </div>

        <div
          className="drop-zone"
          onClick={() => fileInput.current?.click()}
          onDragOver={event => event.preventDefault()}
          onDrop={event => {
            event.preventDefault()
            addFiles(event.dataTransfer.files)
          }}
          role="button"
          tabIndex={0}
          onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              fileInput.current?.click()
            }
          }}
        >
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={event => addFiles(event.target.files)}
          />
          <div className="upload-icon">↑</div>
          <h3>Drop files into the network</h3>
          <p>Drag and drop files here or <span>browse your device</span></p>
          <small>DIRECT PEER-TO-PEER TRANSFER</small>
        </div>

        {selectedFiles.length > 0 && (
          <div className="selected-files">
            <div className="selected-heading">
              <strong>{selectedFiles.length} file(s) ready</strong>
              <span>{selectedFiles.reduce((sum, item) => sum + item.file.size, 0) > 0
                ? formatSize(selectedFiles.reduce((sum, item) => sum + item.file.size, 0))
                : 'Empty files'}</span>
            </div>
            {selectedFiles.map(item => (
              <div className="selected-row" key={item.id}>
                <span className="file-name">▤ {item.file.name}</span>
                <span>{formatSize(item.file.size)}</span>
                <button className="remove-file" onClick={() => removeSelected(item.id)} aria-label={`Remove ${item.file.name}`}>REMOVE</button>
              </div>
            ))}
            <button className="send-button" onClick={() => void sendFiles()} disabled={sending || !roomCode || activePeerCount === 0}>
              {sending ? 'SENDING…' : `SEND TO ${activePeerCount} CONNECTED PEER${activePeerCount === 1 ? '' : 'S'}`} <span>↗</span>
            </button>
            {!roomCode && <p className="transfer-hint">Create or join a room before sending.</p>}
            {roomCode && activePeerCount === 0 && <p className="transfer-hint">Waiting for a direct peer connection. Keep this room open.</p>}
          </div>
        )}

        <div className="transfer-list">
          <div className="transfer-header">
            <span>FILE NAME</span><span>SIZE</span><span>STATUS</span>
          </div>
          {transfers.length === 0 ? (
            <div className="empty-state">No transfers yet.</div>
          ) : transfers.map(item => (
            <div className="transfer-row" key={item.id}>
              <span className="file-name">{item.direction === 'incoming' ? '↓ ' : '↑ '}{item.name}</span>
              <span>{formatSize(item.size)}</span>
              <span className={item.status === 'Failed' ? 'failed-status' : 'ready-status'}>
                {item.status} {item.status === 'Sending' || item.status === 'Receiving' ? `${item.progress}%` : ''}
                {item.url && <a className="download-link" href={item.url} download={item.name}>DOWNLOAD</a>}
              </span>
              {(item.status === 'Sending' || item.status === 'Receiving') && (
                <span className="progress-track"><span style={{ width: `${item.progress}%` }} /></span>
              )}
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
          <div className="network-line"><span className="status-dot" /> Other peers: <strong>{peers.length}</strong></div>
          <div className="network-line"><span className="status-dot" /> Direct connections: <strong>{connectedPeers.length}</strong></div>
          {peers.map(peerId => (
            <div className="network-line peer-line" key={peerId}>
              <span className={`status-dot ${connectedPeers.includes(peerId) ? '' : 'offline'}`} />
              Peer {peerId.slice(0, 8)}: <strong>{connectedPeers.includes(peerId) ? 'Connected' : 'Connecting'}</strong>
            </div>
          ))}
        </div>
        <div className="mini-panel">
          <span className="section-index">04 / PROTOCOL</span>
          <h3>Built for direct sharing.</h3>
          <p>Socket.IO handles room signaling. WebRTC data channels carry file chunks directly between connected browsers.</p>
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
