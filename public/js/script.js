/* ═══════════════════════════════════════════════════════════════════════════
   TERMINAL CHAT — script.js
   Features:
     • Real-time group and personal chat via Socket.IO
     • Terminal command interface (/help, /dm, /join, /video, etc.)
     • WebRTC peer-to-peer video calls
     • Typing indicators
     • Online users & room sidebar
     • Command history (up/down arrow keys)
     • Mention highlights
     • Reconnection handling
   ═══════════════════════════════════════════════════════════════════════════ */

'use strict';

// ─── State ────────────────────────────────────────────────────────────────────
let myUsername   = null;
let myColor      = null;
let myRoom       = 'global';
let typingTimer  = null;
let isTyping     = false;

// Command history (up/down arrow)
const cmdHistory   = [];
let cmdHistoryIdx  = -1;

// WebRTC state
let localStream        = null;
let peerConnection     = null;
let callPeer           = null;   // username of the person we're calling / in call with
let inCallWith         = null;
let isMuted            = false;
let isCamOff           = false;
let iceCandidateQueue  = [];     // queue ICE candidates before remote description is set
let remoteDescSet      = false;  // track if setRemoteDescription has been called

// Track typing users per room
const typingUsers = new Set();

// ─── DOM References ───────────────────────────────────────────────────────────
const loginOverlay      = document.getElementById('login-overlay');
const loginInput        = document.getElementById('login-input');
const loginError        = document.getElementById('login-error');
const appEl             = document.getElementById('app');

const myUsernameEl      = document.getElementById('my-username');
const myDotEl           = document.getElementById('my-dot');
const onlineCountEl     = document.getElementById('online-count');

const roomsList         = document.getElementById('rooms-list');
const usersList         = document.getElementById('users-list');
const messagesEl        = document.getElementById('messages');
const typingIndicator   = document.getElementById('typing-indicator');
const msgInput          = document.getElementById('msg-input');
const sendBtn           = document.getElementById('send-btn');
const currentRoomName   = document.getElementById('current-room-name');
const roomUserCount     = document.getElementById('room-user-count');
const inputRoomLabel    = document.getElementById('input-room-label');
const connectionStatus  = document.getElementById('connection-status');
const connectionText    = document.getElementById('connection-text');

const quickJoinInput    = document.getElementById('quick-join-input');
const quickJoinBtn      = document.getElementById('quick-join-btn');

const tabBtns           = document.querySelectorAll('.tab-btn');
const tabPanels         = document.querySelectorAll('.tab-panel');

// Video call elements
const videoOverlay      = document.getElementById('video-overlay');
const videoPeerName     = document.getElementById('video-peer-name');
const callStatusText    = document.getElementById('call-status-text');
const localVideo        = document.getElementById('local-video');
const remoteVideo       = document.getElementById('remote-video');
const noVideoPlaceholder= document.getElementById('no-video-placeholder');
const btnMute           = document.getElementById('btn-mute');
const btnCam            = document.getElementById('btn-cam');
const btnEndCall        = document.getElementById('btn-end-call');
const btnFullscreen     = document.getElementById('btn-fullscreen');

const incomingOverlay   = document.getElementById('incoming-call-overlay');
const incomingCallerName= document.getElementById('incoming-caller-name');
const btnAcceptCall     = document.getElementById('btn-accept-call');
const btnRejectCall     = document.getElementById('btn-reject-call');

// ─── Socket.IO ────────────────────────────────────────────────────────────────
const socket = io({ reconnection: true, reconnectionAttempts: Infinity, reconnectionDelay: 1000 });

// ─── Socket Events ────────────────────────────────────────────────────────────

socket.on('connect', () => {
    setConnectionUI('connected', 'Connected');
    if (myUsername) {
        socket.emit('register', { username: myUsername });
    }
});

socket.on('disconnect', () => {
    setConnectionUI('disconnected', 'Disconnected');
});

socket.on('connect_error', () => {
    setConnectionUI('reconnecting', 'Reconnecting...');
});

socket.on('reconnect', () => {
    setConnectionUI('connected', 'Reconnected');
    if (myUsername) socket.emit('register', { username: myUsername });
});

