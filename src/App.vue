<script setup>
import { ref, onMounted, onUnmounted, computed, nextTick } from 'vue'
import {
  Film,
  FolderOpen,
  Check,
  Clock,
  Send,
  Users,
  Link2,
  LogOut,
  Play,
  Pause,
  RotateCcw,
  Heart,
  Flame,
  Sparkles,
  ThumbsUp,
  Maximize2,
  Minimize2,
  Video,
  VideoOff,
  Mic,
  MicOff
} from 'lucide-vue-next'

const WS_BASE_URL = import.meta.env.VITE_WS_URL || 'ws://127.0.0.1:8787'

const getHttpBaseUrl = () => {
  return WS_BASE_URL.replace(/^wss:\/\//i, 'https://')
    .replace(/^ws:\/\//i, 'http://')
    .replace(/\/$/, '')
}

// Identité & salle
const userId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const username = ref('Membre_' + Math.floor(100 + Math.random() * 900))
const roomCode = ref('')
const isJoined = ref(false)
const connectionStatus = ref('disconnected')
const copied = ref(false)

// Vidéo locale, mode grand écran & synchronisation
const stageRef = ref(null)
const videoRef = ref(null)
const videoUrl = ref(null)
const videoName = ref('')
const isReady = ref(false)
const isPlaying = ref(false)
const isRemoteAction = ref(false)
const isWideMode = ref(false)

// Caméra et Micro (activables/désactivables séparément) via Cloudflare TURN/STUN
const cameraEnabled = ref(false)
const micEnabled = ref(false)
const mediaError = ref('')
const localCamRef = ref(null)
const remoteVideoRefs = ref({})
const remoteAudioRefs = ref({})
const remotePeers = ref([]) // [{ peerId, user, videoStream, audioStream, camOn, micOn }]

let localVideoStream = null
let localAudioStream = null
let cachedIceServers = [{ urls: 'stun:stun.cloudflare.com:3478' }]
const peerConnections = new Map()

// Affichage de la barre givrée
const showOverlay = ref(true)

// Présence, chat & réactions flottantes
const participants = ref([])
const messages = ref([])
const newMessage = ref('')
const messagesContainer = ref(null)
const floatingReactions = ref([])
let socket = null
let reconnectTimer = null
let manualLeave = false

const reactionOptions = [
  { id: 'heart', label: 'Cœur', icon: Heart, color: '#e11d48' },
  { id: 'flame', label: 'Chaud', icon: Flame, color: '#ea580c' },
  { id: 'sparkles', label: 'Bravo', icon: Sparkles, color: '#0284c7' },
  { id: 'thumb', label: 'Validé', icon: ThumbsUp, color: '#16a34a' }
]

const sendWs = (type, payload) => {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type, payload }))
  }
}

const fetchIceServers = async () => {
  try {
    const res = await fetch(`${getHttpBaseUrl()}/turn-credentials`)
    if (res.ok) {
      const data = await res.json()
      if (Array.isArray(data?.iceServers) && data.iceServers.length > 0) {
        cachedIceServers = data.iceServers
      }
    }
  } catch {
    // Conserver le serveur STUN Cloudflare par défaut
  }
  return cachedIceServers
}

const setRemoteVideoRef = (peerId, el) => {
  if (el) {
    remoteVideoRefs.value[peerId] = el
    const peer = remotePeers.value.find((p) => p.peerId === peerId)
    if (peer && el.srcObject !== peer.videoStream) {
      el.srcObject = peer.videoStream || null
    }
  } else {
    delete remoteVideoRefs.value[peerId]
  }
}

const setRemoteAudioRef = (peerId, el) => {
  if (el) {
    remoteAudioRefs.value[peerId] = el
    const peer = remotePeers.value.find((p) => p.peerId === peerId)
    if (peer && el.srcObject !== peer.audioStream) {
      el.srcObject = peer.audioStream || null
    }
  } else {
    delete remoteAudioRefs.value[peerId]
  }
}

const ensureRemotePeer = (peerId, peerUser) => {
  let peer = remotePeers.value.find((p) => p.peerId === peerId)
  if (!peer) {
    peer = {
      peerId,
      user: peerUser || 'Ami',
      videoStream: null,
      audioStream: null,
      camOn: false,
      micOn: false
    }
    remotePeers.value.push(peer)
  } else if (peerUser) {
    peer.user = peerUser
  }
  return peer
}

const attachRemoteTrack = (peerId, peerUser, track) => {
  const peer = ensureRemotePeer(peerId, peerUser)

  if (track.kind === 'video') {
    const stream = peer.videoStream || new MediaStream()
    if (!stream.getTracks().includes(track)) {
      stream.addTrack(track)
    }
    peer.videoStream = stream
    peer.camOn = true
    nextTick(() => {
      const el = remoteVideoRefs.value[peerId]
      if (el && el.srcObject !== stream) {
        el.srcObject = stream
      }
    })
  } else if (track.kind === 'audio') {
    const stream = peer.audioStream || new MediaStream()
    if (!stream.getTracks().includes(track)) {
      stream.addTrack(track)
    }
    peer.audioStream = stream
    peer.micOn = true
    nextTick(() => {
      const el = remoteAudioRefs.value[peerId]
      if (el && el.srcObject !== stream) {
        el.srcObject = stream
        el.play().catch(() => {})
      }
    })
  }
}

