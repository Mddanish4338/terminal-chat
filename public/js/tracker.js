/* ═══════════════════════════════════════════════════════════════════════════
   TERMINAL CHAT — tracker.js
   Original Blinkit-style live location tracker, adapted for /tracker route.
   ═══════════════════════════════════════════════════════════════════════════ */

const AVG_SPEED_KMPH        = 30;
const LOCATION_UPDATE_INTERVAL = 2000;
const HEARTBEAT_INTERVAL    = 15000;

let myRole          = null;
let myLocation      = null;
let partnerLocation = null;
let watchId         = null;
let routingControl  = null;
let heartbeatTimer  = null;
let lastEmitTime    = 0;
let isPartnerConnected = false;
let driverMarker    = null;
let customerMarker  = null;
let accuracyCircle  = null;
let mapCenteredOnce = false;

// DOM
const connectionDot     = document.getElementById('connection-dot');
const connectionText    = document.getElementById('connection-text');
const roleBadge         = document.getElementById('role-badge');
const etaMinutes        = document.getElementById('eta-minutes');
const distanceValue     = document.getElementById('distance-value');
const speedValue        = document.getElementById('speed-value');
const partnerStatusText = document.getElementById('partner-status-text');
const disconnectOverlay = document.getElementById('disconnect-overlay');
const disconnectMsg     = document.getElementById('disconnect-msg');
const roleOverlay       = document.getElementById('role-overlay');
const centerBtn         = document.getElementById('center-btn');
const orderTitle        = document.getElementById('order-title');
const orderSubtitle     = document.getElementById('order-subtitle');
const orderIcon         = document.getElementById('order-icon');

// Map
const map = L.map('map', { zoomControl: true, attributionControl: false })
              .setView([20.5937, 78.9629], 5);

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '© OpenStreetMap'
}).addTo(map);

map.zoomControl.setPosition('bottomright');

// Icons
function createDriverIcon(heading) {
    const rotation = (heading !== null && heading !== undefined) ? heading : 0;
    return L.divIcon({
        className: '',
        html: `<div style="font-size:32px;transform:rotate(${rotation}deg);filter:drop-shadow(0 3px 6px rgba(0,0,0,0.35));transition:transform 0.4s ease;display:flex;align-items:center;justify-content:center;width:40px;height:40px;">🏍️</div>`,
        iconSize: [40, 40], iconAnchor: [20, 20], popupAnchor: [0, -20]
    });
}

function createCustomerIcon() {
    return L.divIcon({
        className: '',
        html: `<div style="display:flex;flex-direction:column;align-items:center;"><div style="font-size:30px;filter:drop-shadow(0 3px 6px rgba(0,0,0,0.35));">🏠</div><div style="width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-top:8px solid #ff4444;margin-top:-2px;"></div></div>`,
        iconSize: [40, 50], iconAnchor: [20, 50], popupAnchor: [0, -50]
    });
}

// Socket
const socket = io({ reconnection: true, reconnectionAttempts: Infinity, reconnectionDelay: 1000 });

socket.on('connect', () => {
    setConnectionStatus('connected', 'Connected');
    if (myRole) socket.emit('register-role', { role: myRole });
    startHeartbeat();
});

socket.on('disconnect', () => {
    setConnectionStatus('disconnected', 'Disconnected');
    stopHeartbeat();
});

socket.on('connect_error', () => {
    setConnectionStatus('reconnecting', 'Reconnecting...');
});

socket.on('reconnect', () => {
    setConnectionStatus('connected', 'Reconnected');
    if (myRole) socket.emit('register-role', { role: myRole });
});

socket.on('role-registered', (data) => { console.log('[R] Role registered:', data); });

socket.on('partner-connected', ({ role }) => {
    isPartnerConnected = true;
    hideDisconnectOverlay();
    updatePartnerStatus(`${role === 'driver' ? '🏍️ Driver' : '🏠 Customer'} is connected`);
});

socket.on('partner-disconnected', ({ role }) => {
    isPartnerConnected = false;
    showDisconnectOverlay(`${role === 'driver' ? 'Driver' : 'Customer'} disconnected.`);
    updatePartnerStatus('Partner disconnected');
    resetInfoPanel();
    if (role === 'driver' && driverMarker) { map.removeLayer(driverMarker); driverMarker = null; }
    else if (role === 'customer' && customerMarker) { map.removeLayer(customerMarker); customerMarker = null; }
    removeRoutingControl();
});