socket.on('error-msg', (msg) => {
    showLoginError(msg);
});

socket.on('registered', ({ username, color, room }) => {
    myUsername = username;
    myColor    = color;
    myRoom     = room;

    // Hide login, show app
    loginOverlay.style.display = 'none';
    appEl.classList.remove('hidden');

    myUsernameEl.textContent  = username;
    myDotEl.style.color       = color;
    myDotEl.style.textShadow  = `0 0 8px ${color}`;

    updateRoomHeader(room);
    printBoot();

    // Request initial data
    socket.emit('get-rooms');
    socket.emit('get-online');
    msgInput.focus();
});

socket.on('message', (msg) => {
    renderMessage(msg);
    scrollToBottom();
});

socket.on('room-joined', ({ room }) => {
    myRoom = room;
    updateRoomHeader(room);
    socket.emit('get-rooms');
    socket.emit('get-online');
});

socket.on('room-users', ({ room, users }) => {
    if (room === myRoom) {
        roomUserCount.textContent = `(${users.length})`;
    }
});

socket.on('rooms-list', (list) => {
    renderRoomsList(list);
});

socket.on('online-list', (list) => {
    renderUsersList(list);
});

socket.on('online-count', (count) => {
    onlineCountEl.textContent = count;
});

socket.on('typing', ({ username, typing }) => {
    if (typing) {
        typingUsers.add(username);
    } else {
        typingUsers.delete(username);
    }
    renderTypingIndicator();
});

// ─── WebRTC Socket Events ─────────────────────────────────────────────────────

socket.on('incoming-call', ({ from, fromId, color }) => {
    // Show incoming call UI
    incomingCallerName.textContent = from;
    incomingCallerName.style.color = color;
    incomingOverlay.classList.remove('hidden');
    callPeer = from;

    // Ring notification
    appendSystemMessage(`📞 Incoming video call from ${from}...`);
});

socket.on('call-accepted', async ({ from, fromId }) => {
    callStatusText.textContent = 'Connected';
    inCallWith = from;
    appendSystemMessage(`✅ ${from} accepted the call. Connecting...`);
    // Start as caller: create offer
    await startWebRTC(from, true);
});

socket.on('call-rejected', ({ from }) => {
    appendSystemMessage(`❌ ${from} declined your call.`);
    callPeer = null;
    closeVideoUI();
});

socket.on('call-ended', ({ from }) => {
    appendSystemMessage(`📵 ${from} ended the call.`);
    endCall(false);
});

socket.on('webrtc-offer', async ({ from, offer }) => {
    inCallWith = from;
    await startWebRTC(from, false);
    // Set remote description (the offer from caller)
    await peerConnection.setRemoteDescription(new RTCSessionDescription(offer));
    remoteDescSet = true;
    // Flush any queued ICE candidates
    for (const c of iceCandidateQueue) {
        try { await peerConnection.addIceCandidate(new RTCIceCandidate(c)); } catch (e) {}
    }
    iceCandidateQueue = [];
    // Send answer back
    const answer = await peerConnection.createAnswer();
    await peerConnection.setLocalDescription(answer);
    socket.emit('webrtc-answer', { to: from, answer });
});

socket.on('webrtc-answer', async ({ answer }) => {
    if (peerConnection) {
        await peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
        remoteDescSet = true;
        // Flush queued ICE candidates
        for (const c of iceCandidateQueue) {
            try { await peerConnection.addIceCandidate(new RTCIceCandidate(c)); } catch (e) {}
        }
        iceCandidateQueue = [];
    }
});