const removeRemotePeer = (peerId) => {
  remotePeers.value = remotePeers.value.filter((p) => p.peerId !== peerId)
  const pc = peerConnections.get(peerId)
  if (pc) {
    pc.close()
    peerConnections.delete(peerId)
  }
}

const getActiveLocalTracks = () => {
  const tracks = []
  if (localVideoStream && cameraEnabled.value) {
    tracks.push(...localVideoStream.getVideoTracks())
  }
  if (localAudioStream && micEnabled.value) {
    tracks.push(...localAudioStream.getAudioTracks())
  }
  return tracks
}

const createPeerConnection = async (peerId, peerUser) => {
  if (peerConnections.has(peerId)) {
    return peerConnections.get(peerId)
  }

  const iceServers = await fetchIceServers()
  const pc = new RTCPeerConnection({ iceServers })

  const localStreamForPeer = new MediaStream()
  getActiveLocalTracks().forEach((track) => {
    localStreamForPeer.addTrack(track)
    pc.addTrack(track, localStreamForPeer)
  })

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      sendWs('rtc-ice', {
        fromId: userId,
        toId: peerId,
        candidate: event.candidate
      })
    }
  }

  pc.ontrack = (event) => {
    if (event.track) {
      attachRemoteTrack(peerId, peerUser, event.track)
    }
  }

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed' || pc.connectionState === 'closed') {
      removeRemotePeer(peerId)
    }
  }

  peerConnections.set(peerId, pc)
  return pc
}

const renegotiateWithAllPeers = async () => {
  const targets = participants.value.filter((p) => p.id && p.id !== userId)
  for (const target of targets) {
    const existingPc = peerConnections.get(target.id)
    if (existingPc) {
      existingPc.close()
      peerConnections.delete(target.id)
    }
    if (cameraEnabled.value || micEnabled.value) {
      const pc = await createPeerConnection(target.id, target.user)
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      sendWs('rtc-offer', {
        fromId: userId,
        fromUser: username.value,
        toId: target.id,
        sdp: pc.localDescription
      })
    } else {
      sendWs('rtc-leave', { fromId: userId })
    }
  }
}

const toggleCamera = async () => {
  mediaError.value = ''

  if (cameraEnabled.value) {
    if (localVideoStream) {
      localVideoStream.getTracks().forEach((t) => t.stop())
      localVideoStream = null
    }
    if (localCamRef.value) {
      localCamRef.value.srcObject = null
    }
    cameraEnabled.value = false
    updatePresence()
    await renegotiateWithAllPeers()
    return
  }

  try {
    localVideoStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: 'user',
        width: { ideal: 320 },
        height: { ideal: 240 }
      },
      audio: false
    })
    cameraEnabled.value = true
    await nextTick()
    if (localCamRef.value) {
      localCamRef.value.srcObject = localVideoStream
    }
    updatePresence()
    await renegotiateWithAllPeers()
  } catch {
    mediaError.value = 'Caméra refusée ou indisponible sur cet appareil.'
    cameraEnabled.value = false
  }
}

const toggleMic = async () => {
  mediaError.value = ''

  if (micEnabled.value) {
    if (localAudioStream) {
      localAudioStream.getTracks().forEach((t) => t.stop())
      localAudioStream = null
    }
    micEnabled.value = false
    updatePresence()
    await renegotiateWithAllPeers()
    return
  }

  try {
    localAudioStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      },
      video: false
    })
    micEnabled.value = true
    updatePresence()
    await renegotiateWithAllPeers()
  } catch {
    mediaError.value = 'Microphone refusé ou indisponible sur cet appareil.'
    micEnabled.value = false
  }
}

const stopAllLocalMedia = () => {
  if (localVideoStream) {
    localVideoStream.getTracks().forEach((t) => t.stop())
    localVideoStream = null
  }
  if (localAudioStream) {
    localAudioStream.getTracks().forEach((t) => t.stop())
    localAudioStream = null
  }
  if (localCamRef.value) {
    localCamRef.value.srcObject = null
  }
  cameraEnabled.value = false
  micEnabled.value = false
  peerConnections.forEach((pc) => pc.close())
  peerConnections.clear()
}

onMounted(() => {
  const params = new URLSearchParams(window.location.search)
  const urlRoom = params.get('room')
  roomCode.value = urlRoom
    ? urlRoom.toUpperCase()
    : Math.random().toString(36).substring(2, 8).toUpperCase()
  document.addEventListener('fullscreenchange', syncFullscreenState)
})

const syncFullscreenState = () => {
  if (!document.fullscreenElement && isWideMode.value) {
    isWideMode.value = false
  }
}

const toggleWideMode = async () => {
  isWideMode.value = !isWideMode.value
  try {
    if (isWideMode.value && stageRef.value?.requestFullscreen) {
      await stageRef.value.requestFullscreen()
    } else if (!isWideMode.value && document.fullscreenElement) {
      await document.exitFullscreen()
    }
  } catch {
    // Fallback CSS sur mobile
  }
  await scrollToBottom()
}

