<script setup>
import { ref, onMounted, onUnmounted, computed } from 'vue'
import { supabase } from './api/supabase'

// États utilisateur & salle
const username = ref('Ami_' + Math.floor(100 + Math.random() * 900))
const roomCode = ref('')
const isJoined = ref(false)
const copied = ref(false)

// États vidéo & synchronisation
const videoRef = ref(null)
const videoUrl = ref(null)
const videoName = ref('')
const isReady = ref(false)
const isRemoteAction = ref(false)

// États temps réel (Présence & Chat)
const participants = ref([])
const messages = ref([])
const newMessage = ref('')
let channel = null

// Lire le code de la salle dans l'URL au chargement (?room=...)
onMounted(() => {
  const params = new URLSearchParams(window.location.search)
  const urlRoom = params.get('room')
  if (urlRoom) {
    roomCode.value = urlRoom.toUpperCase()
  } else {
    roomCode.value = Math.random().toString(36).substring(2, 8).toUpperCase()
  }
})

// Charger le film depuis le téléphone
const handleFileSelect = (event) => {
  const file = event.target.files[0]
  if (!file) return
  if (videoUrl.value) URL.revokeObjectURL(videoUrl.value)
  videoUrl.value = URL.createObjectURL(file)
  videoName.value = file.name
  isReady.value = false
  updatePresence()
}

// Débloquer l'autoplay mobile et signaler qu'on est prêt
const toggleReady = () => {
  if (!videoRef.value) return
  // Interaction utilisateur pour autoriser la lecture automatique future
  videoRef.value.play().then(() => {
    videoRef.value.pause()
  }).catch(() => {})
  
  isReady.value = !isReady.value
  updatePresence()
}