socket.on('ice-candidate', async ({ candidate }) => {
    if (!candidate) return;
    if (peerConnection && remoteDescSet) {
        // Remote description already set — add immediately
        try {
            await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (e) {
            console.warn('[WebRTC] ICE candidate error:', e);
        }
    } else {
        // Remote description not set yet — queue for later
        iceCandidateQueue.push(candidate);
        console.log('[WebRTC] ICE candidate queued (remote desc not set yet)');
    }
});

// ═══════════════════════════════════════════════════════════
//  SEND MESSAGE / COMMAND HANDLER
// ═══════════════════════════════════════════════════════════

function handleSend() {
    const raw = msgInput.value.trim();
    if (!raw || !myUsername) return;

    msgInput.value = '';
    cmdHistory.unshift(raw);
    if (cmdHistory.length > 50) cmdHistory.pop();
    cmdHistoryIdx = -1;

    // Stop typing
    emitTyping(false);

    if (raw.startsWith('/')) {
        handleCommand(raw);
    } else {
        socket.emit('chat-message', { text: raw });
    }
}

// ─── Command Parser ───────────────────────────────────────────────────────────

function handleCommand(raw) {
    const parts  = raw.slice(1).split(' ');
    const cmd    = parts[0].toLowerCase();
    const args   = parts.slice(1);

    switch (cmd) {

        // ── /help ──────────────────────────────────────────────────────────────
        case 'help':
        case 'h':
        case '?':
            printHelp();
            break;

        // ── /dm <username> <message> ───────────────────────────────────────────
        case 'dm':
        case 'msg':
        case 'w':
        case 'whisper': {
            if (args.length < 2) {
                appendSystemMessage('Usage: /dm <username> <message>');
                break;
            }
            const to   = args[0];
            const text = args.slice(1).join(' ');
            socket.emit('direct-message', { to, text });
            break;
        }

        // ── /join <room> ───────────────────────────────────────────────────────
        case 'join':
        case 'j': {
            if (!args[0]) {
                appendSystemMessage('Usage: /join <room-name>');
                break;
            }
            socket.emit('join-room', { room: args[0] });
            break;
        }

        // ── /leave ─────────────────────────────────────────────────────────────
        case 'leave': {
            socket.emit('join-room', { room: 'global' });
            break;
        }

        // ── /rooms ─────────────────────────────────────────────────────────────
        case 'rooms':
        case 'channels':
        case 'ls': {
            socket.emit('get-rooms');
            appendSystemMessage('Fetching rooms... check sidebar or type /rooms');
            socket.once('rooms-list', (list) => {
                let out = '── ROOMS ────────────────────────────────\n';
                list.forEach(r => {
                    out += `  #${r.name.padEnd(24)} ${r.count} user${r.count !== 1 ? 's' : ''}\n`;
                });
                out += '─────────────────────────────────────────';
                appendSystemMessage(out);
            });
            break;
        }

        // ── /users ─────────────────────────────────────────────────────────────
        case 'users':
        case 'online':
        case 'who': {
            socket.emit('get-online');
            socket.once('online-list', (list) => {
                let out = '── ONLINE USERS ──────────────────────────\n';
                list.forEach(u => {
                    out += `  ${u.username.padEnd(20)} in #${u.room}\n`;
                });
                out += `\n  Total: ${list.length} user${list.length !== 1 ? 's' : ''} online`;
                appendSystemMessage(out);
            });
            break;
        }

        // ── /video <username> ──────────────────────────────────────────────────
        case 'video':
        case 'call':
        case 'vc': {
            if (!args[0]) {
                appendSystemMessage('Usage: /video <username>');
                break;
            }
            initiateCall(args[0]);
            break;
        }

        // ── /endcall ───────────────────────────────────────────────────────────
        case 'endcall':
        case 'hangup': {
            if (inCallWith) {
                endCall(true);
            } else {
                appendSystemMessage('You are not in a call.');
            }
            break;
        }

        // ── /clear ─────────────────────────────────────────────────────────────
        case 'clear':
        case 'cls': {
            messagesEl.innerHTML = '';
            printBoot();
            break;
        }

        // ── /me <action> ───────────────────────────────────────────────────────
        case 'me': {
            if (!args.length) {
                appendSystemMessage('Usage: /me <action>');
                break;
            }
            const action = args.join(' ');
            socket.emit('chat-message', { text: `/me ${action}` });
            break;
        }

        // ── /whoami ────────────────────────────────────────────────────────────
        case 'whoami':
        case 'id': {
            appendSystemMessage(
                `Username : ${myUsername}\n` +
                `Room     : #${myRoom}\n` +
                `Color    : ${myColor}\n` +
                `Socket   : ${socket.id}`
            );
            break;
        }

        // ── /time ──────────────────────────────────────────────────────────────
        case 'time':
        case 'date': {
            const now = new Date();
            appendSystemMessage(
                `System time: ${now.toLocaleDateString()} ${now.toLocaleTimeString()}`
            );
            break;
        }

        // ── /shrug ─────────────────────────────────────────────────────────────
        case 'shrug': {
            socket.emit('chat-message', { text: '¯\\_(ツ)_/¯' });
            break;
        }

        // ── /lenny ─────────────────────────────────────────────────────────────
        case 'lenny': {
            socket.emit('chat-message', { text: '( ͡° ͜ʖ ͡°)' });
            break;
        }

        // ── /tracker ───────────────────────────────────────────────────────────
        case 'tracker':
        case 'map': {
            window.open('/tracker', '_blank');
            appendSystemMessage('Opening Live Location Tracker in a new tab...');
            break;
        }

        // ── /nick <newname> ────────────────────────────────────────────────────
        case 'nick':
        case 'rename': {
            appendSystemMessage('Username changes are not supported in this session. Please reload to choose a new username.');
            break;
        }

        // ── Unknown command ────────────────────────────────────────────────────
        default: {
            appendSystemMessage(`Unknown command: /${cmd}. Type /help to see all commands.`);
            break;
        }
    }
}

// ═══════════════════════════════════════════════════════════
//  RENDER MESSAGES
// ═══════════════════════════════════════════════════════════

function renderMessage(msg) {
    const { type } = msg;

    if (type === 'system') {
        appendSystemMessage(msg.text, msg.time);
        return;
    }

    if (type === 'dm') {
        appendDM(msg);
        return;
    }

    if (type === 'chat') {
        // /me action check
        if (msg.text && msg.text.startsWith('/me ')) {
            appendAction(msg);
        } else {
            appendChat(msg);
        }
        return;
    }
}

function appendSystemMessage(text, time) {
    const el = document.createElement('div');
    el.className = 'msg-system msg-new';
    el.textContent = (time ? `[${time}] ` : '') + text;
    messagesEl.appendChild(el);
    scrollToBottom();
}

function appendChat(msg) {
    const isOwn = msg.username === myUsername;
    const el    = document.createElement('div');
    el.className = `msg-chat msg-new${isOwn ? ' msg-own' : ''}`;

    // Highlight if I'm mentioned
    const mentionMe = msg.text && msg.text.toLowerCase().includes(`@${myUsername.toLowerCase()}`);
    if (mentionMe) el.classList.add('msg-mention');

    el.innerHTML = `
        <span class="msg-time">${msg.time}</span>
        <span class="msg-username" style="color:${msg.color}" data-user="${escHtml(msg.username)}">${escHtml(msg.username)}</span>
        <span class="msg-colon">:</span>
        <span class="msg-text">${formatMsgText(escHtml(msg.text))}</span>
    `;

    // Click username to DM
    el.querySelector('.msg-username').addEventListener('click', () => {
        if (msg.username !== myUsername) {
            msgInput.value = `/dm ${msg.username} `;
            msgInput.focus();
        }
    });

    messagesEl.appendChild(el);
}

function appendDM(msg) {
    const isIncoming = msg.incoming;
    const el = document.createElement('div');
    el.className = `msg-dm msg-new${isIncoming ? ' incoming' : ''}`;

    const dmLabel = isIncoming
        ? `<span class="msg-dm-label">→ you</span>`
        : `<span class="msg-dm-label">→ ${escHtml(msg.to)}</span>`;

    el.innerHTML = `
        <span class="msg-time">${msg.time}</span>
        <span class="msg-username" style="color:${msg.color}">${escHtml(msg.username)}</span>
        ${dmLabel}
        <span class="msg-colon"> : </span>
        <span class="msg-text">${formatMsgText(escHtml(msg.text))}</span>
    `;

    messagesEl.appendChild(el);
}

function appendAction(msg) {
    const el = document.createElement('div');
    el.className = 'msg-system msg-new msg-action';
    const action = msg.text.replace('/me ', '');
    el.textContent = `[${msg.time}] * ${msg.username} ${action}`;
    messagesEl.appendChild(el);
}

function formatMsgText(text) {
    // Highlight @mentions
    text = text.replace(/@(\w+)/g, '<span style="color:#ffd700">@$1</span>');
    // Basic URL detection
    text = text.replace(
        /(https?:\/\/[^\s<>"]+)/g,
        '<a href="$1" target="_blank" rel="noopener" style="color:#00cfff">$1</a>'
    );
    return text;
}

function escHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')
              .replace(/"/g, '&quot;')
              .replace(/'/g, '&#39;');
}

// ─── Boot / Help Print ────────────────────────────────────────────────────────

function printBoot() {
    const el = document.createElement('div');
    el.className = 'msg-boot';
    el.innerHTML = `
<span style="color:#00ff41;font-weight:700">TermChat v2.0</span> — Terminal-style real-time chat<br>
Type <span style="color:#ffd700">/help</span> to see all commands · Click a username to DM · Use <span style="color:#ffd700">/video &lt;user&gt;</span> for video call<br>
Connected to <span style="color:#00cfff">#global</span> · Live Tracker available at <a href="/tracker" target="_blank" style="color:#00cfff">/tracker</a>
    `;
    messagesEl.prepend(el);
}

function printHelp() {
    const el = document.createElement('div');
    el.className = 'msg-help msg-new';
    el.innerHTML = `
<div class="help-title">◤ TERMINAL CHAT — COMMAND REFERENCE ◥</div>

<div class="help-section">── MESSAGING ─────────────────────────────────────</div>
<div class="help-cmd"><span class="help-cmd-name">/dm &lt;user&gt; &lt;message&gt;</span><span class="help-cmd-desc">Send a private direct message</span></div>
<div class="help-cmd"><span class="help-cmd-name">/me &lt;action&gt;</span><span class="help-cmd-desc">Send an action/emote message</span></div>
<div class="help-cmd"><span class="help-cmd-name">/shrug</span><span class="help-cmd-desc">Send ¯\\_(ツ)_/¯</span></div>
<div class="help-cmd"><span class="help-cmd-name">/lenny</span><span class="help-cmd-desc">Send ( ͡° ͜ʖ ͡°)</span></div>

<div class="help-section">── ROOMS ─────────────────────────────────────────</div>
<div class="help-cmd"><span class="help-cmd-name">/join &lt;room&gt;</span><span class="help-cmd-desc">Join or create a chat room</span></div>
<div class="help-cmd"><span class="help-cmd-name">/leave</span><span class="help-cmd-desc">Leave current room → return to #global</span></div>
<div class="help-cmd"><span class="help-cmd-name">/rooms  /ls</span><span class="help-cmd-desc">List all active rooms</span></div>

<div class="help-section">── USERS ─────────────────────────────────────────</div>
<div class="help-cmd"><span class="help-cmd-name">/users  /online  /who</span><span class="help-cmd-desc">List all online users</span></div>
<div class="help-cmd"><span class="help-cmd-name">/whoami  /id</span><span class="help-cmd-desc">Show your username, room, color</span></div>

<div class="help-section">── VIDEO CALL (WebRTC) ───────────────────────────</div>
<div class="help-cmd"><span class="help-cmd-name">/video &lt;username&gt;</span><span class="help-cmd-desc">Start a video call with a user</span></div>
<div class="help-cmd"><span class="help-cmd-name">/call &lt;username&gt;</span><span class="help-cmd-desc">Alias for /video</span></div>
<div class="help-cmd"><span class="help-cmd-name">/endcall  /hangup</span><span class="help-cmd-desc">End the current video call</span></div>

<div class="help-section">── SYSTEM ────────────────────────────────────────</div>
<div class="help-cmd"><span class="help-cmd-name">/clear  /cls</span><span class="help-cmd-desc">Clear the terminal screen</span></div>
<div class="help-cmd"><span class="help-cmd-name">/time  /date</span><span class="help-cmd-desc">Show current date and time</span></div>
<div class="help-cmd"><span class="help-cmd-name">/tracker  /map</span><span class="help-cmd-desc">Open live location tracker</span></div>
<div class="help-cmd"><span class="help-cmd-name">/help  /?  /h</span><span class="help-cmd-desc">Show this help reference</span></div>

<div class="help-section">── SHORTCUTS ─────────────────────────────────────</div>
<div class="help-cmd"><span class="help-cmd-name">↑ / ↓ Arrow Keys</span><span class="help-cmd-desc">Navigate command history</span></div>
<div class="help-cmd"><span class="help-cmd-name">Click username</span><span class="help-cmd-desc">Auto-fill /dm to that user</span></div>
<div class="help-cmd"><span class="help-cmd-name">@username</span><span class="help-cmd-desc">Mention a user (highlighted)</span></div>
    `;
    messagesEl.appendChild(el);
    scrollToBottom();
}

// ─── Sidebar Rendering ────────────────────────────────────────────────────────

function renderRoomsList(list) {
    roomsList.innerHTML = '';
    list.forEach(r => {
        const el = document.createElement('div');
        el.className = `room-item${r.name === myRoom ? ' active' : ''}`;
        el.innerHTML = `
            <span class="room-hash">#</span>
            <span class="room-name">${escHtml(r.name)}</span>
            <span class="room-count-badge">${r.count}</span>
        `;
        el.addEventListener('click', () => {
            if (r.name !== myRoom) {
                socket.emit('join-room', { room: r.name });
            }
        });
        roomsList.appendChild(el);
    });
}

function renderUsersList(list) {
    usersList.innerHTML = '';
    list.forEach(u => {
        const el = document.createElement('div');
        el.className = 'user-item';
        el.innerHTML = `
            <span class="user-dot" style="color:${u.color};text-shadow:0 0 6px ${u.color}">●</span>
            <span class="user-name-sidebar">${escHtml(u.username)}</span>
            <span class="user-room-badge">#${escHtml(u.room)}</span>
        `;
        // Click to DM
        el.addEventListener('click', () => {
            if (u.username !== myUsername) {
                msgInput.value = `/dm ${u.username} `;
                msgInput.focus();
            }
        });
        usersList.appendChild(el);
    });
}

function updateRoomHeader(room) {
    currentRoomName.textContent = room;
    inputRoomLabel.textContent  = `#${room}`;
    document.title = `#${room} — TermChat`;
}

// ─── Typing Indicator ─────────────────────────────────────────────────────────

function renderTypingIndicator() {
    if (typingUsers.size === 0) {
        typingIndicator.textContent = '';
        return;
    }
    const names = [...typingUsers].join(', ');
    typingIndicator.textContent = `${names} ${typingUsers.size === 1 ? 'is' : 'are'} typing...`;
}

function emitTyping(state) {
    if (state === isTyping) return;
    isTyping = state;
    socket.emit('typing', { typing: state });
}

// ─── Scroll ───────────────────────────────────────────────────────────────────

function scrollToBottom() {
    messagesEl.scrollTop = messagesEl.scrollHeight;
}

// ─── Connection Status ────────────────────────────────────────────────────────

function setConnectionUI(state, text) {
    connectionStatus.className = `status-dot ${state}`;
    connectionText.textContent = text;
}

// ─── Sidebar Tab Toggle ───────────────────────────────────────────────────────

tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
        tabBtns.forEach(b => b.classList.remove('active'));
        tabPanels.forEach(p => p.classList.add('hidden'));
        btn.classList.add('active');
        document.getElementById(btn.dataset.tab).classList.remove('hidden');

        // Refresh users list when switching to users tab
        if (btn.dataset.tab === 'users-tab') {
            socket.emit('get-online');
        }
    });
});