const scrollToBottom = async () => {
  await nextTick()
  if (messagesContainer.value) {
    messagesContainer.value.scrollTop = messagesContainer.value.scrollHeight
  }
}

const handleFileSelect = (event) => {
  const file = event.target.files?.[0]
  if (!file) return
  if (videoUrl.value) URL.revokeObjectURL(videoUrl.value)
  videoUrl.value = URL.createObjectURL(file)
  videoName.value = file.name
  isReady.value = false
  isPlaying.value = false
  showOverlay.value = true
  updatePresence()
}

const toggleReady = () => {
  if (!videoRef.value) return
  videoRef.value.play().then(() => {
    videoRef.value.pause()
  }).catch(() => {})

  isReady.value = !isReady.value
  updatePresence()
}

const handleBarPlaybackClick = () => {
  if (!videoRef.value) return
  if (videoRef.value.paused) {
    showOverlay.value = false
    videoRef.value.play().catch(() => {})
  } else {
    showOverlay.value = true
    videoRef.value.pause()
  }
}

const onVideoPlay = () => {
  showOverlay.value = false
  emitVideoEvent('play')
}

const onVideoPause = () => {
  showOverlay.value = true
  emitVideoEvent('pause')
}

const handleScreenClick = () => {
  if (!videoUrl.value) return
  if (!isPlaying.value) {
    showOverlay.value = true
    return
  }
  showOverlay.value = !showOverlay.value
}

const resyncToCurrent = () => {
  if (!videoRef.value) return
  sendWs('video-sync', {
    action: videoRef.value.paused ? 'pause' : 'play',
    time: videoRef.value.currentTime,
    senderId: userId,
    sender: username.value
  })
}

const spawnFloatingReaction = (reactionId, senderName) => {
  const meta = reactionOptions.find((r) => r.id === reactionId) || reactionOptions[0]
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const leftPercent = 18 + Math.floor(Math.random() * 64)

  floatingReactions.value.push({
    id,
    icon: meta.icon,
    color: meta.color,
    sender: senderName,
    left: leftPercent
  })

  setTimeout(() => {
    floatingReactions.value = floatingReactions.value.filter((item) => item.id !== id)
  }, 2200)
}

const sendReaction = (reactionId) => {
  if (!isJoined.value) return
  spawnFloatingReaction(reactionId, username.value)
  sendWs('reaction', {
    reactionId,
    senderId: userId,
    sender: username.value
  })
}

const handleSocketMessage = async (event) => {
  let msg
  try {
    msg = JSON.parse(event.data)
  } catch {
    return
  }

  const { type, payload } = msg

  if (type === 'presence-sync' && Array.isArray(payload)) {
    participants.value = payload
    return
  }

  if (type === 'video-sync' && payload) {
    if (!videoRef.value || payload.senderId === userId) return
    isRemoteAction.value = true

    if (Math.abs(videoRef.value.currentTime - payload.time) > 0.5) {
      videoRef.value.currentTime = payload.time
    }

    if (payload.action === 'play') {
      videoRef.value.play().catch((err) => console.warn('Lecture automatique bloquée :', err))
      isPlaying.value = true
      showOverlay.value = false
    } else if (payload.action === 'pause') {
      videoRef.value.pause()
      isPlaying.value = false
      showOverlay.value = true
    }

    setTimeout(() => {
      isRemoteAction.value = false
    }, 350)
    return
  }

  if (type === 'chat-msg' && payload) {
    if (payload.senderId === userId) return
    messages.value.push(payload)
    await scrollToBottom()
    return
  }

  if (type === 'reaction' && payload) {
    if (payload.senderId === userId) return
    spawnFloatingReaction(payload.reactionId, payload.sender)
    return
  }

  if (type === 'rtc-offer' && payload) {
    if (payload.toId !== userId || payload.fromId === userId) return
    const oldPc = peerConnections.get(payload.fromId)
    if (oldPc) {
      oldPc.close()
      peerConnections.delete(payload.fromId)
    }
    const existing = remotePeers.value.find((p) => p.peerId === payload.fromId)
    if (existing) {
      existing.videoStream = null
      existing.audioStream = null
      existing.camOn = false
      existing.micOn = false
    }

    const pc = await createPeerConnection(payload.fromId, payload.fromUser)
    await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp))
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    sendWs('rtc-answer', {
      fromId: userId,
      toId: payload.fromId,
      sdp: pc.localDescription
    })
    return
  }

  if (type === 'rtc-answer' && payload) {
    if (payload.toId !== userId || payload.fromId === userId) return
    const pc = peerConnections.get(payload.fromId)
    if (pc) {
      await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp))
    }
    return
  }

  if (type === 'rtc-ice' && payload) {
    if (payload.toId !== userId || payload.fromId === userId) return
    const pc = peerConnections.get(payload.fromId)
    if (pc && payload.candidate) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(payload.candidate))
      } catch {
        // Ignorer les candidats tardifs
      }
    }
    return
  }

  if (type === 'rtc-leave' && payload) {
    if (payload.fromId === userId) return
    removeRemotePeer(payload.fromId)
  }
}

