// ═══════════════════════════════════════════════════════════════════════════
//  TERMINAL CHAT — app.js
//  Features: Real-time chat, Group rooms, Direct messages,
//             WebRTC video signaling, Live location tracking
// ═══════════════════════════════════════════════════════════════════════════

const express    = require('express');
const app        = express();
const http       = require('http');
const path       = require('path');
const socketio   = require('socket.io');
const server     = http.createServer(app);
const io         = socketio(server, {
    cors: { origin: '*' },
    pingTimeout: 60000,
    pingInterval: 25000,
});

app.set('view engine', 'ejs');
app.use(express.static(path.join(__dirname, 'public')));

// ─── In-memory state ─────────────────────────────────────────────────────────

// users: Map<socketId, { username, room, color, joinedAt, socketId }>
const users = new Map();

// rooms: Map<roomName, Set<socketId>>
const rooms = new Map();
rooms.set('global', new Set()); // default public room

// locationUsers: from original tracker
const locationUsers = {};

// ─── Helpers ──────────────────────────────────────────────────────────────────

const COLORS = [
    '#00ff41', '#00cfff', '#ff6b6b', '#ffd700', '#ff79c6',
    '#bd93f9', '#50fa7b', '#ffb86c', '#8be9fd', '#f1fa8c'
];

function randomColor() {
    return COLORS[Math.floor(Math.random() * COLORS.length)];
}

function getUserByUsername(username) {
    for (const [, u] of users) {
        if (u.username.toLowerCase() === username.toLowerCase()) return u;
    }
    return null;
}

function getRoomList() {
    const list = [];
    for (const [name, members] of rooms) {
        list.push({ name, count: members.size });
    }
    return list;
}

function getRoomUsers(roomName) {
    const room = rooms.get(roomName);
    if (!room) return [];
    return [...room].map(sid => users.get(sid)).filter(Boolean);
}

function timestamp() {
    return new Date().toLocaleTimeString('en-US', { hour12: false });
}

function systemMsg(text) {
    return { type: 'system', text, time: timestamp() };
}

// ─── Socket.IO ────────────────────────────────────────────────────────────────

