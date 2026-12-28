import { describe, expect, it, vi } from 'vitest'
import type Peer from 'peerjs'
import { createPeer, ICE_SERVERS } from './peer'

describe('peer ICE configuration', () => {
  it('includes STUN plus TURN/TURNS relay fallbacks', () => {
    const urls = ICE_SERVERS.flatMap((server) =>
      Array.isArray(server.urls) ? server.urls : [server.urls],
    )
    expect(urls.some((url) => url.startsWith('stun:'))).toBe(true)
    expect(urls).toContain('turn:openrelay.metered.ca:80')
    expect(urls).toContain('turn:openrelay.metered.ca:443')
    expect(urls).toContain('turns:openrelay.metered.ca:443?transport=tcp')
    for (const server of ICE_SERVERS) {
      const serverUrls = Array.isArray(server.urls) ? server.urls : [server.urls]
      if (serverUrls.some((url) => url.startsWith('turn'))) {
        expect(server.username).toBeTruthy()
        expect(server.credential).toBeTruthy()
      }
    }
  })

  it('constructs host and guest peers with the same ICE config', () => {
    const ctor = vi.fn(function (this: object) {
      return this
    })
    const MockPeer = ctor as unknown as typeof Peer

    createPeer('flip7-room-abcde', MockPeer) // host path
    createPeer(undefined, MockPeer) // guest path

    expect(ctor).toHaveBeenCalledTimes(2)
    expect(ctor.mock.calls[0]).toEqual([
      'flip7-room-abcde',
      { config: { iceServers: ICE_SERVERS } },
    ])
    expect(ctor.mock.calls[1]).toEqual([{ config: { iceServers: ICE_SERVERS } }])
  })
})