const connectWebSocket = (code) => {
  if (reconnectTimer) clearTimeout(reconnectTimer)
  if (socket) {
    socket.close()
    socket = null
  }

  connectionStatus.value = 'connecting'
  fetchIceServers()

  const wsUrl = `${WS_BASE_URL.replace(/\/$/, '')}/?room=${encodeURIComponent(code)}`
  const ws = new WebSocket(wsUrl)
  socket = ws

  ws.onopen = () => {
    connectionStatus.value = 'connected'
    isJoined.value = true
    updatePresence()
  }

  ws.onmessage = handleSocketMessage

  ws.onclose = () => {
    connectionStatus.value = 'disconnected'
    if (!manualLeave && isJoined.value) {
      reconnectTimer = setTimeout(() => connectWebSocket(code), 2000)
    }
  }

  ws.onerror = () => {
    ws.close()
  }
}

const joinRoom = () => {
  const code = roomCode.value.trim().toUpperCase()
  const cleanName = username.value.trim() || 'Membre'
  username.value = cleanName
  if (!code) return
  roomCode.value = code
  manualLeave = false

  const newUrl = `${window.location.pathname}?room=${code}`
  window.history.pushState({}, '', newUrl)

  connectWebSocket(code)
}

const leaveRoom = async () => {
  manualLeave = true
  if (reconnectTimer) clearTimeout(reconnectTimer)

  sendWs('rtc-leave', { fromId: userId })
  stopAllLocalMedia()
  remotePeers.value = []

  if (isWideMode.value) {
    isWideMode.value = false
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {})
    }
  }

  if (socket) {
    socket.close()
    socket = null
  }

  isJoined.value = false
  connectionStatus.value = 'disconnected'
  isReady.value = false
  isPlaying.value = false
  showOverlay.value = true
  participants.value = []
  messages.value = []
}

const updatePresence = () => {
  sendWs('presence-update', {
    id: userId,
    user: username.value,
    ready: isReady.value,
    hasFile: !!videoUrl.value,
    camOn: cameraEnabled.value,
    micOn: micEnabled.value
  })
}

const emitVideoEvent = (action) => {
  isPlaying.value = action === 'play'

  if (action === 'play') {
    showOverlay.value = false
  } else if (action === 'pause') {
    showOverlay.value = true
  }

  if (isRemoteAction.value || !videoRef.value) return
  sendWs('video-sync', {
    action,
    time: videoRef.value.currentTime,
    senderId: userId,
    sender: username.value
  })
}

const sendMessage = async () => {
  const text = newMessage.value.trim()
  if (!text || !isJoined.value) return

  const msg = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    senderId: userId,
    user: username.value,
    text,
    time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }

  messages.value.push(msg)
  newMessage.value = ''
  await scrollToBottom()
  sendWs('chat-msg', msg)
}

const copyInviteLink = async () => {
  try {
    await navigator.clipboard.writeText(window.location.href)
    copied.value = true
    setTimeout(() => {
      copied.value = false
    }, 2000)
  } catch {
    copied.value = false
  }
}

const allReady = computed(() => {
  return participants.value.length > 0 && participants.value.every((p) => p.ready)
})

const hasAnyMedia = computed(() => {
  return cameraEnabled.value || remotePeers.value.some((p) => p.camOn || p.micOn)
})

onUnmounted(() => {
  manualLeave = true
  if (reconnectTimer) clearTimeout(reconnectTimer)
  document.removeEventListener('fullscreenchange', syncFullscreenState)
  stopAllLocalMedia()
  if (socket) socket.close()
  if (videoUrl.value) URL.revokeObjectURL(videoUrl.value)
})
</script>