// ═══════════════════════════════════════════════════════════
//  WebRTC VIDEO CALLS
// ═══════════════════════════════════════════════════════════

const ICE_SERVERS = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' },
    ]
};

async function initiateCall(targetUsername) {
    if (inCallWith) {
        appendSystemMessage('You are already in a call. Use /endcall first.');
        return;
    }
    if (callPeer) {
        appendSystemMessage('Already ringing someone. Use /endcall to cancel.');
        return;
    }
    if (targetUsername === myUsername) {
        appendSystemMessage('You cannot call yourself.');
        return;
    }

    // Check WebRTC availability
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        appendSystemMessage('❌ WebRTC not available. Page must be on HTTPS or localhost.');
        return;
    }

    callPeer = targetUsername;

    // ── BUG FIX: Send call-request IMMEDIATELY before getUserMedia ──
    // Camera permission dialogs block JS — if we waited, the other user
    // would never hear the ring until you click "Allow Camera".
    socket.emit('call-request', { to: targetUsername });

    // Show UI instantly
    showVideoUI(targetUsername);
    callStatusText.textContent = 'Ringing...';
    noVideoPlaceholder.classList.remove('hidden');

    // Get camera in background (non-blocking — ring already sent)
    try {
        localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        localVideo.srcObject = localStream;
    } catch (e) {
        appendSystemMessage('⚠️ Camera/mic: ' + e.message + '. Call is still ringing.');
        // Don't abort — call was already sent, continue without local preview
    }
}

