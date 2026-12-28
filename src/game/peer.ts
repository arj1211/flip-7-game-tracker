import Peer from 'peerjs'

/**
 * ICE servers for online rooms. PeerJS's default config is STUN-only,
 * which cannot traverse symmetric NATs — guests then time out joining
 * even though the room exists. Adding a public TURN relay (OpenRelay)
 * as a fallback lets the data channel relay when no direct path works.
 * Game traffic is tiny (JSON state), well within free relay quotas.
 */
export const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  {
    urls: 'turn:openrelay.metered.ca:80',
    username: 'openrelayproject',
    credential: 'openrelayproject',
  },
  {
    urls: 'turn:openrelay.metered.ca:443',
    username: 'openrelayproject',
    credential: 'openrelayproject',
  },
  {
    urls: 'turn:openrelay.metered.ca:443?transport=tcp',
    username: 'openrelayproject',
    credential: 'openrelayproject',
  },
  {
    urls: 'turns:openrelay.metered.ca:443?transport=tcp',
    username: 'openrelayproject',
    credential: 'openrelayproject',
  },
]

type PeerConstructor = typeof Peer

/** Single construction path so host and guest always share the ICE config. */
export function createPeer(id?: string, PeerCtor: PeerConstructor = Peer): Peer {
  const config: RTCConfiguration = { iceServers: ICE_SERVERS }
  return id ? new PeerCtor(id, { config }) : new PeerCtor({ config })
}