// Rejoindre la salle Supabase Realtime
const joinRoom = () => {
  const code = roomCode.value.trim().toUpperCase()
  if (!code) return
  roomCode.value = code

  // Mettre à jour l'URL sans recharger la page
  const newUrl = `${window.location.pathname}?room=${code}`
  window.history.pushState({}, '', newUrl)

  channel = supabase.channel(`watchparty:${code}`, {
    config: { presence: { key: username.value } }
  })

  // 1. Écouter les commandes vidéo (Play, Pause, Seek)
  channel.on('broadcast', { event: 'video-sync' }, ({ payload }) => {
    if (!videoRef.value) return
    isRemoteAction.value = true

    // Corriger le décalage si supérieur à 0.5 seconde
    if (Math.abs(videoRef.value.currentTime - payload.time) > 0.5) {
      videoRef.value.currentTime = payload.time
    }

    if (payload.action === 'play') {
      videoRef.value.play().catch(err => console.warn('Autoplay bloqué:', err))
    } else if (payload.action === 'pause') {
      videoRef.value.pause()
    }

    setTimeout(() => {
      isRemoteAction.value = false
    }, 350)
  })

  // 2. Écouter les messages du chat
  channel.on('broadcast', { event: 'chat-msg' }, ({ payload }) => {
    messages.value.push(payload)
  })

  // 3. Suivre les participants connectés et leur statut "Prêt"
  channel.on('presence', { event: 'sync' }, () => {
    const state = channel.presenceState()
    const list = []
    for (const key in state) {
      list.push(state[key][0])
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

const updatePresence = async () => {
  if (!channel) return
  await channel.track({
    user: username.value,
    ready: isReady.value,
    hasFile: !!videoUrl.value
  })
}

// Envoyer les actions du lecteur aux autres téléphones
const emitVideoEvent = (action) => {
  if (isRemoteAction.value || !channel || !videoRef.value) return
  channel.send({
    type: 'broadcast',
    event: 'video-sync',
    payload: {
      action,
      time: videoRef.value.currentTime,
      sender: username.value
    }
  })
}

// Envoyer un message dans le chat
const sendMessage = () => {
  if (!newMessage.value.trim() || !channel) return
  const msg = {
    id: Date.now(),
    user: username.value,
    text: newMessage.value.trim(),
    time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }
  messages.value.push(msg)
  channel.send({
    type: 'broadcast',
    event: 'chat-msg',
    payload: msg
  })
  newMessage.value = ''
}

// Copier le lien d'invitation
const copyInviteLink = () => {
  navigator.clipboard.writeText(window.location.href)
  copied.value = true
  setTimeout(() => (copied.value = false), 2000)
}

const allReady = computed(() => {
  return participants.value.length > 0 && participants.value.every(p => p.ready)
})

onUnmounted(() => {
  if (channel) supabase.removeChannel(channel)
  if (videoUrl.value) URL.revokeObjectURL(videoUrl.value)
})
</script>

<template>
  <div class="app-container">
    <header class="glass-card header">
      <div class="brand">
        <span class="dot"></span>
        <h1>CinéSync</h1>
      </div>
      <div v-if="isJoined" class="room-badge">
        <span>Salle : <strong>{{ roomCode }}</strong></span>
        <button @click="copyInviteLink" class="btn-small">
          {{ copied ? 'Lien copié !' : 'Inviter' }}
        </button>
      </div>
    </header>

    <!-- ÉTAPE 1 : Connexion à une salle -->
    <main v-if="!isJoined" class="glass-card join-box">
      <h2>Regarder un film ensemble</h2>
      <p class="subtitle">Chaque ami charge le fichier depuis son téléphone. Aucun upload requis.</p>
      
      <div class="form-group">
        <label>Ton pseudo</label>
        <input v-model="username" type="text" placeholder="Ex: Alex" />
      </div>

      <div class="form-group">
        <label>Code de la salle</label>
        <input v-model="roomCode" type="text" placeholder="Ex: FILM24" />
      </div>

      <button @click="joinRoom" class="btn-primary">Rejoindre la salle</button>
    </main>

    <!-- ÉTAPE 2 : Lecteur synchronisé & Chat -->
    <main v-else class="workspace">
      <section class="glass-card player-section">
        <!-- Sélection du fichier local -->
        <div class="file-bar">
          <label class="file-upload-btn">
            📁 {{ videoName ? 'Changer de film' : 'Choisir le film sur mon téléphone' }}
            <input type="file" accept="video/*" @change="handleFileSelect" hidden />
          </label>

          <button 
            v-if="videoUrl" 
            @click="toggleReady" 
            :class="['btn-ready', { active: isReady }]"
          >
            {{ isReady ? '✅ Prêt (Audio débloqué)' : '✋ Cliquer ici quand prêt' }}
          </button>
        </div>

        <p v-if="videoName" class="file-name">Fichier : {{ videoName }}</p>

        <!-- Lecteur Vidéo -->
        <div class="video-wrapper">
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
          <div v-else class="video-placeholder">
            <p>Sélectionne le fichier vidéo téléchargé sur ton téléphone pour commencer.</p>
          </div>
        </div>

        <!-- Barre des participants -->
        <div class="participants-bar">
          <span class="label">Amis dans la salle ({{ participants.length }}) :</span>
          <div class="chips">
            <span 
              v-for="p in participants" 
              :key="p.user" 
              :class="['chip', { ready: p.ready }]"
            >
              {{ p.user }} {{ p.ready ? '✅' : '⏳' }}
            </span>
          </div>
          <p v-if="allReady" class="all-ready-banner">
            Tout le monde est prêt ! Appuie sur Play pour lancer le film chez tout le monde.
          </p>
        </div>
      </section>

      <!-- Chat en direct -->
      <aside class="glass-card chat-section">
        <h3>Chat en direct</h3>
        <div class="messages-list">
          <div v-for="m in messages" :key="m.id" class="message">
            <span class="msg-meta">{{ m.user }} • {{ m.time }}</span>
            <p class="msg-text">{{ m.text }}</p>
          </div>
          <p v-if="messages.length === 0" class="empty-chat">Aucun message pour l'instant...</p>
        </div>
        <form @submit.prevent="sendMessage" class="chat-input">
          <input v-model="newMessage" type="text" placeholder="Écrire un message..." />
          <button type="submit" class="btn-primary">Envoyer</button>
        </form>
      </aside>
    </main>
  </div>
</template>

<style>
:root {
  --bg: #07111e;
  --glass: rgba(255, 255, 255, 0.07);
  --border: rgba(255, 255, 255, 0.14);
  --blue: #2563eb;
  --green: #10b981;
  --text: #f8fafc;
  --muted: #94a3b8;
}

* { box-sizing: border-box; margin: 0; padding: 0; font-family: system-ui, -apple-system, sans-serif; }

body {
  background: radial-gradient(circle at top left, #0f2942, var(--bg));
  color: var(--text);
  min-height: 100vh;
}

.app-container {
  max-width: 1100px;
  margin: 0 auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.glass-card {
  background: var(--glass);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border: 1px solid var(--border);
  border-radius: 20px;
  padding: 20px;
}

.header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 14px 20px;
}

.brand { display: flex; align-items: center; gap: 10px; }
.dot { width: 12px; height: 12px; border-radius: 50%; background: var(--green); box-shadow: 0 0 10px var(--green); }
h1 { font-size: 1.25rem; }

.room-badge { display: flex; align-items: center; gap: 10px; font-size: 0.9rem; }

.join-box {
  max-width: 440px;
  margin: 40px auto;
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.subtitle { color: var(--muted); font-size: 0.9rem; line-height: 1.4; }
.form-group { display: flex; flex-direction: column; gap: 6px; }
.form-group label { font-size: 0.85rem; color: var(--muted); }

input[type="text"] {
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 12px 14px;
  color: white;
  font-size: 1rem;
  outline: none;
}

input[type="text"]:focus { border-color: var(--blue); }

button, .file-upload-btn {
  border: none;
  border-radius: 12px;
  padding: 12px 18px;
  font-weight: 600;
  cursor: pointer;
  transition: 0.2s;
  text-align: center;
}

.btn-primary { background: var(--blue); color: white; }
.btn-primary:hover { background: #1d4ed8; }
.btn-small { background: rgba(255,255,255,0.15); color: white; padding: 6px 12px; font-size: 0.8rem; }

.workspace {
  display: grid;
  grid-template-columns: 1fr 320px;
  gap: 16px;
}

@media (max-width: 820px) {
  .workspace { grid-template-columns: 1fr; }
}

.file-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 12px;
}

.file-upload-btn { background: var(--blue); color: white; display: inline-block; font-size: 0.9rem; }
.btn-ready { background: rgba(255,255,255,0.12); color: white; font-size: 0.9rem; }
.btn-ready.active { background: var(--green); color: #042f2e; }

.file-name { font-size: 0.8rem; color: var(--muted); margin-bottom: 10px; word-break: break-all; }

.video-wrapper {
  width: 100%;
  aspect-ratio: 16 / 9;
  background: #000;
  border-radius: 16px;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

video { width: 100%; height: 100%; object-fit: contain; }
.video-placeholder { padding: 20px; text-align: center; color: var(--muted); font-size: 0.95rem; }

.participants-bar { margin-top: 16px; display: flex; flex-direction: column; gap: 8px; }
.participants-bar .label { font-size: 0.85rem; color: var(--muted); }
.chips { display: flex; flex-wrap: wrap; gap: 8px; }
.chip {
  background: rgba(255,255,255,0.1);
  padding: 5px 12px;
  border-radius: 999px;
  font-size: 0.8rem;
}
.chip.ready { background: rgba(16, 185, 129, 0.2); border: 1px solid var(--green); }
.all-ready-banner { color: var(--green); font-size: 0.85rem; font-weight: 600; margin-top: 4px; }

.chat-section { display: flex; flex-direction: column; height: 500px; }
.chat-section h3 { font-size: 1rem; margin-bottom: 12px; }
.messages-list { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; padding-right: 4px; }
.message { background: rgba(255,255,255,0.06); padding: 8px 12px; border-radius: 12px; }
.msg-meta { font-size: 0.72rem; color: var(--muted); display: block; margin-bottom: 2px; }
.msg-text { font-size: 0.9rem; word-break: break-word; }
.empty-chat { color: var(--muted); font-size: 0.85rem; text-align: center; margin-top: 40px; }

.chat-input { display: flex; gap: 8px; margin-top: 12px; }
.chat-input input { flex: 1; padding: 10px; font-size: 0.9rem; }
.chat-input button { padding: 10px 14px; }
</style>