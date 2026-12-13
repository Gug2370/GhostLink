# Architecture

The Node.js host engine manages rooms, connected devices and transfer coordination.
The CLI and desktop application will use the same engine.
Browser guests join without installing software.

Planned networking:
- LAN connections
- WebRTC data channels
- Authenticated rendezvous and signaling
- STUN/TURN fallback for internet connections