<template>
  <div class="glass-shell">
    <header v-if="!isWideMode" class="glass-topbar">
      <div class="brand">
        <span class="brand-badge">
          <Film :size="17" />
        </span>
        <span class="brand-title">CinéSync</span>
      </div>

      <div v-if="isJoined" class="room-controls">
        <span class="room-tag">
          Salle <strong>{{ roomCode }}</strong>
        </span>
        <button type="button" class="frosted-btn small" @click="copyInviteLink">
          <Check v-if="copied" :size="14" />
          <Link2 v-else :size="14" />
          <span>{{ copied ? 'Copié' : 'Partager' }}</span>
        </button>
        <button type="button" class="frosted-btn small icon-only" @click="leaveRoom" title="Quitter">
          <LogOut :size="14" />
        </button>
      </div>
    </header>

    <!-- Écran d'entrée -->
    <main v-if="!isJoined" class="entry-stage">
      <section class="glass-panel entry-card">
        <span class="pill-label">Lecture locale synchronisée</span>
        <h1>Regarder ensemble, sans transfert lourd</h1>
        <p class="description">
          Chaque ami sélectionne le fichier vidéo présent sur son appareil. La lecture et la discussion restent synchronisées en temps réel.
        </p>

        <div class="input-group">
          <label for="pseudo">Pseudo</label>
          <input id="pseudo" v-model="username" type="text" maxlength="24" placeholder="Votre nom" />
        </div>

        <div class="input-group">
          <label for="room">Code de salle</label>
          <input id="room" v-model="roomCode" type="text" maxlength="16" placeholder="EX: A1B2C3" />
        </div>

        <button
          type="button"
          class="primary-glass-btn full"
          :disabled="connectionStatus === 'connecting'"
          @click="joinRoom"
        >
          {{ connectionStatus === 'connecting' ? 'Connexion...' : 'Rejoindre la salle' }}
        </button>
      </section>
    </main>

    <!-- Espace lecteur & discussion -->
    <main
      v-else
      ref="stageRef"
      :class="['main-grid', { 'is-wide': isWideMode }]"
    >
      <section class="glass-panel player-card">
        <div class="action-row">
          <label class="primary-glass-btn file-trigger">
            <FolderOpen :size="15" />
            <span>{{ videoName ? 'Changer le film' : 'Choisir le film' }}</span>
            <input type="file" accept="video/*" @change="handleFileSelect" hidden />
          </label>

          <button
            v-if="videoUrl"
            type="button"
            :class="['frosted-btn', { 'ready-active': isReady }]"
            @click="toggleReady"
          >
            <Check v-if="isReady" :size="15" />
            <span>{{ isReady ? 'Prêt' : 'Je suis prêt' }}</span>
          </button>

          <button
            v-if="videoUrl"
            type="button"
            class="frosted-btn"
            @click="resyncToCurrent"
            title="Resynchroniser la salle"
          >
            <RotateCcw :size="15" />
            <span>Sync</span>
          </button>

          <button
            type="button"
            :class="['frosted-btn', { 'media-active': cameraEnabled }]"
            @click="toggleCamera"
            title="Activer ou désactiver la caméra"
          >
            <Video v-if="cameraEnabled" :size="15" />
            <VideoOff v-else :size="15" />
            <span>{{ cameraEnabled ? 'Caméra on' : 'Caméra' }}</span>
          </button>

          <button
            type="button"
            :class="['frosted-btn', { 'media-active': micEnabled }]"
            @click="toggleMic"
            title="Activer ou désactiver le micro"
          >
            <Mic v-if="micEnabled" :size="15" />
            <MicOff v-else :size="15" />
            <span>{{ micEnabled ? 'Micro on' : 'Micro' }}</span>
          </button>

          <button
            v-if="videoUrl"
            type="button"
            :class="['frosted-btn', { 'wide-active': isWideMode }]"
            @click="toggleWideMode"
            title="Grand écran avec chat"
          >
            <Minimize2 v-if="isWideMode" :size="15" />
            <Maximize2 v-else :size="15" />
            <span>{{ isWideMode ? 'Réduire' : 'Grand écran' }}</span>
          </button>
        </div>

        <p v-if="mediaError" class="media-error">{{ mediaError }}</p>
        <p v-if="videoName && !isWideMode" class="source-caption">Fichier : {{ videoName }}</p>

        <!-- Vignettes caméras & badges micro -->
        <div v-if="hasAnyMedia" class="cam-strip">
          <div v-if="cameraEnabled" class="cam-tile">
            <video ref="localCamRef" autoplay playsinline muted></video>
            <span class="cam-label">{{ username }} (Moi)</span>
          </div>

          <template v-for="peer in remotePeers" :key="peer.peerId">
            <div v-if="peer.camOn" class="cam-tile">
              <video
                :ref="(el) => setRemoteVideoRef(peer.peerId, el)"
                autoplay
                playsinline
                muted
              ></video>
              <span class="cam-label">{{ peer.user }}</span>
            </div>

            <span v-if="peer.micOn" class="mic-badge">
              <Mic :size="13" />
              <span>{{ peer.user }}</span>
            </span>

            <audio
              :ref="(el) => setRemoteAudioRef(peer.peerId, el)"
              autoplay
            ></audio>
          </template>
        </div>

        <div
          class="viewport"
          @click="handleScreenClick"
        >
          <video
            v-if="videoUrl"
            ref="videoRef"
            :src="videoUrl"
            playsinline
            @play="onVideoPlay"
            @pause="onVideoPause"
            @seeked="emitVideoEvent('seek')"
          ></video>

          <div v-else class="viewport-empty">
            <div class="empty-ring">
              <Film :size="24" />
            </div>
            <p>Sélectionnez un fichier vidéo local pour démarrer la séance.</p>
          </div>

          <!-- Réactions flottantes -->
          <div class="floating-layer" aria-hidden="true">
            <div
              v-for="item in floatingReactions"
              :key="item.id"
              class="floating-chip"
              :style="{ left: item.left + '%', color: item.color }"
            >
              <component :is="item.icon" :size="18" />
              <span>{{ item.sender }}</span>
            </div>
          </div>

          <!-- Barre de contrôle givrée unique -->
          <div
            v-if="videoUrl"
            :class="['frosted-overlay', { 'is-hidden': !showOverlay }]"
            @click.stop
          >
            <button type="button" class="overlay-btn" @click="handleBarPlaybackClick">
              <Pause v-if="isPlaying" :size="15" />
              <Play v-else :size="15" />
              <span>{{ isPlaying ? 'Pause' : 'Lecture' }}</span>
            </button>

            <div class="reaction-strip">
              <button
                v-for="r in reactionOptions"
                :key="r.id"
                type="button"
                class="reaction-btn"
                :title="r.label"
                @click="sendReaction(r.id)"
              >
                <component :is="r.icon" :size="15" :style="{ color: r.color }" />
              </button>
            </div>
          </div>
        </div>

        <div v-if="!isWideMode" class="participants-section">
          <div class="participants-header">
            <Users :size="15" />
            <span>Participants ({{ participants.length }})</span>
          </div>

          <div class="participants-wrap">
            <span
              v-for="p in participants"
              :key="p.id || p.user"
              :class="['glass-pill', { 'is-ready': p.ready }]"
            >
              <span>{{ p.user }}</span>
              <Check v-if="p.ready" :size="13" />
              <Clock v-else :size="13" />
            </span>
          </div>

          <p v-if="allReady" class="ready-banner">
            Tout le monde est prêt. Appuyez sur Lecture pour lancer la séance sur tous les écrans.
          </p>
        </div>
      </section>

      <!-- Chat style messagerie en verre clair -->
      <aside class="glass-panel chat-card">
        <div class="chat-top">
          <h2>Discussion</h2>
        </div>

        <div ref="messagesContainer" class="chat-stream">
          <div
            v-for="m in messages"
            :key="m.id"
            :class="['msg-row', m.senderId === userId ? 'outgoing' : 'incoming']"
          >
            <div class="msg-bubble">
              <span v-if="m.senderId !== userId" class="msg-sender">{{ m.user }}</span>
              <p class="msg-body">{{ m.text }}</p>
              <span class="msg-clock">{{ m.time }}</span>
            </div>
          </div>

          <div v-if="messages.length === 0" class="chat-empty">
            Aucun message pour le moment.
          </div>
        </div>

        <form class="chat-form" @submit.prevent="sendMessage">
          <input
            v-model="newMessage"
            type="text"
            placeholder="Écrire un message..."
            autocomplete="off"
          />
          <button type="submit" class="primary-glass-btn send-icon-btn" aria-label="Envoyer">
            <Send :size="15" />
          </button>
        </form>
      </aside>
    </main>
  </div>