async function startWebRTC(peer, isInitiator) {
    inCallWith = peer;

    // Reset ICE queue and remote desc flag for fresh call
    iceCandidateQueue = [];
    remoteDescSet     = false;

    // Ensure local stream — try to get camera if we don't have it
    if (!localStream) {
        try {
            localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
            localVideo.srcObject = localStream;
        } catch (e) {
            appendSystemMessage('⚠️ Camera/mic: ' + e.message + '. Continuing audio-only or no-media mode.');
            // Continue without camera — WebRTC data channel will still work for signaling
        }
    }

    // Close any existing peer connection
    if (peerConnection) {
        peerConnection.close();
        peerConnection = null;
    }

    peerConnection = new RTCPeerConnection(ICE_SERVERS);

    // Add local tracks if we have a stream
    if (localStream) {
        localStream.getTracks().forEach(track => peerConnection.addTrack(track, localStream));
    }

    // Remote stream handler
    peerConnection.ontrack = (event) => {
        if (event.streams && event.streams[0]) {
            remoteVideo.srcObject = event.streams[0];
            noVideoPlaceholder.classList.add('hidden');
            callStatusText.textContent = '🟢 Connected';
        }
    };

    // ICE candidate handler — send to peer
    peerConnection.onicecandidate = (event) => {
        if (event.candidate) {
            socket.emit('ice-candidate', { to: peer, candidate: event.candidate });
        }
    };

    // ICE gathering state log
    peerConnection.onicegatheringstatechange = () => {
        console.log('[WebRTC] ICE gathering:', peerConnection.iceGatheringState);
    };

    // Connection state changes
    peerConnection.onconnectionstatechange = () => {
        const state = peerConnection.connectionState;
        console.log('[WebRTC] Connection state:', state);
        callStatusText.textContent = state;
        if (state === 'connected') {
            callStatusText.textContent = '🟢 Connected';
            noVideoPlaceholder.classList.add('hidden');
        }
        if (state === 'disconnected' || state === 'failed') {
            appendSystemMessage('⚠️ WebRTC connection lost.');
            endCall(false);
        }
    };

    // If we're the caller: create and send offer
    if (isInitiator) {
        const offer = await peerConnection.createOffer({
            offerToReceiveAudio: true,
            offerToReceiveVideo: true
        });
        await peerConnection.setLocalDescription(offer);
        socket.emit('webrtc-offer', { to: peer, offer });
        callStatusText.textContent = 'Connecting...';
    }

    showVideoUI(peer);
}

