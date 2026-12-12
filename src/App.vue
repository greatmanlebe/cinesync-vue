<script setup>
import { ref, onMounted, onUnmounted, computed, nextTick } from 'vue'
import { supabase } from './api/supabase'
import {
  Film,
  FolderOpen,
  Check,
  Clock,
  Copy,
  Send,
  Users,
  Link2,
  LogOut
} from 'lucide-vue-next'

// Identité & salle
const userId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const username = ref('Membre_' + Math.floor(100 + Math.random() * 900))
const roomCode = ref('')
const isJoined = ref(false)
const copied = ref(false)

// Vidéo & synchronisation
const videoRef = ref(null)
const videoUrl = ref(null)
const videoName = ref('')
const isReady = ref(false)
const isRemoteAction = ref(false)

// Présence & chat
const participants = ref([])
const messages = ref([])
const newMessage = ref('')
const messagesContainer = ref(null)
let channel = null

onMounted(() => {
  const params = new URLSearchParams(window.location.search)
  const urlRoom = params.get('room')
  roomCode.value = urlRoom
    ? urlRoom.toUpperCase()
    : Math.random().toString(36).substring(2, 8).toUpperCase()
})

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

const joinRoom = () => {
  const code = roomCode.value.trim().toUpperCase()
  const cleanName = username.value.trim() || 'Membre'
  username.value = cleanName
  if (!code) return
  roomCode.value = code

  const newUrl = `${window.location.pathname}?room=${code}`
  window.history.pushState({}, '', newUrl)

  if (channel) {
    supabase.removeChannel(channel)
  }

  channel = supabase.channel(`watchparty:${code}`, {
    config: { presence: { key: userId } }
  })

  channel.on('broadcast', { event: 'video-sync' }, ({ payload }) => {
    if (!videoRef.value) return
    isRemoteAction.value = true

    if (Math.abs(videoRef.value.currentTime - payload.time) > 0.5) {
      videoRef.value.currentTime = payload.time
    }

    if (payload.action === 'play') {
      videoRef.value.play().catch((err) => console.warn('Lecture automatique bloquée :', err))
    } else if (payload.action === 'pause') {
      videoRef.value.pause()
    }

    setTimeout(() => {
      isRemoteAction.value = false
    }, 350)
  })

  channel.on('broadcast', { event: 'chat-msg' }, ({ payload }) => {
    if (payload.senderId === userId) return
    messages.value.push(payload)
    scrollToBottom()
  })

  channel.on('presence', { event: 'sync' }, () => {
    const state = channel.presenceState()
    const list = []
    for (const key in state) {
      const entry = state[key]?.[0]
      if (entry) list.push(entry)
    }
    participants.value = list
  })

  channel.subscribe(async (status) => {
    if (status === 'SUBSCRIBED') {
      isJoined.value = true
      await updatePresence()
    }
  })
}

const leaveRoom = async () => {
  if (channel) {
    await supabase.removeChannel(channel)
    channel = null
  }
  isJoined.value = false
  isReady.value = false
  participants.value = []
  messages.value = []
}

const updatePresence = async () => {
  if (!channel) return
  await channel.track({
    id: userId,
    user: username.value,
    ready: isReady.value,
    hasFile: !!videoUrl.value
  })
}

const emitVideoEvent = (action) => {
  if (isRemoteAction.value || !channel || !videoRef.value) return
  channel.send({
    type: 'broadcast',
    event: 'video-sync',
    payload: {
      action,
      time: videoRef.value.currentTime,
      senderId: userId,
      sender: username.value
    }
  })
}