</template>

<style scoped>
.glass-shell {
  --glass-bg: rgba(255, 255, 255, 0.66);
  --glass-bg-strong: rgba(255, 255, 255, 0.84);
  --glass-border: rgba(255, 255, 255, 0.9);
  --hairline: rgba(15, 23, 42, 0.09);
  --ink-primary: #0f172a;
  --ink-secondary: #475569;
  --blue-accent: #0284c7;
  --blue-accent-hover: #0369a1;

  min-height: 100vh;
  background-color: #eef5fb;
  color: var(--ink-primary);
  font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  overflow-x: hidden;
}

.glass-topbar,
.glass-panel {
  background: var(--glass-bg);
  backdrop-filter: blur(20px) saturate(140%);
  -webkit-backdrop-filter: blur(20px) saturate(140%);
  border: 1px solid var(--glass-border);
  box-shadow:
    0 12px 28px rgba(15, 23, 42, 0.06),
    inset 0 1px 0 rgba(255, 255, 255, 0.9);
}

.glass-topbar {
  max-width: 1200px;
  width: 100%;
  margin: 0 auto;
  height: 56px;
  padding: 0 16px;
  border-radius: 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
}

.brand-badge {
  width: 32px;
  height: 32px;
  border-radius: 10px;
  background-color: #dbeafe;
  color: var(--blue-accent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.brand-title {
  font-weight: 700;
  font-size: 1rem;
  letter-spacing: -0.02em;
}

.room-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}

.room-tag {
  font-size: 0.82rem;
  color: var(--ink-secondary);
  background: var(--glass-bg-strong);
  border: 1px solid var(--hairline);
  padding: 5px 11px;
  border-radius: 10px;
}

.room-tag strong {
  color: var(--ink-primary);
}

.entry-stage {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px 0;
}

.entry-card {
  width: 100%;
  max-width: 430px;
  padding: 30px;
  border-radius: 24px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.pill-label {
  align-self: flex-start;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--blue-accent-hover);
  background-color: #e0f2fe;
  padding: 5px 11px;
  border-radius: 999px;
}

.entry-card h1 {
  font-size: 1.45rem;
  line-height: 1.25;
  letter-spacing: -0.02em;
}

.description {
  font-size: 0.88rem;
  line-height: 1.55;
  color: var(--ink-secondary);
}

.input-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.input-group label {
  font-size: 0.8rem;
  font-weight: 500;
  color: var(--ink-secondary);
}

input {
  background: rgba(255, 255, 255, 0.78);
  border: 1px solid rgba(15, 23, 42, 0.12);
  border-radius: 12px;
  padding: 10px 13px;
  color: var(--ink-primary);
  font-size: 0.92rem;
  outline: none;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

input:focus {
  background: rgba(255, 255, 255, 0.96);
  border-color: var(--blue-accent);
}

button,
.file-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  border-radius: 12px;
  font-size: 0.85rem;
  font-weight: 600;
  cursor: pointer;
  border: 1px solid transparent;
  transition: transform 0.12s ease, background-color 0.15s ease, border-color 0.15s ease;
}

button:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

button:active:not(:disabled),
.file-trigger:active {
  transform: scale(0.98);
}

.primary-glass-btn {
  background-color: var(--blue-accent);
  color: #ffffff;
  padding: 10px 16px;
}

.primary-glass-btn:hover:not(:disabled) {
  background-color: var(--blue-accent-hover);
}

.frosted-btn {
  background: rgba(255, 255, 255, 0.72);
  color: var(--ink-primary);
  border-color: rgba(255, 255, 255, 0.92);
  padding: 9px 14px;
}

.frosted-btn:hover {
  background: rgba(255, 255, 255, 0.92);
}

.frosted-btn.small {
  padding: 6px 11px;
  font-size: 0.78rem;
  border-radius: 10px;
}

.frosted-btn.icon-only {
  padding: 6px 8px;
}

.frosted-btn.ready-active,
.frosted-btn.media-active {
  background-color: #dcfce7;
  border-color: #86efac;
  color: #15803d;
}

.frosted-btn.wide-active {
  background-color: #e0f2fe;
  border-color: #7dd3fc;
  color: var(--blue-accent-hover);
}

.media-error {
  font-size: 0.78rem;
  color: #b91c1c;
}

.full {
  width: 100%;
  margin-top: 4px;
}

.main-grid {
  max-width: 1200px;
  width: 100%;
  margin: 0 auto;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 365px;
  gap: 16px;
  align-items: start;
}

.player-card {
  padding: 18px;
  border-radius: 22px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.action-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.source-caption {
  font-size: 0.8rem;
  color: var(--ink-secondary);
  word-break: break-all;
}

.cam-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.cam-tile {
  position: relative;
  width: 132px;
  height: 132px;
  border-radius: 12px;
  overflow: hidden;
  background-color: #0f172a;
  border: 1px solid rgba(255, 255, 255, 0.9);
  flex-shrink: 0;
}

.cam-tile video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  transform: scaleX(-1);
}

.cam-label {
  position: absolute;
  top: 5px;
  left: 6px;
  max-width: calc(100% - 12px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 1px 6px;
  border-radius: 6px;
  font-size: 0.62rem;
  font-weight: 500;
  color: rgba(255, 255, 255, 0.88);
  background: rgba(15, 23, 42, 0.38);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  pointer-events: none;
}

.mic-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 999px;
  font-size: 0.74rem;
  font-weight: 600;
  background-color: #dcfce7;
  color: #15803d;
  border: 1px solid #86efac;
}

.viewport {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  border-radius: 18px;
  overflow: hidden;
  background-color: #dbeafe;
  border: 1px solid rgba(255, 255, 255, 0.92);
  display: flex;
  align-items: center;
  justify-content: center;
}

.viewport video {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background-color: #0f172a;
}

.viewport-empty {
  text-align: center;
  padding: 24px;
  max-width: 320px;
  color: var(--ink-secondary);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  font-size: 0.88rem;
}

.empty-ring {
  width: 52px;
  height: 52px;
  border-radius: 16px;
  background: rgba(255, 255, 255, 0.82);
  color: var(--blue-accent);
  display: flex;
  align-items: center;
  justify-content: center;
}

.frosted-overlay {
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: 12px;
  z-index: 3;
  padding: 8px 12px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.72);
  backdrop-filter: blur(16px) saturate(140%);
  -webkit-backdrop-filter: blur(16px) saturate(140%);
  border: 1px solid rgba(255, 255, 255, 0.92);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  opacity: 1;
  transform: translateY(0);
  transition: opacity 0.25s ease, transform 0.25s ease;
}

