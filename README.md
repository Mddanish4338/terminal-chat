# TermChat v2.0 — Terminal-Style Real-Time Chat

A WhatsApp-like real-time chat app with a hacker terminal aesthetic, built on top of the Blinkit Live Location Tracker project.

```
 ████████╗███████╗██████╗ ███╗   ███╗
    ██╔══╝██╔════╝██╔══██╗████╗ ████║
    ██║   █████╗  ██████╔╝██╔████╔██║
    ██║   ██╔══╝  ██╔══██╗██║╚██╔╝██║
    ██║   ███████╗██║  ██║██║ ╚═╝ ██║
    ╚═╝   ╚══════╝╚═╝  ╚═╝╚═╝     ╚═╝
```

## Features

| Feature | Description |
|---|---|
| **Terminal UI** | Matrix/hacker green-on-black aesthetic with CRT scanlines |
| **Group Chat** | Public rooms — join/create with `/join <room>` |
| **Direct Messages** | Private 1-on-1 DMs via `/dm <user> <message>` |
| **WebRTC Video Calls** | Peer-to-peer video calling via `/video <user>` |
| **Typing Indicators** | See when others are typing |
| **Command History** | Arrow up/down to navigate past commands |
| **Live Location Tracker** | Original Blinkit tracker at `/tracker` |
| **@Mentions** | Highlight when someone @mentions you |
| **Online Users Sidebar** | See who's online and what room they're in |

---

## Setup

```bash
# 1. Install dependencies
npm install

# 2. Start the server
npm start

# 3. Open in browser
# Chat:    http://localhost:3000
# Tracker: http://localhost:3000/tracker
```

---

## Terminal Commands

### Messaging
| Command | Description |
|---|---|
| `/dm <user> <message>` | Send a private direct message |
| `/me <action>` | Send an action message (*user does something*) |
| `/shrug` | Send ¯\_(ツ)_/¯ |
| `/lenny` | Send ( ͡° ͜ʖ ͡°) |

### Rooms (Group Chat)
| Command | Description |
|---|---|
| `/join <room>` | Join or create a chat room |
| `/leave` | Leave current room → back to #global |
| `/rooms` | List all active rooms |

### Users
| Command | Description |
|---|---|
| `/users` or `/online` or `/who` | List all online users |
| `/whoami` | Show your username, room, color |

### Video Calls (WebRTC)
| Command | Description |
|---|---|
| `/video <username>` | Start a video call |
| `/call <username>` | Alias for /video |
| `/endcall` or `/hangup` | End current call |

### System
| Command | Description |
|---|---|
| `/clear` or `/cls` | Clear the terminal |
| `/time` | Show current date/time |
| `/tracker` or `/map` | Open live location tracker |
| `/help` or `/?` | Show command reference |

### Keyboard Shortcuts
- **↑ / ↓** — Navigate command history
- **Click a username** — Auto-fill `/dm` to that user
- **@username** — Mention a user (highlighted in gold)

---

## Architecture

```
terminal-chat/
├── app.js                  # Express + Socket.IO server
├── package.json
├── views/
│   ├── index.ejs           # Terminal chat page
│   └── tracker.ejs         # Live location tracker page
└── public/
    ├── css/
    │   ├── style.css       # Terminal theme
    │   └── tracker.css     # Tracker styles
    └── js/
        ├── script.js       # Chat client (WebRTC + commands)
        └── tracker.js      # Live location tracker client
```

### WebRTC Flow
```
Caller                          Server                         Callee
  |--- /video <user> -----------> emit call-request -----------> |
  |                                                         incoming-call UI
  |<-- call-accepted ------------ emit call-accepted ----------- |
  |--- create offer (WebRTC) ---> relay webrtc-offer ----------> |
  |                               relay webrtc-answer <--------- |
  |<-- setRemoteDescription                                       |
  |--- ICE candidates <---------> relay ice-candidate <---------> |
  |======= Peer-to-Peer video stream established ================|
```

---

## Tech Stack

- **Backend**: Node.js, Express, Socket.IO
- **Frontend**: Vanilla JS, EJS templates
- **Maps**: Leaflet.js + Leaflet Routing Machine + OSRM
- **Video**: WebRTC (native browser API) with STUN servers
- **Fonts**: JetBrains Mono, Fira Code (Google Fonts)

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | Server port |