const sendMessage = async () => {
  const text = newMessage.value.trim()
  if (!text || !channel || !isJoined.value) return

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

  await channel.send({
    type: 'broadcast',
    event: 'chat-msg',
    payload: msg
  })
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

onUnmounted(() => {
  if (channel) supabase.removeChannel(channel)
  if (videoUrl.value) URL.revokeObjectURL(videoUrl.value)
})
</script>

<template>
  <div class="shell">
    <header class="topbar">
      <div class="brand">
        <Film :size="18" class="brand-icon" />
        <span class="brand-name">CinéSync</span>
      </div>

      <div v-if="isJoined" class="room-actions">
        <span class="room-pill">Salle <strong>{{ roomCode }}</strong></span>
        <button type="button" class="btn-ghost" @click="copyInviteLink">
          <Check v-if="copied" :size="15" />
          <Link2 v-else :size="15" />
          <span>{{ copied ? 'Copié' : 'Lien' }}</span>
        </button>
        <button type="button" class="btn-ghost" @click="leaveRoom" title="Quitter la salle">
          <LogOut :size="15" />
        </button>
      </div>
    </header>

    <!-- Écran d'entrée -->
    <main v-if="!isJoined" class="entry-wrap">
      <section class="panel entry-card">
        <p class="eyebrow">Lecture locale synchronisée</p>
        <h1>Rejoindre une séance</h1>
        <p class="lead">
          Chaque participant sélectionne le fichier vidéo stocké sur son appareil. Aucun flux vidéo n'est envoyé sur le réseau.
        </p>

        <div class="field">
          <label for="pseudo">Pseudo</label>
          <input id="pseudo" v-model="username" type="text" maxlength="24" placeholder="Votre nom" />
        </div>

        <div class="field">
          <label for="room">Code de salle</label>
          <input id="room" v-model="roomCode" type="text" maxlength="16" placeholder="EX: A1B2C3" />
        </div>

        <button type="button" class="btn-accent full-width" @click="joinRoom">
          Entrer dans la salle
        </button>
      </section>
    </main>

    <!-- Espace de lecture et discussion -->
    <main v-else class="stage">
      <section class="panel player-col">
        <div class="controls-bar">
          <label class="file-btn">
            <FolderOpen :size="16" />
            <span>{{ videoName ? 'Changer le fichier' : 'Charger le film' }}</span>
            <input type="file" accept="video/*" @change="handleFileSelect" hidden />
          </label>

          <button
            v-if="videoUrl"
            type="button"
            :class="['btn-ready', { 'is-ready': isReady }]"
            @click="toggleReady"
          >
            <Check v-if="isReady" :size="16" />
            <span>{{ isReady ? 'Prêt' : 'Marquer comme prêt' }}</span>
          </button>
        </div>

        <p v-if="videoName" class="file-meta">Fichier actif : {{ videoName }}</p>

        <div class="video-box">
          <video
            v-if="videoUrl"
            ref="videoRef"
            :src="videoUrl"
            controls
            playsinline
            @play="emitVideoEvent('play')"
            @pause="emitVideoEvent('pause')"
            @seeked="emitVideoEvent('seek')"
          ></video>
          <div v-else class="video-empty">
            <Film :size="28" class="empty-icon" />
            <p>Sélectionnez le fichier vidéo sur votre appareil pour activer le lecteur.</p>
          </div>
        </div>

        <div class="roster">
          <div class="roster-head">
            <Users :size="15" />
            <span>Participants ({{ participants.length }})</span>
          </div>

          <div class="roster-list">
            <div
              v-for="p in participants"
              :key="p.id || p.user"
              :class="['member-tag', { 'is-ready': p.ready }]"
            >
              <span>{{ p.user }}</span>
              <Check v-if="p.ready" :size="13" />
              <Clock v-else :size="13" />
            </div>
          </div>

          <p v-if="allReady" class="sync-notice">
            Tous les participants sont prêts. La lecture démarre sur chaque appareil dès que vous lancez la vidéo.
          </p>
        </div>
      </section>

      <aside class="panel chat-col">
        <div class="chat-header">
          <h2>Discussion</h2>
        </div>

        <div ref="messagesContainer" class="chat-feed">
          <div
            v-for="m in messages"
            :key="m.id"
            :class="['bubble-row', m.senderId === userId ? 'is-mine' : 'is-other']"
          >
            <div class="bubble">
              <div v-if="m.senderId !== userId" class="bubble-author">{{ m.user }}</div>
              <p class="bubble-text">{{ m.text }}</p>
              <span class="bubble-time">{{ m.time }}</span>
            </div>
          </div>

          <div v-if="messages.length === 0" class="chat-placeholder">
            Aucun message pour le moment.
          </div>
        </div>

        <form class="chat-composer" @submit.prevent="sendMessage">
          <input
            v-model="newMessage"
            type="text"
            placeholder="Écrire un message..."
            autocomplete="off"
          />
          <button type="submit" class="btn-accent send-btn" aria-label="Envoyer">
            <Send :size="16" />
          </button>
        </form>
      </aside>
    </main>
  </div>
</template>

<style scoped>
.shell {
  --bg-page: #0b1118;
  --bg-surface: #111923;
  --bg-elevated: #172230;
  --border-subtle: rgba(148, 163, 184, 0.16);
  --text-primary: #eef2f6;
  --text-secondary: #94a3b8;
  --accent-blue: #2563eb;
  --accent-blue-hover: #1d4ed8;
  --accent-green: #16a34a;
  --bubble-other: #1b2636;

  min-height: 100vh;
  background-color: var(--bg-page);
  color: var(--text-primary);
  font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.topbar {
  max-width: 1180px;
  width: 100%;
  margin: 0 auto;
  height: 52px;
  padding: 0 16px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.brand-icon {
  color: #60a5fa;
}

.room-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.room-pill {
  font-size: 0.82rem;
  color: var(--text-secondary);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  padding: 5px 10px;
  border-radius: 8px;
}

.room-pill strong {
  color: var(--text-primary);
  font-weight: 600;
}

.panel {
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: 14px;
}

/* Formulaire d'entrée */
.entry-wrap {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px 0;
}

.entry-card {
  width: 100%;
  max-width: 420px;
  padding: 28px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.eyebrow {
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #60a5fa;
  font-weight: 600;
}

.entry-card h1 {
  font-size: 1.45rem;
  font-weight: 600;
  letter-spacing: -0.02em;
}

.lead {
  font-size: 0.88rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field label {
  font-size: 0.8rem;
  color: var(--text-secondary);
}

input {
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  padding: 10px 12px;
  color: var(--text-primary);
  font-size: 0.92rem;
  outline: none;
  transition: border-color 0.15s ease;
}

input:focus {
  border-color: #3b82f6;
}

button,
.file-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: 10px;
  font-size: 0.86rem;
  font-weight: 500;
  cursor: pointer;
  border: 1px solid transparent;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}

.btn-accent {
  background: var(--accent-blue);
  color: #ffffff;
  padding: 10px 16px;
}

.btn-accent:hover {
  background: var(--accent-blue-hover);
}

.btn-ghost {
  background: var(--bg-elevated);
  color: var(--text-primary);
  border-color: var(--border-subtle);
  padding: 6px 10px;
  font-size: 0.8rem;
}

.btn-ghost:hover {
  border-color: rgba(148, 163, 184, 0.35);
}

.full-width {
  width: 100%;
  margin-top: 4px;
}

/* Zone principale */
.stage {
  max-width: 1180px;
  width: 100%;
  margin: 0 auto;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 360px;
  gap: 16px;
  align-items: start;
}

@media (max-width: 900px) {
  .stage {
    grid-template-columns: 1fr;
  }
}

.player-col {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.controls-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.file-btn {
  background: var(--accent-blue);
  color: #ffffff;
  padding: 9px 14px;
}

.file-btn:hover {
  background: var(--accent-blue-hover);
}

.btn-ready {
  background: var(--bg-elevated);
  color: var(--text-primary);
  border-color: var(--border-subtle);
  padding: 9px 14px;
}

.btn-ready.is-ready {
  background: rgba(22, 163, 74, 0.16);
  border-color: rgba(34, 197, 94, 0.45);
  color: #86efac;
}

.file-meta {
  font-size: 0.8rem;
  color: var(--text-secondary);
  word-break: break-all;
}

.video-box {
  width: 100%;
  aspect-ratio: 16 / 9;
  background: #05080c;
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.video-box video {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.video-empty {
  text-align: center;
  color: var(--text-secondary);
  padding: 24px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  font-size: 0.88rem;
  max-width: 340px;
}

.empty-icon {
  opacity: 0.55;
}

.roster {
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.roster-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.82rem;
  color: var(--text-secondary);
}

.roster-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.member-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 999px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.member-tag.is-ready {
  border-color: rgba(34, 197, 94, 0.4);
  color: #bbf7d0;
}

.sync-notice {
  font-size: 0.8rem;
  color: #86efac;
}

/* Chat style messagerie */
.chat-col {
  height: 540px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.chat-header {
  padding: 14px 16px;
  border-bottom: 1px solid var(--border-subtle);
}

.chat-header h2 {
  font-size: 0.95rem;
  font-weight: 600;
}

.chat-feed {
  flex: 1;
  overflow-y: auto;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bubble-row {
  display: flex;
  width: 100%;
}

.bubble-row.is-mine {
  justify-content: flex-end;
}

.bubble-row.is-other {
  justify-content: flex-start;
}

.bubble {
  max-width: 78%;
  padding: 8px 12px;
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.is-mine .bubble {
  background: var(--accent-blue);
  color: #ffffff;
  border-bottom-right-radius: 3px;
}

.is-other .bubble {
  background: var(--bubble-other);
  color: var(--text-primary);
  border: 1px solid var(--border-subtle);
  border-bottom-left-radius: 3px;
}

.bubble-author {
  font-size: 0.72rem;
  font-weight: 600;
  color: #93c5fd;
}

.bubble-text {
  font-size: 0.88rem;
  line-height: 1.4;
  word-break: break-word;
}

.bubble-time {
  font-size: 0.68rem;
  align-self: flex-end;
  opacity: 0.75;
}

.chat-placeholder {
  margin: auto;
  font-size: 0.84rem;
  color: var(--text-secondary);
}

.chat-composer {
  padding: 10px 12px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  gap: 8px;
}

.chat-composer input {
  flex: 1;
  padding: 9px 12px;
  font-size: 0.88rem;
}

.send-btn {
  padding: 0 13px;
}
</style>