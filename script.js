/* Config */
const SERVER_URL = 'https://watch-party-server-crji.onrender.com';

/* State */
let socket = null;
let roomCode = null;
let role = null;
let isStreaming = false;
let localStream = null;
const peerConnections = {};
let remoteStream = null;

const ICE_SERVERS = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ]
};

/* DOM shortcuts */
const $ = (id) => document.getElementById(id);
const landingView = $('landing-view');
const roomView = $('room-view');
const roomCodeDisplay = $('room-code-display');
const viewerCountText = $('viewer-count-text');
const videoPlayer = $('video-player');
const waitingOverlay = $('waiting-overlay');
const hostPromptOverlay = $('host-prompt-overlay');
const chatPanel = $('chat-panel');
const chatMessages = $('chat-messages');
const chatInput = $('chat-input');
const toast = $('toast');

/* Toast */
let toastTimeout = null;
function showToast(message, type) {
  toast.textContent = message;
  toast.className = 'toast' + (type ? ' ' + type : '');
  clearTimeout(toastTimeout);
  requestAnimationFrame(() => {
    toast.classList.add('show');
    toastTimeout = setTimeout(() => toast.classList.remove('show'), 3500);
  });
}

/* Room code copy */
function copyRoomCode() {
  if (!roomCode) return;
  navigator.clipboard.writeText(roomCode).then(() => {
    showToast('Room code copied!');
  }).catch(() => {
    showToast('Room code: ' + roomCode);
  });
}

/* Viewer count */
function updateViewerCount(count) {
  viewerCountText.textContent = count || 0;
}

/* Chat */
function addChatMessage(sender, message, timestamp) {
  const div = document.createElement('div');
  div.className = 'chat-message' + (sender.startsWith('You') ? ' self' : '');
  const time = timestamp ? new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  div.innerHTML = '<div class="sender">' + escapeHtml(sender) + '</div><div class="text">' + escapeHtml(message) + '</div>' + (time ? '<div class="time">' + time + '</div>' : '');
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

/* Switch views */
function showLanding() {
  landingView.classList.add('active');
  roomView.classList.remove('active');
}

function showRoom() {
  landingView.classList.remove('active');
  roomView.classList.add('active');
}

/* Leave room */
function leaveRoom() {
  stopScreenShare();
  if (socket) {
    socket.removeAllListeners();
    socket.disconnect();
    socket = null;
  }
  roomCode = null;
  role = null;
  isStreaming = false;
  chatMessages.innerHTML = '';
  videoPlayer.srcObject = null;
  waitingOverlay.classList.remove('active');
  hostPromptOverlay.classList.remove('active');
  document.getElementById('share-btn').classList.remove('active');
  document.getElementById('share-btn').querySelector('span').textContent = 'Share Screen';
  showLanding();
  connectSocket();
}

/* Fullscreen */
function toggleFullscreen() {
  const container = document.querySelector('.video-container');
  if (!document.fullscreenElement) {
    container.requestFullscreen().catch(() => {});
  } else {
    document.exitFullscreen().catch(() => {});
  }
}

/* ---- WebRTC: Host side ---- */
function createHostConnection(viewerId) {
  if (peerConnections[viewerId]) {
    peerConnections[viewerId].close();
    delete peerConnections[viewerId];
  }

  const pc = new RTCPeerConnection(ICE_SERVERS);
  peerConnections[viewerId] = pc;

  if (localStream) {
    localStream.getTracks().forEach(track => {
      pc.addTrack(track, localStream);
    });
  }

  pc.onicecandidate = (e) => {
    if (e.candidate && socket) {
      socket.emit('ice-candidate', { to: viewerId, candidate: e.candidate });
    }
  };

  pc.oniceconnectionstatechange = () => {
    if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'disconnected') {
      pc.close();
      delete peerConnections[viewerId];
    }
  };

  pc.createOffer()
    .then(offer => pc.setLocalDescription(offer))
    .then(() => {
      if (socket) {
        socket.emit('offer', { to: viewerId, offer: pc.localDescription });
      }
    })
    .catch(err => console.error('createOffer error:', err));
}

async function startScreenShare() {
  try {
    localStream = await navigator.mediaDevices.getDisplayMedia({
      video: { cursor: 'always' },
      audio: true
    });

    videoPlayer.srcObject = localStream;
    isStreaming = true;
    waitingOverlay.classList.remove('active');
    hostPromptOverlay.classList.remove('active');

    document.getElementById('share-btn').classList.add('active');
    document.getElementById('share-btn').querySelector('span').textContent = 'Stop Sharing';

    if (socket) {
      socket.emit('start-stream', { roomCode });
    }

    Object.keys(peerConnections).forEach(viewerId => {
      createHostConnection(viewerId);
    });

    localStream.getVideoTracks()[0].addEventListener('ended', () => {
      stopScreenShare();
    });

  } catch (err) {
    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      showToast('Screen sharing permission denied.', 'error');
    } else {
      showToast('Could not start screen sharing.', 'error');
    }
  }
}