.frosted-overlay.is-hidden {
  opacity: 0;
  transform: translateY(8px);
  pointer-events: none;
}

.overlay-btn {
  background: rgba(255, 255, 255, 0.88);
  color: var(--ink-primary);
  padding: 6px 12px;
  border-radius: 10px;
  font-size: 0.8rem;
}

.reaction-strip {
  display: flex;
  align-items: center;
  gap: 6px;
}

.reaction-btn {
  width: 32px;
  height: 32px;
  padding: 0;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.82);
  border-color: rgba(255, 255, 255, 0.95);
}

.reaction-btn:hover {
  background-color: #ffffff;
}

.floating-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 2;
  overflow: hidden;
}

.floating-chip {
  position: absolute;
  bottom: 64px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 11px;
  border-radius: 999px;
  font-size: 0.76rem;
  font-weight: 600;
  background: rgba(255, 255, 255, 0.85);
  backdrop-filter: blur(10px);
  border: 1px solid rgba(255, 255, 255, 0.95);
  animation: floatUp 2.2s ease-out forwards;
}

@keyframes floatUp {
  0% {
    opacity: 0;
    transform: translateY(10px) scale(0.92);
  }
  20% {
    opacity: 1;
  }
  100% {
    opacity: 0;
    transform: translateY(-130px) scale(1.04);
  }
}

.participants-section {
  padding-top: 12px;
  border-top: 1px solid var(--hairline);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.participants-header {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--ink-secondary);
}