function showVideoUI(peer) {
    videoPeerName.textContent  = peer;
    videoOverlay.classList.remove('hidden');
}

function closeVideoUI() {
    videoOverlay.classList.add('hidden');
    if (localStream) {
        localStream.getTracks().forEach(t => t.stop());
        localStream = null;
    }
    localVideo.srcObject  = null;
    remoteVideo.srcObject = null;
    if (peerConnection) {
        peerConnection.close();
        peerConnection = null;
    }
    // Reset ICE queue state for next call
    iceCandidateQueue = [];
    remoteDescSet     = false;
    noVideoPlaceholder.classList.remove('hidden');
    isMuted  = false;
    isCamOff = false;
    btnMute.textContent = '🎙️';
    btnCam.textContent  = '📷';
    btnMute.classList.remove('muted');
    btnCam.classList.remove('cam-off');
    callStatusText.textContent = 'Connecting...';
}

function endCall(notify) {
    if (notify && inCallWith) {
        socket.emit('call-ended', { to: inCallWith });
    }
    const peer = inCallWith;
    inCallWith = null;
    callPeer   = null;
    closeVideoUI();
    if (peer) appendSystemMessage(`Call with ${peer} ended.`);
}

// Video call button handlers
btnMute.addEventListener('click', () => {
    if (!localStream) return;
    isMuted = !isMuted;
    localStream.getAudioTracks().forEach(t => { t.enabled = !isMuted; });
    btnMute.textContent = isMuted ? '🔇' : '🎙️';
    btnMute.classList.toggle('muted', isMuted);
});