function stopScreenShare() {
  if (localStream) {
    localStream.getTracks().forEach(track => track.stop());
    localStream = null;
  }
  isStreaming = false;

  Object.values(peerConnections).forEach(pc => pc.close());
  Object.keys(peerConnections).forEach(k => delete peerConnections[k]);

  videoPlayer.srcObject = null;

  document.getElementById('share-btn').classList.remove('active');
  document.getElementById('share-btn').querySelector('span').textContent = 'Share Screen';

  if (socket) {
    socket.emit('stop-stream', { roomCode });
  }

  if (role === 'host') {
    hostPromptOverlay.classList.add('active');
  }
}

/* ---- WebRTC: Viewer side ---- */
function setupViewerConnection() {
  if (peerConnections.main) {
    peerConnections.main.close();
    delete peerConnections.main;
  }

  const pc = new RTCPeerConnection(ICE_SERVERS);
  peerConnections.main = pc;

  remoteStream = new MediaStream();

  pc.ontrack = (e) => {
    e.streams[0].getTracks().forEach(track => {
      remoteStream.addTrack(track);
    });
    videoPlayer.srcObject = remoteStream;
    waitingOverlay.classList.remove('active');
  };

  pc.onicecandidate = (e) => {
    if (e.candidate && socket) {
      socket.emit('ice-candidate', { to: pc.remotePeerId, candidate: e.candidate });
    }
  };

  pc.oniceconnectionstatechange = () => {
    if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'disconnected') {
      pc.close();
      delete peerConnections.main;
      videoPlayer.srcObject = null;
      waitingOverlay.classList.add('active');
    }
  };

  return pc;
}

function handleOffer(offer, fromId) {
  const pc = setupViewerConnection();
  pc.remotePeerId = fromId;

  pc.setRemoteDescription(new RTCSessionDescription(offer))
    .then(() => pc.createAnswer())
    .then(answer => pc.setLocalDescription(answer))
    .then(() => {
      if (socket) {
        socket.emit('answer', { to: fromId, answer: pc.localDescription });
      }
    })
    .catch(err => console.error('handleOffer error:', err));
}

function handleAnswer(answer, fromId) {
  const pc = peerConnections[fromId];
  if (pc && pc.signalingState !== 'stable') {
    pc.setRemoteDescription(new RTCSessionDescription(answer))
      .catch(err => console.error('handleAnswer error:', err));
  }
}

function handleIceCandidate(candidate, fromId) {
  const pc = role === 'host' ? peerConnections[fromId] : peerConnections.main;
  if (pc) {
    pc.addIceCandidate(new RTCIceCandidate(candidate))
      .catch(err => console.error('addIceCandidate error:', err));
  }
}

/* ---- Connection UI ---- */
const connStatus = document.getElementById('connection-status');
const connError = document.getElementById('connection-error');
const createBtn = document.getElementById('create-room-btn');
const joinBtn = document.getElementById('join-room-btn');
const roomCodeInput = document.getElementById('room-code-input');

function setConnecting() {
  connStatus.className = 'connection-status';
  connStatus.innerHTML = '<div class="spinner-sm"></div><span>Connecting to server...</span>';
  connError.classList.add('hidden');
  createBtn.disabled = true;
  joinBtn.disabled = true;
  roomCodeInput.disabled = true;
}

function setConnected() {
  connStatus.className = 'connection-status connected';
  connStatus.innerHTML = '<span>Connected</span>';
  connError.classList.add('hidden');
  createBtn.disabled = false;
  joinBtn.disabled = false;
  roomCodeInput.disabled = false;
}

function setConnectionError() {
  connStatus.className = 'connection-status error';
  connStatus.innerHTML = '<span>Connection lost</span>';
  connError.classList.remove('hidden');
  createBtn.disabled = true;
  joinBtn.disabled = true;
  roomCodeInput.disabled = true;
}