.participants-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.glass-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 999px;
  font-size: 0.8rem;
  font-weight: 500;
  background: rgba(255, 255, 255, 0.72);
  border: 1px solid rgba(255, 255, 255, 0.92);
  color: var(--ink-secondary);
}

.glass-pill.is-ready {
  background-color: #dcfce7;
  border-color: #86efac;
  color: #15803d;
}

.ready-banner {
  font-size: 0.82rem;
  font-weight: 600;
  color: #15803d;
}

.chat-card {
  height: 560px;
  border-radius: 22px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.chat-top {
  padding: 15px 18px;
  border-bottom: 1px solid var(--hairline);
}

.chat-top h2 {
  font-size: 0.95rem;
  font-weight: 700;
}

.chat-stream {
  flex: 1;
  overflow-y: auto;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.msg-row {
  display: flex;
  width: 100%;
}

.msg-row.outgoing {
  justify-content: flex-end;
}

.msg-row.incoming {
  justify-content: flex-start;
}

.msg-bubble {
  max-width: 82%;
  padding: 9px 13px;
  border-radius: 15px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.msg-row.outgoing .msg-bubble {
  background-color: var(--blue-accent);
  color: #ffffff;
  border-bottom-right-radius: 4px;
}

.msg-row.incoming .msg-bubble {
  background: rgba(255, 255, 255, 0.88);
  color: var(--ink-primary);
  border: 1px solid rgba(255, 255, 255, 0.95);
  border-bottom-left-radius: 4px;
}

.msg-sender {
  font-size: 0.72rem;
  font-weight: 700;
  color: var(--blue-accent-hover);
}

.msg-body {
  font-size: 0.88rem;
  line-height: 1.4;
  word-break: break-word;
}

.msg-clock {
  font-size: 0.68rem;
  align-self: flex-end;
  opacity: 0.75;
}

.chat-empty {
  margin: auto;
  font-size: 0.84rem;
  color: var(--ink-secondary);
}

.chat-form {
  padding: 11px 12px;
  border-top: 1px solid var(--hairline);
  background: rgba(255, 255, 255, 0.52);
  display: flex;
  gap: 8px;
}

.chat-form input {
  flex: 1;
  padding: 9px 12px;
  font-size: 0.88rem;
  min-width: 0;
}

.send-icon-btn {
  padding: 0 13px;
  flex-shrink: 0;
}

.main-grid.is-wide {
  max-width: 100%;
  height: 100vh;
  display: flex;
  flex-direction: row;
  gap: 10px;
  padding: 10px;
  background-color: #eef5fb;
  overflow: hidden;
}

.main-grid.is-wide .player-card {
  flex: 0 0 78%;
  width: 78%;
  height: 100%;
  padding: 12px;
  gap: 8px;
}

.main-grid.is-wide .viewport {
  flex: 1;
  width: 100%;
  height: auto;
  aspect-ratio: auto;
  min-height: 0;
}

.main-grid.is-wide .chat-card {
  flex: 1 1 20%;
  width: 22%;
  height: 100%;
}

@media (max-width: 920px) and (orientation: portrait) {
  .main-grid:not(.is-wide) {
    grid-template-columns: 1fr;
  }

  .chat-card {
    height: 380px;
  }
}

@media (max-height: 540px) and (orientation: landscape) {
  .glass-shell {
    padding: 8px;
    gap: 8px;
  }

  .glass-topbar {
    height: 44px;
    padding: 0 12px;
  }

  .main-grid:not(.is-wide),
  .main-grid.is-wide {
    display: flex;
    flex-direction: row;
    gap: 8px;
    height: calc(100vh - 68px);
    padding: 0;
    max-width: 100%;
  }

  .main-grid.is-wide {
    height: 100vh;
    padding: 6px;
  }

  .main-grid .player-card {
    flex: 0 0 78%;
    width: 78%;
    height: 100%;
    padding: 10px;
    gap: 6px;
  }

  .main-grid .action-row {
    gap: 6px;
  }

  .main-grid .primary-glass-btn,
  .main-grid .frosted-btn {
    padding: 6px 10px;
    font-size: 0.76rem;
  }

  .main-grid .cam-tile {
    width: 92px;
    height: 58px;
  }

  .main-grid .viewport {
    flex: 1;
    aspect-ratio: auto;
    min-height: 0;
  }

  .main-grid .participants-section,
  .main-grid .source-caption {
    display: none;
  }

  .main-grid .chat-card {
    flex: 1 1 20%;
    width: 22%;
    height: 100%;
    border-radius: 16px;
  }

  .main-grid .chat-top {
    padding: 8px 10px;
  }

  .main-grid .chat-top h2 {
    font-size: 0.8rem;
  }

  .main-grid .chat-stream {
    padding: 8px;
    gap: 6px;
  }

  .main-grid .msg-bubble {
    max-width: 92%;
    padding: 6px 9px;
  }

  .main-grid .msg-body {
    font-size: 0.76rem;
  }

  .main-grid .chat-form {
    padding: 6px;
    gap: 4px;
  }

  .main-grid .chat-form input {
    padding: 6px 8px;
    font-size: 0.76rem;
  }

  .main-grid .send-icon-btn {
    padding: 0 8px;
  }
}
</style>