btnCam.addEventListener('click', () => {
    if (!localStream) return;
    isCamOff = !isCamOff;
    localStream.getVideoTracks().forEach(t => { t.enabled = !isCamOff; });
    btnCam.textContent = isCamOff ? '🚫' : '📷';
    btnCam.classList.toggle('cam-off', isCamOff);
});

btnEndCall.addEventListener('click', () => {
    endCall(true);
});

btnFullscreen.addEventListener('click', () => {
    const container = document.getElementById('video-container');
    if (!document.fullscreenElement) {
        container.requestFullscreen().catch(() => {});
        btnFullscreen.textContent = '⛶';
    } else {
        document.exitFullscreen();
    }
});

// Incoming call: accept/reject
btnAcceptCall.addEventListener('click', async () => {
    incomingOverlay.classList.add('hidden');
    if (!callPeer) return;
    const peer = callPeer;
    socket.emit('call-accepted', { to: peer });
    await startWebRTC(peer, false);
});

btnRejectCall.addEventListener('click', () => {
    incomingOverlay.classList.add('hidden');
    if (callPeer) {
        socket.emit('call-rejected', { to: callPeer });
        callPeer = null;
    }
});

// ═══════════════════════════════════════════════════════════
//  INPUT EVENT HANDLERS
// ═══════════════════════════════════════════════════════════