io.on('connection', (socket) => {
    console.log(`[+] Socket connected: ${socket.id}`);

    // ── REGISTER USERNAME ────────────────────────────────────────────────────
    socket.on('register', ({ username }) => {
        if (!username || username.trim().length < 2) {
            socket.emit('error-msg', 'Username must be at least 2 characters.');
            return;
        }
        const clean = username.trim().replace(/[^a-zA-Z0-9_\-\.]/g, '').slice(0, 20);
        if (!clean) {
            socket.emit('error-msg', 'Invalid username. Use letters, numbers, _ - . only.');
            return;
        }

        // ── BUG FIX: Handle reconnect ──────────────────────────────────────────
        // If this socket is already registered (page refresh / reconnect),
        // clean up the old entry first.
        if (users.has(socket.id)) {
            const existing = users.get(socket.id);
            const oldRoom  = existing.room;
            if (rooms.has(oldRoom)) {
                rooms.get(oldRoom).delete(socket.id);
            }
            users.delete(socket.id);
        }

        // If the username is taken by a DIFFERENT socket — reject
        const existingByName = getUserByUsername(clean);
        if (existingByName && existingByName.socketId !== socket.id) {
            // Check if that socket is still truly connected
            const otherSocket = io.sockets.sockets.get(existingByName.socketId);
            if (otherSocket && otherSocket.connected) {
                socket.emit('error-msg', `Username "${clean}" is already taken. Try another.`);
                return;
            } else {
                // Other socket is gone — clean up stale entry and allow takeover
                const staleRoom = existingByName.room;
                if (rooms.has(staleRoom)) rooms.get(staleRoom).delete(existingByName.socketId);
                users.delete(existingByName.socketId);
                console.log(`[R] Cleaned up stale entry for ${clean}`);
            }
        }

        const user = {
            username: clean,
            room: 'global',
            color: randomColor(),
            joinedAt: Date.now(),
            socketId: socket.id
        };
        users.set(socket.id, user);

        socket.join('global');
        rooms.get('global').add(socket.id);

        socket.emit('registered', { username: clean, color: user.color, room: 'global' });

        io.to('global').emit('message', {
            type: 'system',
            text: `${clean} joined #global`,
            time: timestamp()
        });

        io.to('global').emit('room-users', { room: 'global', users: getRoomUsers('global') });
        io.emit('online-count', users.size);
        io.emit('rooms-list', getRoomList());

        console.log(`[R] Registered: ${clean} (${socket.id})`);
    });

    // ── CHAT MESSAGE ─────────────────────────────────────────────────────────
    socket.on('chat-message', ({ text }) => {
        const user = users.get(socket.id);
        if (!user || !text || !text.trim()) return;

        const msg = {
            type: 'chat',
            username: user.username,
            color: user.color,
            text: text.trim().slice(0, 2000),
            room: user.room,
            time: timestamp()
        };

        io.to(user.room).emit('message', msg);
    });

    // ── DIRECT MESSAGE ───────────────────────────────────────────────────────
    socket.on('direct-message', ({ to, text }) => {
        const sender = users.get(socket.id);
        if (!sender || !text || !text.trim()) return;

        const target = getUserByUsername(to);
        if (!target) {
            socket.emit('message', systemMsg(`User "${to}" not found or offline.`));
            return;
        }
        if (target.socketId === socket.id) {
            socket.emit('message', systemMsg('You cannot DM yourself.'));
            return;
        }

        const msg = {
            type: 'dm',
            username: sender.username,
            color: sender.color,
            to: target.username,
            text: text.trim().slice(0, 2000),
            time: timestamp()
        };

        io.to(target.socketId).emit('message', { ...msg, incoming: true });
        socket.emit('message', { ...msg, incoming: false });
    });

    // ── JOIN ROOM ────────────────────────────────────────────────────────────
    socket.on('join-room', ({ room }) => {
        const user = users.get(socket.id);
        if (!user) return;

        const clean = room.trim().replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 30);
        if (!clean) {
            socket.emit('message', systemMsg('Invalid room name.'));
            return;
        }

        const oldRoom = user.room;
        socket.leave(oldRoom);
        if (rooms.has(oldRoom)) {
            rooms.get(oldRoom).delete(socket.id);
            if (rooms.get(oldRoom).size === 0 && oldRoom !== 'global') {
                rooms.delete(oldRoom);
            } else {
                io.to(oldRoom).emit('message', systemMsg(`${user.username} left #${oldRoom}`));
                io.to(oldRoom).emit('room-users', { room: oldRoom, users: getRoomUsers(oldRoom) });
            }
        }

        if (!rooms.has(clean)) rooms.set(clean, new Set());

        socket.join(clean);
        rooms.get(clean).add(socket.id);
        user.room = clean;

        socket.emit('room-joined', { room: clean });
        socket.emit('message', systemMsg(`You joined #${clean}`));

        io.to(clean).emit('message', systemMsg(`${user.username} joined #${clean}`));
        io.to(clean).emit('room-users', { room: clean, users: getRoomUsers(clean) });
        io.emit('rooms-list', getRoomList());
    });

    // ── LIST ROOMS ───────────────────────────────────────────────────────────
    socket.on('get-rooms', () => {
        socket.emit('rooms-list', getRoomList());
    });

    // ── LIST ONLINE USERS ────────────────────────────────────────────────────
    socket.on('get-online', () => {
        const list = [...users.values()].map(u => ({
            username: u.username,
            color: u.color,
            room: u.room
        }));
        socket.emit('online-list', list);
    });

    // ── TYPING INDICATOR ─────────────────────────────────────────────────────
    socket.on('typing', ({ typing }) => {
        const user = users.get(socket.id);
        if (!user) return;
        socket.to(user.room).emit('typing', { username: user.username, typing });
    });

    // ═════════════════════════════════════════════════════════════════════════
    //  WebRTC VIDEO CALL SIGNALING
    // ═════════════════════════════════════════════════════════════════════════

    socket.on('call-request', ({ to }) => {
        const caller = users.get(socket.id);
        if (!caller) return;
        const target = getUserByUsername(to);
        if (!target) {
            socket.emit('message', systemMsg(`User "${to}" not found.`));
            return;
        }
        io.to(target.socketId).emit('incoming-call', {
            from: caller.username,
            fromId: socket.id,
            color: caller.color
        });
        socket.emit('message', systemMsg(`Calling ${target.username}... Ring ring 📞`));
    });

    socket.on('call-accepted', ({ to }) => {
        const accepter = users.get(socket.id);
        if (!accepter) return;
        const target = getUserByUsername(to);
        if (!target) return;
        io.to(target.socketId).emit('call-accepted', {
            from: accepter.username,
            fromId: socket.id
        });
    });

    socket.on('call-rejected', ({ to }) => {
        const rejecter = users.get(socket.id);
        if (!rejecter) return;
        const target = getUserByUsername(to);
        if (target) {
            io.to(target.socketId).emit('call-rejected', { from: rejecter.username });
        }
        socket.emit('message', systemMsg(`You declined the call from ${to}.`));
    });

    socket.on('call-ended', ({ to }) => {
        const ender = users.get(socket.id);
        if (!ender) return;
        const target = getUserByUsername(to);
        if (target) io.to(target.socketId).emit('call-ended', { from: ender.username });
    });

    socket.on('webrtc-offer', ({ to, offer }) => {
        const target = getUserByUsername(to);
        if (target) {
            io.to(target.socketId).emit('webrtc-offer', {
                from: users.get(socket.id)?.username,
                fromId: socket.id,
                offer
            });
        }
    });

    socket.on('webrtc-answer', ({ to, answer }) => {
        const target = getUserByUsername(to);
        if (target) {
            io.to(target.socketId).emit('webrtc-answer', {
                from: users.get(socket.id)?.username,
                answer
            });
        }
    });

    socket.on('ice-candidate', ({ to, candidate }) => {
        const target = getUserByUsername(to);
        if (target) {
            io.to(target.socketId).emit('ice-candidate', { candidate });
        }
    });

    // ═════════════════════════════════════════════════════════════════════════
    //  LIVE LOCATION TRACKING (original Blinkit tracker)
    // ═════════════════════════════════════════════════════════════════════════

    socket.on('register-role', ({ role }) => {
        if (role !== 'driver' && role !== 'customer') return;
        locationUsers[socket.id] = {
            role, latitude: null, longitude: null, connectedAt: Date.now()
        };

        for (const [sid, u] of Object.entries(locationUsers)) {
            if (sid !== socket.id && u.role !== role) {
                socket.emit('partner-connected', { role: u.role });
                io.to(sid).emit('partner-connected', { role });
                if (u.latitude !== null) {
                    socket.emit('receive-location', {
                        id: sid, role: u.role,
                        latitude: u.latitude, longitude: u.longitude
                    });
                }
                break;
            }
        }
        socket.emit('role-registered', { role, socketId: socket.id });
    });

    socket.on('send-location', (data) => {
        const u = locationUsers[socket.id];
        if (!u) return;
        Object.assign(u, data, { timestamp: Date.now() });
        const payload = { id: socket.id, role: u.role, ...data };
        const otherRole = u.role === 'driver' ? 'customer' : 'driver';
        for (const [sid, other] of Object.entries(locationUsers)) {
            if (sid !== socket.id && other.role === otherRole) {
                io.to(sid).emit('receive-location', payload);
                break;
            }
        }
        socket.emit('location-ack', { timestamp: u.timestamp });
    });

    socket.on('heartbeat', () => {
        if (locationUsers[socket.id]) locationUsers[socket.id].lastHeartbeat = Date.now();
        socket.emit('heartbeat-ack');
    });

    // ─── DISCONNECT ───────────────────────────────────────────────────────────
    socket.on('disconnect', (reason) => {
        const user = users.get(socket.id);
        if (user) {
            const room = user.room;
            if (rooms.has(room)) {
                rooms.get(room).delete(socket.id);
                if (rooms.get(room).size === 0 && room !== 'global') {
                    rooms.delete(room);
                } else {
                    io.to(room).emit('message', systemMsg(`${user.username} disconnected`));
                    io.to(room).emit('room-users', { room, users: getRoomUsers(room) });
                }
            }
            users.delete(socket.id);
            io.emit('online-count', users.size);
            io.emit('rooms-list', getRoomList());
        }

        if (locationUsers[socket.id]) {
            const locRole = locationUsers[socket.id].role;
            const otherRole = locRole === 'driver' ? 'customer' : 'driver';
            for (const [sid, other] of Object.entries(locationUsers)) {
                if (sid !== socket.id && other.role === otherRole) {
                    io.to(sid).emit('partner-disconnected', { role: locRole, reason });
                    break;
                }
            }
            delete locationUsers[socket.id];
        }

        console.log(`[-] Disconnected: ${socket.id} (${reason})`);
    });
});

// ─── Routes ───────────────────────────────────────────────────────────────────

app.get('/', (req, res) => res.render('index'));
app.get('/tracker', (req, res) => res.render('tracker'));
app.get('/status', (req, res) => {
    res.json({
        onlineUsers: users.size,
        rooms: getRoomList(),
        locationUsers: Object.keys(locationUsers).length
    });
});

// ─── Start ────────────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`\n╔══════════════════════════════════════════════╗`);
    console.log(`║   TERMINAL CHAT  —  Running on port ${PORT}     ║`);
    console.log(`╠══════════════════════════════════════════════╣`);
    console.log(`║   Chat  : http://localhost:${PORT}/               ║`);
    console.log(`║  Tracker: http://localhost:${PORT}/tracker        ║`);
    console.log(`╚══════════════════════════════════════════════╝\n`);
});