socket.on('receive-location', ({ id, role, latitude, longitude, heading, speed }) => {
    if (role === 'driver') {
        updateDriverMarker(latitude, longitude, heading);
        if (myRole === 'customer') partnerLocation = { latitude, longitude };
    } else if (role === 'customer') {
        updateCustomerMarker(latitude, longitude);
        if (myRole === 'driver') partnerLocation = { latitude, longitude };
    }

    const driverPos  = (myRole === 'driver')  ? myLocation : (role === 'driver'  ? { latitude, longitude } : partnerLocation);
    const customerPos = (myRole === 'customer') ? myLocation : (role === 'customer' ? { latitude, longitude } : partnerLocation);

    if (driverPos && customerPos) updateRouteAndDistance(driverPos, customerPos, speed);

    if (role === 'driver' && speed != null) {
        speedValue.textContent = `${(speed * 3.6).toFixed(0)} km/h`;
    }
});

socket.on('heartbeat-ack', () => {});

// Role selection
function selectRole(role) {
    myRole = role;
    roleOverlay.classList.add('hidden');
    roleBadge.textContent  = role === 'driver' ? '🏍️ Driver' : '🏠 Customer';
    roleBadge.style.background = role === 'driver' ? '#f8c200' : '#1a1a2e';
    roleBadge.style.color      = role === 'driver' ? '#333' : 'white';
    if (role === 'driver') {
        orderTitle.textContent    = 'You are delivering';
        orderSubtitle.textContent = 'Your live location is being shared';
        orderIcon.textContent     = '🏍️';
    } else {
        orderTitle.textContent    = 'Order on the way';
        orderSubtitle.textContent = 'Your delivery partner is heading to you';
        orderIcon.textContent     = '📦';
    }
    socket.emit('register-role', { role });
    startLocationTracking();
}

function initRole() {
    const params      = new URLSearchParams(window.location.search);
    const roleFromURL = params.get('role');
    if (roleFromURL === 'driver' || roleFromURL === 'customer') {
        selectRole(roleFromURL);
    } else {
        roleOverlay.classList.remove('hidden');
    }
}

// Geolocation
function startLocationTracking() {
    if (!navigator.geolocation) { alert('Geolocation not supported.'); return; }
    if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
    watchId = navigator.geolocation.watchPosition(onLocationSuccess, onLocationError, {
        enableHighAccuracy: true, timeout: 10000, maximumAge: 0
    });
}

function onLocationSuccess(position) {
    const { latitude, longitude, accuracy, heading, speed } = position.coords;
    const now = Date.now();
    myLocation = { latitude, longitude, accuracy, heading, speed };

    if (myRole === 'driver')   { updateDriverMarker(latitude, longitude, heading); updateAccuracyCircle(latitude, longitude, accuracy); }
    else if (myRole === 'customer') updateCustomerMarker(latitude, longitude);

    if (!mapCenteredOnce) { map.setView([latitude, longitude], 16); mapCenteredOnce = true; }

    if (now - lastEmitTime >= LOCATION_UPDATE_INTERVAL) {
        socket.emit('send-location', { latitude, longitude, accuracy, heading, speed });
        lastEmitTime = now;
    }

    if (partnerLocation) {
        const driverPos  = myRole === 'driver'   ? myLocation : partnerLocation;
        const customerPos = myRole === 'customer' ? myLocation : partnerLocation;
        updateRouteAndDistance(driverPos, customerPos, speed);
    }
}

function onLocationError(error) {
    let msg = 'Location error';
    if (error.code === 1) msg = 'Permission denied. Enable GPS.';
    if (error.code === 2) msg = 'Location unavailable.';
    if (error.code === 3) msg = 'Location timed out.';
    updatePartnerStatus(msg);
    if (error.code === 2 || error.code === 3) setTimeout(startLocationTracking, 3000);
}

// Markers
function updateDriverMarker(lat, lng, heading) {
    if (driverMarker) { driverMarker.setLatLng([lat, lng]); driverMarker.setIcon(createDriverIcon(heading)); }
    else {
        driverMarker = L.marker([lat, lng], { icon: createDriverIcon(heading), zIndexOffset: 1000 }).addTo(map);
        driverMarker.bindPopup('<b>🏍️ Driver</b><br>Live location');
    }
}

function updateCustomerMarker(lat, lng) {
    if (customerMarker) customerMarker.setLatLng([lat, lng]);
    else {
        customerMarker = L.marker([lat, lng], { icon: createCustomerIcon(), zIndexOffset: 900 }).addTo(map);
        customerMarker.bindPopup('<b>🏠 Your Location</b>');
    }
}

function updateAccuracyCircle(lat, lng, accuracy) {
    if (!accuracy) return;
    if (accuracyCircle) { accuracyCircle.setLatLng([lat, lng]); accuracyCircle.setRadius(accuracy); }
    else {
        accuracyCircle = L.circle([lat, lng], {
            radius: accuracy, className: 'accuracy-circle',
            fillColor: '#f8c200', fillOpacity: 0.12, color: '#f8c200', weight: 1.5, opacity: 0.5
        }).addTo(map);
    }
}

