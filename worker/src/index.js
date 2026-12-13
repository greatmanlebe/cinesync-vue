import { DurableObject } from 'cloudflare:workers'

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
}

export class WatchRoom extends DurableObject {
  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Connexion WebSocket requise', { status: 426 })
    }

    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)

    this.ctx.acceptWebSocket(server)
    server.serializeAttachment({
      id: null,
      user: 'Membre',
      ready: false,
      hasFile: false,
      camOn: false,
      micOn: false
    })

    return new Response(null, { status: 101, webSocket: client })
  }

  broadcast(data, excludeWs = null) {
    const serialized = JSON.stringify(data)
    for (const peer of this.ctx.getWebSockets()) {
      if (peer !== excludeWs && peer.readyState === WebSocket.OPEN) {
        try {
          peer.send(serialized)
        } catch {
          // Ignorer les sockets en cours de fermeture
        }
      }
    }
  }

  broadcastPresence() {
    const list = []
    for (const peer of this.ctx.getWebSockets()) {
      const meta = peer.deserializeAttachment()
      if (meta && meta.id) {
        list.push(meta)
      }
    }
    this.broadcast({ type: 'presence-sync', payload: list })
  }

  webSocketMessage(ws, rawMessage) {
    let msg
    try {
      msg = JSON.parse(rawMessage)
    } catch {
      return
    }

    if (msg.type === 'presence-update' && msg.payload) {
      ws.serializeAttachment(msg.payload)
      this.broadcastPresence()
      return
    }

    this.broadcast(msg, ws)
  }

  webSocketClose(ws) {
    const meta = ws.deserializeAttachment()
    if (meta && meta.id) {
      this.broadcast({ type: 'rtc-leave', payload: { fromId: meta.id } }, ws)
    }
    this.broadcastPresence()
  }

  webSocketError() {
    this.broadcastPresence()
  }
}

async function createCloudflareTurnServers(env) {
  const fallbackServers = [{ urls: 'stun:stun.cloudflare.com:3478' }]

  if (!env.TURN_KEY_ID || !env.TURN_API_TOKEN) {
    return fallbackServers
  }

  const endpoint = `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.TURN_KEY_ID)}/credentials/generate`
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.TURN_API_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ ttl: 86400 })
  })

  if (!res.ok) {
    return fallbackServers
  }

  const data = await res.json()
  if (data?.iceServers) {
    return Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers]
  }

  return fallbackServers
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS })
    }

    if (url.pathname === '/health') {
      return new Response('OK', { status: 200, headers: CORS_HEADERS })
    }

    if (url.pathname === '/turn-credentials') {
      const iceServers = await createCloudflareTurnServers(env)
      return new Response(JSON.stringify({ iceServers }), {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          'Content-Type': 'application/json'
        }
      })
    }

    const room = (url.searchParams.get('room') || 'DEFAULT').trim().toUpperCase()
    const id = env.WATCH_ROOM.idFromName(room)
    const stub = env.WATCH_ROOM.get(id)

    return stub.fetch(request)
  }
}