/* ---- Socket ---- */
function connectSocket() {
  setConnecting();

  if (socket) {
    socket.removeAllListeners();
    socket.disconnect();
  }

  socket = io(SERVER_URL, {
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 2000,
    reconnectionDelayMax: 10000
  });

  socket.on('connect', () => {
    console.log('Socket connected:', socket.id);
    setConnected();
  });

  socket.on('disconnect', (reason) => {
    console.log('Socket disconnected:', reason);
    if (reason !== 'io client disconnect') {
      setConnecting();
    }
  });

  socket.on('connect_error', (err) => {
    console.error('Socket error:', err.message);
    setConnectionError();
  });

  socket.on('reconnect_attempt', () => {
    setConnecting();
  });

  socket.on('reconnect', () => {
    setConnected();
  });

  socket.on('reconnect_error', () => {
    setConnectionError();
  });

  socket.on('room-created', ({ roomCode: code }) => {
    roomCode = code;
    role = 'host';
    roomCodeDisplay.textContent = code;
    showRoom();
    hostPromptOverlay.classList.add('active');
    updateViewerCount(0);
  });

  socket.on('room-joined', ({ roomCode: code, viewerCount, isStreaming: streaming }) => {
    roomCode = code;
    role = 'viewer';
    roomCodeDisplay.textContent = code;
    showRoom();
    updateViewerCount(viewerCount);

    if (streaming) {
      waitingOverlay.classList.add('active');
    } else {
      waitingOverlay.classList.add('active');
    }
  });

  socket.on('error', ({ message }) => {
    showToast(message, 'error');
  });

  socket.on('viewer-joined', ({ viewerId, viewerCount }) => {
    updateViewerCount(viewerCount);
    if (role === 'host' && isStreaming) {
      createHostConnection(viewerId);
    }
  });

  socket.on('viewer-left', ({ viewerCount }) => {
    updateViewerCount(viewerCount);
  });

  socket.on('host-start-stream', () => {
    waitingOverlay.classList.remove('active');
    hostPromptOverlay.classList.remove('active');
  });

  socket.on('host-stopped-stream', () => {
    if (peerConnections.main) {
      peerConnections.main.close();
      delete peerConnections.main;
    }
    videoPlayer.srcObject = null;
    waitingOverlay.classList.add('active');
  });

  socket.on('host-disconnected', () => {
    showToast('Host has disconnected.', 'error');
    if (peerConnections.main) {
      peerConnections.main.close();
      delete peerConnections.main;
    }
    videoPlayer.srcObject = null;
    leaveRoom();
  });

  socket.on('offer', ({ from, offer }) => {
    if (role === 'viewer') {
      handleOffer(offer, from);
    }
  });

  socket.on('answer', ({ from, answer }) => {
    if (role === 'host') {
      handleAnswer(answer, from);
    }
  });

  socket.on('ice-candidate', ({ from, candidate }) => {
    handleIceCandidate(candidate, from);
  });

  socket.on('chat-message', ({ sender, message, timestamp }) => {
    addChatMessage(sender, message, timestamp);
  });
}

/* ---- Event Bindings ---- */

/* Landing */
createBtn.addEventListener('click', () => {
  if (socket && socket.connected) {
    socket.emit('create-room');
  }
});

joinBtn.addEventListener('click', () => {
  const code = roomCodeInput.value.trim().toUpperCase();
  if (code.length < 4) {
    showToast('Please enter a valid room code.', 'error');
    return;
  }
  if (socket && socket.connected) {
    socket.emit('join-room', { roomCode: code });
  }
});

roomCodeInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') joinBtn.click();
});

roomCodeInput.addEventListener('input', (e) => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
});

document.getElementById('retry-connect-btn').addEventListener('click', (e) => {
  e.preventDefault();
  connectSocket();
});

/* Room controls */
document.getElementById('share-btn').addEventListener('click', () => {
  if (role !== 'host') {
    showToast('Only the host can share their screen.', 'error');
    return;
  }
  if (isStreaming) {
    stopScreenShare();
  } else {
    startScreenShare();
  }
});

document.getElementById('fullscreen-btn').addEventListener('click', toggleFullscreen);
document.getElementById('copy-code-btn').addEventListener('click', copyRoomCode);
document.getElementById('leave-btn').addEventListener('click', leaveRoom);

/* Chat toggle */
document.getElementById('toggle-chat-btn').addEventListener('click', () => {
  chatPanel.classList.toggle('hidden');
});

document.getElementById('close-chat-btn').addEventListener('click', () => {
  chatPanel.classList.add('hidden');
});

function sendChatMessage() {
  const message = chatInput.value.trim();
  if (!message || !roomCode || !socket) return;
  socket.emit('chat-message', { roomCode, message });
  chatInput.value = '';
}

document.getElementById('send-chat-btn').addEventListener('click', sendChatMessage);
chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') sendChatMessage();
});

/* Fullscreen change events */
document.addEventListener('fullscreenchange', () => {
  const btn = document.getElementById('fullscreen-btn');
  if (document.fullscreenElement) {
    btn.classList.add('active');
  } else {
    btn.classList.remove('active');
  }
});

/* Keyboard shortcuts */
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && chatPanel && !chatPanel.classList.contains('hidden') && role) {
    chatPanel.classList.add('hidden');
  }
  if (e.key === 'f' && e.ctrlKey && role) {
    e.preventDefault();
    toggleFullscreen();
  }
});

/* Prevent context menu on video */
videoPlayer.addEventListener('contextmenu', (e) => e.preventDefault());

/* Connect on page load */
connectSocket();