// Login input
loginInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        const username = loginInput.value.trim();
        if (username.length < 2) {
            showLoginError('Username must be at least 2 characters.');
            return;
        }
        hideLoginError();
        socket.emit('register', { username });
    }
});

function showLoginError(msg) {
    loginError.textContent = msg;
    loginError.classList.remove('hidden');
}

function hideLoginError() {
    loginError.classList.add('hidden');
}

// Message input: send on Enter, command history on arrows
msgInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        handleSend();
        return;
    }

    // Command history navigation
    if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (cmdHistoryIdx < cmdHistory.length - 1) {
            cmdHistoryIdx++;
            msgInput.value = cmdHistory[cmdHistoryIdx] || '';
        }
        return;
    }
    if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (cmdHistoryIdx > 0) {
            cmdHistoryIdx--;
            msgInput.value = cmdHistory[cmdHistoryIdx] || '';
        } else {
            cmdHistoryIdx = -1;
            msgInput.value = '';
        }
        return;
    }
});

// Typing indicator
msgInput.addEventListener('input', () => {
    if (msgInput.value.trim().length > 0) {
        emitTyping(true);
        clearTimeout(typingTimer);
        typingTimer = setTimeout(() => emitTyping(false), 2500);
    } else {
        emitTyping(false);
    }
});

// Send button
sendBtn.addEventListener('click', handleSend);

// Quick join sidebar
quickJoinBtn.addEventListener('click', () => {
    const room = quickJoinInput.value.trim();
    if (room) {
        socket.emit('join-room', { room });
        quickJoinInput.value = '';
    }
});

quickJoinInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') quickJoinBtn.click();
});