// Routing & Distance
function updateRouteAndDistance(driverPos, customerPos, speed) {
    const distKm = haversineDistance(driverPos.latitude, driverPos.longitude, customerPos.latitude, customerPos.longitude);
    distanceValue.textContent = distKm < 1 ? `${(distKm * 1000).toFixed(0)} m` : `${distKm.toFixed(2)} km`;
    const spd  = (driverPos.speed && driverPos.speed > 0.5) ? driverPos.speed * 3.6 : AVG_SPEED_KMPH;
    const eta  = (distKm / spd) * 60;
    etaMinutes.textContent = eta < 1 ? '<1' : Math.round(eta).toString();
    updateRoutingControl(driverPos, customerPos);
}

let lastRouteUpdateTime = 0;
const ROUTE_UPDATE_INTERVAL = 5000;

function updateRoutingControl(driverPos, customerPos) {
    const now = Date.now();
    if (now - lastRouteUpdateTime < ROUTE_UPDATE_INTERVAL) return;
    lastRouteUpdateTime = now;
    const from = L.latLng(driverPos.latitude, driverPos.longitude);
    const to   = L.latLng(customerPos.latitude, customerPos.longitude);
    if (routingControl) {
        try { routingControl.setWaypoints([from, to]); }
        catch (e) { removeRoutingControl(); createRoutingControl(from, to); }
    } else {
        createRoutingControl(from, to);
    }
}

function createRoutingControl(from, to) {
    try {
        routingControl = L.Routing.control({
            waypoints: [from, to],
            routeWhileDragging: false, addWaypoints: false,
            draggableWaypoints: false, fitSelectedRoutes: false,
            show: false, collapsible: false,
            createMarker: () => null,
            lineOptions: {
                styles: [
                    { color: '#1a1a2e', weight: 5, opacity: 0.15 },
                    { color: '#f8c200', weight: 4, opacity: 1, dashArray: '1, 8' }
                ],
                extendToWaypoints: false, missingRouteTolerance: 0
            },
            router: L.Routing.osrmv1({
                serviceUrl: 'https://router.project-osrm.org/route/v1',
                profile: 'driving', useHints: false
            })
        }).addTo(map);

        routingControl.on('routesfound', (e) => {
            const s = e.routes[0].summary;
            distanceValue.textContent = s.totalDistance < 1000 ? `${s.totalDistance.toFixed(0)} m` : `${(s.totalDistance / 1000).toFixed(2)} km`;
            etaMinutes.textContent    = Math.round(s.totalTime / 60) < 1 ? '<1' : Math.round(s.totalTime / 60).toString();
        });

        routingControl.on('routingerror', (e) => { console.warn('[Route] Error:', e.error?.message); });
    } catch (e) {
        console.error('[Route] Failed:', e);
    }
}

function removeRoutingControl() {
    if (routingControl) {
        try { map.removeControl(routingControl); } catch (e) {}
        routingControl = null;
    }
}

// Haversine
function haversineDistance(lat1, lon1, lat2, lon2) {
    const R    = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a    = Math.sin(dLat/2)**2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon/2)**2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function toRad(deg) { return deg * Math.PI / 180; }

// Heartbeat
function startHeartbeat() {
    stopHeartbeat();
    heartbeatTimer = setInterval(() => { if (socket.connected) socket.emit('heartbeat'); }, HEARTBEAT_INTERVAL);
}

function stopHeartbeat() {
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
}

// UI helpers
function setConnectionStatus(state, text) {
    connectionDot.className    = state;
    connectionText.textContent = text;
}

function showDisconnectOverlay(msg) {
    disconnectMsg.textContent = msg || 'Waiting...';
    disconnectOverlay.classList.remove('hidden');
}

function hideDisconnectOverlay() { disconnectOverlay.classList.add('hidden'); }

function updatePartnerStatus(msg) { partnerStatusText.textContent = msg; }

function resetInfoPanel() {
    etaMinutes.textContent   = '--';
    distanceValue.textContent = '-- km';
    speedValue.textContent    = '-- km/h';
}

centerBtn.addEventListener('click', () => {
    if (myLocation && partnerLocation) {
        map.fitBounds(L.latLngBounds([myLocation.latitude, myLocation.longitude], [partnerLocation.latitude, partnerLocation.longitude]), { padding: [60, 60] });
    } else if (myLocation) {
        map.setView([myLocation.latitude, myLocation.longitude], 16);
    }
});

document.addEventListener('visibilitychange', () => {
    if (!document.hidden && myRole) { startLocationTracking(); if (socket.disconnected) socket.connect(); }
});

window.addEventListener('online',  () => { if (socket.disconnected) socket.connect(); });
window.addEventListener('offline', () => setConnectionStatus('disconnected', 'No Internet'));
window.addEventListener('beforeunload', () => {
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    stopHeartbeat();
});

initRole();
