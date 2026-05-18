// worker.js
// CLOUDFLARE WORKER - BACKEND API untuk Tracking Record System

// ==================== KONFIGURASI ====================
const CONFIG = {
    // Google Sheets API (opsional, bisa pakai KV juga)
    GOOGLE_SHEETS_WEBHOOK: env.GOOGLE_SHEETS_WEBHOOK || '',
    
    // Auth
    JWT_SECRET: env.JWT_SECRET || 'tracking-record-secret-key-change-me',
    API_KEY: env.API_KEY || 'tracking-record-2024',
    
    // Rate limiting
    RATE_LIMIT: 100, // requests per minute per IP
    RATE_LIMIT_WINDOW: 60000, // 1 minute
    
    // CORS
    ALLOWED_ORIGINS: [
        'https://tracking-record.pages.dev',
        'https://localhost:3000',
        'http://localhost:3000',
        'https://*.vercel.app'
    ]
};

// ==================== ROUTES ====================
const routes = {
    // Tracking endpoints
    'POST /api/tracking/start': handleStartTracking,
    'POST /api/tracking/stop': handleStopTracking,
    'POST /api/tracking/sync': handleSyncTracking,
    'GET /api/tracking/session/:sessionId': handleGetSession,
    'GET /api/tracking/user/:userId': handleGetUserSessions,
    
    // Position endpoints
    'POST /api/position/batch': handleBatchPosition,
    'POST /api/position/single': handleSinglePosition,
    'GET /api/position/live/:sessionId': handleLivePosition,
    
    // Auth endpoints
    'POST /api/auth/login': handleLogin,
    'POST /api/auth/verify': handleVerify,
    'GET /api/auth/me': handleGetMe,
    
    // Export endpoints
    'GET /api/export/gpx/:sessionId': handleExportGPX,
    'GET /api/export/json/:sessionId': handleExportJSON,
    'GET /api/export/csv/:sessionId': handleExportCSV,
    
    // Analytics endpoints
    'GET /api/analytics/session/:sessionId': handleSessionAnalytics,
    'GET /api/analytics/heatmap/:userId': handleHeatmap,
    
    // Health check
    'GET /api/health': handleHealth
};

// ==================== MAIN HANDLER ====================
addEventListener('fetch', event => {
    event.respondWith(handleRequest(event.request));
});

async function handleRequest(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    
    // CORS preflight
    if (method === 'OPTIONS') {
        return handleCORS();
    }
    
    // Rate limiting
    const rateLimitResult = await checkRateLimit(request);
    if (!rateLimitResult.allowed) {
        return jsonResponse({ error: 'Too many requests', limit: CONFIG.RATE_LIMIT }, 429);
    }
    
    // Find matching route
    for (const [routePattern, handler] of Object.entries(routes)) {
        const [routeMethod, routePath] = routePattern.split(' ');
        
        if (method !== routeMethod) continue;
        
        const match = matchRoute(routePath, path);
        if (match) {
            // Verify auth untuk endpoint yang membutuhkan auth (kecuali login dan health)
            const requiresAuth = !routePath.includes('/auth/login') && 
                                 !routePath.includes('/auth/verify') && 
                                 !routePath.includes('/health');
            
            if (requiresAuth) {
                const authResult = await verifyAuth(request);
                if (!authResult.valid) {
                    return jsonResponse({ error: 'Unauthorized', message: authResult.message }, 401);
                }
                request.user = authResult.user;
            }
            
            const response = await handler(request, match.params);
            return addCORSHeaders(response);
        }
    }
    
    return jsonResponse({ error: 'Not Found' }, 404);
}

// ==================== TRACKING HANDLERS ====================

/**
 * Start tracking session
 */
async function handleStartTracking(request) {
    try {
        const body = await request.json();
        const { userId, deviceId, sessionName } = body;
        const sessionId = generateSessionId();
        
        const session = {
            session_id: sessionId,
            user_id: userId,
            device_id: deviceId,
            session_name: sessionName || `Tracking ${new Date().toLocaleString()}`,
            start_time: Date.now(),
            end_time: null,
            total_distance: 0,
            total_points: 0,
            status: 'ACTIVE',
            created_at: Date.now()
        };
        
        // Save to KV
        await saveToKV(`session:${sessionId}`, session);
        await saveToKV(`user:sessions:${userId}`, sessionId, { append: true });
        
        return jsonResponse({
            success: true,
            session_id: sessionId,
            session: session
        });
        
    } catch (error) {
        console.error('Error start tracking:', error);
        return jsonResponse({ error: error.message }, 500);
    }
}

/**
 * Stop tracking session
 */
async function handleStopTracking(request) {
    try {
        const body = await request.json();
        const { sessionId, totalDistance, totalPoints } = body;
        
        const session = await getFromKV(`session:${sessionId}`);
        if (!session) {
            return jsonResponse({ error: 'Session not found' }, 404);
        }
        
        session.end_time = Date.now();
        session.total_distance = totalDistance || session.total_distance;
        session.total_points = totalPoints || session.total_points;
        session.status = 'COMPLETED';
        
        await saveToKV(`session:${sessionId}`, session);
        
        // Save to Google Sheets (optional)
        if (CONFIG.GOOGLE_SHEETS_WEBHOOK) {
            await saveToGoogleSheets('tracking_sessions', session);
        }
        
        return jsonResponse({
            success: true,
            session: session
        });
        
    } catch (error) {
        console.error('Error stop tracking:', error);
        return jsonResponse({ error: error.message }, 500);
    }
}

/**
 * Sync batch tracking data
 */
async function handleSyncTracking(request) {
    try {
        const body = await request.json();
        const { sessionId, positions, batchId } = body;
        
        if (!positions || !positions.length) {
            return jsonResponse({ error: 'No positions to sync' }, 400);
        }
        
        // Validate session
        const session = await getFromKV(`session:${sessionId}`);
        if (!session) {
            return jsonResponse({ error: 'Session not found' }, 404);
        }
        
        // Process each position
        const processedPositions = [];
        for (const pos of positions) {
            const processed = {
                id: generatePointId(),
                session_id: sessionId,
                user_id: session.user_id,
                lat: pos.lat,
                lng: pos.lng,
                accuracy: pos.accuracy || 0,
                speed: pos.speed || 0,
                heading: pos.heading || 0,
                altitude: pos.altitude || 0,
                timestamp: pos.timestamp || Date.now(),
                source: pos.source || 'gps'
            };
            
            // Save to KV (store last 100 positions for live tracking)
            await saveToKV(`session:points:${sessionId}`, processed, { 
                maxItems: 100,
                fifo: true 
            });
            
            // Save to permanent storage (Google Sheets or R2)
            if (CONFIG.GOOGLE_SHEETS_WEBHOOK) {
                await saveToGoogleSheets('tracking_logs', processed);
            }
            
            processedPositions.push(processed);
        }
        
        // Update session stats
        session.total_points += positions.length;
        await saveToKV(`session:${sessionId}`, session);
        
        return jsonResponse({
            success: true,
            batch_id: batchId,
            processed: processedPositions.length,
            session: {
                total_points: session.total_points,
                status: session.status
            }
        });
        
    } catch (error) {
        console.error('Error sync tracking:', error);
        return jsonResponse({ error: error.message }, 500);
    }
}

/**
 * Get session by ID
 */
async function handleGetSession(request, params) {
    try {
        const { sessionId } = params;
        const session = await getFromKV(`session:${sessionId}`);
        
        if (!session) {
            return jsonResponse({ error: 'Session not found' }, 404);
        }
        
        // Check authorization
        if (request.user.userId !== session.user_id && request.user.role !== 'admin') {
            return jsonResponse({ error: 'Forbidden' }, 403);
        }
        
        // Get recent points
        const points = await getFromKV(`session:points:${sessionId}`, { getAll: true });
        
        return jsonResponse({
            success: true,
            session: session,
            recent_points: points || [],
            total_points: session.total_points
        });
        
    } catch (error) {
        console.error('Error get session:', error);
        return jsonResponse({ error: error.message }, 500);
    }
}

/**
 * Get user sessions
 */
async function handleGetUserSessions(request, params) {
    try {
        const { userId } = params;
        
        // Check authorization
        if (request.user.userId !== userId && request.user.role !== 'admin') {
            return jsonResponse({ error: 'Forbidden' }, 403);
        }
        
        const sessionIds = await getFromKV(`user:sessions:${userId}`, { getAll: true });
        
        if (!sessionIds || !sessionIds.length) {
            return jsonResponse({ sessions: [] });
        }
        
        // Get all sessions
        const sessions = [];
        for (const sessionId of sessionIds) {
            const session = await getFromKV(`session:${sessionId}`);
            if (session) {
                sessions.push(session);
            }
        }
        
        // Sort by start time desc
        sessions.sort((a, b) => b.start_time - a.start_time);
        
        return jsonResponse({
            success: true,
            user_id: userId,
            sessions: sessions,
            total: sessions.length
        });
        
    } catch (error) {
        console.error('Error get user sessions:', error);
        return jsonResponse({ error: error.message }, 500);
    }
}

/**
 * Live position (streaming)
 */
async function handleLivePosition(request, params) {
    try {
        const { sessionId } = params;
        const session = await getFromKV(`session:${sessionId}`);
        
        if (!session) {
            return jsonResponse({ error: 'Session not found' }, 404);
        }
        
        // Get latest position
        const latestPos = await getFromKV(`session:latest:${sessionId}`);
        
        return jsonResponse({
            success: true,
            session_id: sessionId,
            position: latestPos,
            status: session.status,
            last_update: latestPos?.timestamp || null
        });
        
    } catch (error) {
        console.error('Error live position:', error);
        return jsonResponse({ error: error.message }, 500);
    }
}

/**
 * Batch position upload (optimal untuk offline sync)
 */
async function handleBatchPosition(request) {
    try {
        const body = await request.json();
        const { sessionId, batch } = body;
        
        if (!batch || !batch.length) {
            return jsonResponse({ error: 'Empty batch' }, 400);
        }
        
        const results = [];
        for (const pos of batch) {
            const result = await savePosition(sessionId, pos, request.user);
            results.push(result);
        }
        
        return jsonResponse({
            success: true,
            processed: results.length,
            results: results
        });
        
    } catch (error) {
        console.error('Error batch position:', error);
        return jsonResponse({ error: error.message }, 500);
    }
}

/**
 * Single position upload
 */
async function handleSinglePosition(request) {
    try {
        const body = await request.json();
        const { sessionId, position } = body;
        
        const result = await savePosition(sessionId, position, request.user);
        
        return jsonResponse({
            success: true,
            position_id: result.id,
            session_id: sessionId
        });
        
    } catch (error) {
        console.error('Error single position:', error);
        return jsonResponse({ error: error.message }, 500);
    }
}

// ==================== AUTH HANDLERS ====================

/**
 * User login
 */
async function handleLogin(request) {
    try {
        const body = await request.json();
        const { username, password, deviceId } = body;
        
        // Authenticate user (contoh sederhana)
        // Di production, gunakan database/user store
        const user = await authenticateUser(username, password);
        
        if (!user) {
            return jsonResponse({ error: 'Invalid credentials' }, 401);
        }
        
        // Generate token
        const token = await generateJWT({
            userId: user.id,
            username: user.username,
            role: user.role,
            deviceId: deviceId
        });
        
        // Save session
        await saveToKV(`user:session:${user.id}`, {
            token: token,
            deviceId: deviceId,
            loginTime: Date.now()
        });
        
        return jsonResponse({
            success: true,
            token: token,
            user: {
                id: user.id,
                username: user.username,
                name: user.name,
                role: user.role
            }
        });
        
    } catch (error) {
        console.error('Error login:', error);
        return jsonResponse({ error: error.message }, 500);
    }
}

/**
 * Verify token
 */
async function handleVerify(request) {
    try {
        const authHeader = request.headers.get('Authorization');
        const token = authHeader && authHeader.split(' ')[1];
        
        if (!token) {
            return jsonResponse({ valid: false, error: 'No token provided' }, 401);
        }
        
        const payload = await verifyJWT(token);
        
        return jsonResponse({
            valid: true,
            user: payload
        });
        
    } catch (error) {
        return jsonResponse({ valid: false, error: error.message }, 401);
    }
}

/**
 * Get current user info
 */
async function handleGetMe(request) {
    return jsonResponse({
        success: true,
        user: request.user
    });
}

// ==================== EXPORT HANDLERS ====================

/**
 * Export to GPX format
 */
async function handleExportGPX(request, params) {
    try {
        const { sessionId } = params;
        const points = await getAllSessionPoints(sessionId);
        
        let gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Tracking Record Engine">
  <trk>
    <name>Session ${sessionId}</name>
    <trkseg>`;
        
        for (const point of points) {
            gpx += `
      <trkpt lat="${point.lat}" lon="${point.lng}">
        <time>${new Date(point.timestamp).toISOString()}</time>
        <speed>${point.speed || 0}</speed>
        <hdop>${point.accuracy || 0}</hdop>
      </trkpt>`;
        }
        
        gpx += `
    </trkseg>
  </trk>
</gpx>`;
        
        return new Response(gpx, {
            headers: {
                'Content-Type': 'application/gpx+xml',
                'Content-Disposition': `attachment; filename="tracking_${sessionId}.gpx"`
            }
        });
        
    } catch (error) {
        console.error('Error export GPX:', error);
        return jsonResponse({ error: error.message }, 500);
    }
}

/**
 * Export to JSON
 */
async function handleExportJSON(request, params) {
    try {
        const { sessionId } = params;
        const session = await getFromKV(`session:${sessionId}`);
        const points = await getAllSessionPoints(sessionId);
        
        const exportData = {
            session: session,
            points: points,
            export_date: Date.now(),
            version: '1.0'
        };
        
        return new Response(JSON.stringify(exportData, null, 2), {
            headers: {
                'Content-Type': 'application/json',
                'Content-Disposition': `attachment; filename="tracking_${sessionId}.json"`
            }
        });
        
    } catch (error) {
        console.error('Error export JSON:', error);
        return jsonResponse({ error: error.message }, 500);
    }
}

/**
 * Export to CSV
 */
async function handleExportCSV(request, params) {
    try {
        const { sessionId } = params;
        const points = await getAllSessionPoints(sessionId);
        
        let csv = 'lat,lng,accuracy,speed,heading,altitude,timestamp\n';
        
        for (const point of points) {
            csv += `${point.lat},${point.lng},${point.accuracy || 0},${point.speed || 0},${point.heading || 0},${point.altitude || 0},${point.timestamp}\n`;
        }
        
        return new Response(csv, {
            headers: {
                'Content-Type': 'text/csv',
                'Content-Disposition': `attachment; filename="tracking_${sessionId}.csv"`
            }
        });
        
    } catch (error) {
        console.error('Error export CSV:', error);
        return jsonResponse({ error: error.message }, 500);
    }
}

// ==================== ANALYTICS HANDLERS ====================

/**
 * Session analytics
 */
async function handleSessionAnalytics(request, params) {
    try {
        const { sessionId } = params;
        const points = await getAllSessionPoints(sessionId);
        
        const analytics = calculateAnalytics(points);
        
        return jsonResponse({
            success: true,
            session_id: sessionId,
            analytics: analytics
        });
        
    } catch (error) {
        console.error('Error session analytics:', error);
        return jsonResponse({ error: error.message }, 500);
    }
}

/**
 * Heatmap data
 */
async function handleHeatmap(request, params) {
    try {
        const { userId } = params;
        const sessions = await getUserSessions(userId);
        
        const allPoints = [];
        for (const session of sessions) {
            const points = await getAllSessionPoints(session.session_id);
            allPoints.push(...points);
        }
        
        // Group points for heatmap (grid aggregation)
        const heatmapData = aggregateForHeatmap(allPoints);
        
        return jsonResponse({
            success: true,
            user_id: userId,
            heatmap: heatmapData,
            total_points: allPoints.length
        });
        
    } catch (error) {
        console.error('Error heatmap:', error);
        return jsonResponse({ error: error.message }, 500);
    }
}

// ==================== HEALTH CHECK ====================

async function handleHealth() {
    return jsonResponse({
        status: 'healthy',
        timestamp: Date.now(),
        version: '1.0.0',
        uptime: performance.now()
    });
}

// ==================== UTILITY FUNCTIONS ====================

/**
 * Save position to storage
 */
async function savePosition(sessionId, position, user) {
    const pointId = generatePointId();
    const point = {
        id: pointId,
        session_id: sessionId,
        user_id: user.userId,
        lat: position.lat,
        lng: position.lng,
        accuracy: position.accuracy || 0,
        speed: position.speed || 0,
        heading: position.heading || 0,
        altitude: position.altitude || 0,
        timestamp: position.timestamp || Date.now(),
        source: position.source || 'gps'
    };
    
    // Save to KV
    await saveToKV(`session:points:${sessionId}`, point, { maxItems: 100 });
    await saveToKV(`session:latest:${sessionId}`, point);
    
    // Update session total points
    const session = await getFromKV(`session:${sessionId}`);
    if (session) {
        session.total_points++;
        await saveToKV(`session:${sessionId}`, session);
    }
    
    return point;
}

/**
 * Get all session points
 */
async function getAllSessionPoints(sessionId) {
    const points = await getFromKV(`session:points:${sessionId}`, { getAll: true });
    return points || [];
}

/**
 * Calculate analytics from points
 */
function calculateAnalytics(points) {
    if (!points || points.length === 0) {
        return {
            total_distance: 0,
            avg_speed: 0,
            max_speed: 0,
            duration: 0,
            start_time: null,
            end_time: null
        };
    }
    
    let totalDistance = 0;
    let maxSpeed = 0;
    let speedSum = 0;
    
    for (let i = 1; i < points.length; i++) {
        const p1 = points[i-1];
        const p2 = points[i];
        
        const distance = haversineDistance(p1.lat, p1.lng, p2.lat, p2.lng);
        totalDistance += distance;
        
        if (p2.speed > maxSpeed) maxSpeed = p2.speed;
        speedSum += p2.speed;
    }
    
    const avgSpeed = points.length > 1 ? speedSum / points.length : 0;
    const duration = points[points.length-1].timestamp - points[0].timestamp;
    
    return {
        total_distance: totalDistance,
        avg_speed: avgSpeed,
        max_speed: maxSpeed,
        duration: duration,
        total_points: points.length,
        start_time: points[0].timestamp,
        end_time: points[points.length-1].timestamp
    };
}

/**
 * Haversine distance calculation
 */
function haversineDistance(lat1, lon1, lat2, lon2) {
    const R = 6371000; // Earth radius in meters
    const φ1 = lat1 * Math.PI / 180;
    const φ2 = lat2 * Math.PI / 180;
    const Δφ = (lat2 - lat1) * Math.PI / 180;
    const Δλ = (lon2 - lon1) * Math.PI / 180;
    
    const a = Math.sin(Δφ/2) * Math.sin(Δφ/2) +
              Math.cos(φ1) * Math.cos(φ2) *
              Math.sin(Δλ/2) * Math.sin(Δλ/2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
    
    return R * c;
}

/**
 * Aggregate points for heatmap
 */
function aggregateForHeatmap(points) {
    const gridSize = 0.001; // ~100 meters
    const grid = {};
    
    for (const point of points) {
        const latKey = Math.floor(point.lat / gridSize);
        const lngKey = Math.floor(point.lng / gridSize);
        const key = `${latKey},${lngKey}`;
        
        if (!grid[key]) {
            grid[key] = {
                lat: latKey * gridSize + gridSize/2,
                lng: lngKey * gridSize + gridSize/2,
                count: 0,
                intensity: 0
            };
        }
        
        grid[key].count++;
        grid[key].intensity = Math.min(1, grid[key].count / 100);
    }
    
    return Object.values(grid);
}

/**
 * Save to KV (Cloudflare KV)
 */
async function saveToKV(key, value, options = {}) {
    // Check if KV is available
    if (!TRACKING_KV) {
        console.warn('KV namespace not available, using memory storage');
        // In-memory fallback for development
        if (!global._kvMemory) global._kvMemory = new Map();
        
        if (options.maxItems) {
            let items = global._kvMemory.get(key) || [];
            if (options.append) {
                items.push(value);
                if (items.length > options.maxItems && options.fifo) {
                    items.shift();
                }
            } else {
                items = [value];
            }
            global._kvMemory.set(key, items);
        } else {
            global._kvMemory.set(key, value);
        }
        return;
    }
    
    // Real KV storage
    if (options.append || options.maxItems) {
        let existing = await TRACKING_KV.get(key, { type: 'json' });
        if (!existing) existing = [];
        
        if (options.append) {
            existing.push(value);
            if (options.maxItems && existing.length > options.maxItems && options.fifo) {
                existing.shift();
            }
        } else {
            existing = [value];
        }
        
        await TRACKING_KV.put(key, JSON.stringify(existing));
    } else {
        await TRACKING_KV.put(key, JSON.stringify(value));
    }
}

/**
 * Get from KV
 */
async function getFromKV(key, options = {}) {
    // Check if KV is available
    if (!TRACKING_KV) {
        // In-memory fallback
        if (!global._kvMemory) global._kvMemory = new Map();
        const data = global._kvMemory.get(key);
        
        if (options.getAll && Array.isArray(data)) {
            return data;
        }
        return data || null;
    }
    
    // Real KV storage
    const data = await TRACKING_KV.get(key, { type: 'json' });
    
    if (options.getAll && Array.isArray(data)) {
        return data;
    }
    return data;
}

/**
 * Generate session ID
 */
function generateSessionId() {
    return `SES_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

/**
 * Generate point ID
 */
function generatePointId() {
    return `PT_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
}

/**
 * Generate JWT token
 */
async function generateJWT(payload) {
    // Simplified JWT for Cloudflare Workers
    const header = { alg: 'HS256', typ: 'JWT' };
    const encodedHeader = btoa(JSON.stringify(header));
    const encodedPayload = btoa(JSON.stringify(payload));
    const signature = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(`${encodedHeader}.${encodedPayload}.${CONFIG.JWT_SECRET}`)
    );
    const encodedSignature = btoa(String.fromCharCode(...new Uint8Array(signature)));
    
    return `${encodedHeader}.${encodedPayload}.${encodedSignature}`;
}

/**
 * Verify JWT token
 */
async function verifyJWT(token) {
    const [encodedHeader, encodedPayload, signature] = token.split('.');
    
    const expectedSignature = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(`${encodedHeader}.${encodedPayload}.${CONFIG.JWT_SECRET}`)
    );
    const expectedEncodedSignature = btoa(String.fromCharCode(...new Uint8Array(expectedSignature)));
    
    if (signature !== expectedEncodedSignature) {
        throw new Error('Invalid signature');
    }
    
    const payload = JSON.parse(atob(encodedPayload));
    
    // Check expiration (optional)
    if (payload.exp && payload.exp < Date.now()) {
        throw new Error('Token expired');
    }
    
    return payload;
}

/**
 * Authenticate user (sederhana - ganti dengan database real)
 */
async function authenticateUser(username, password) {
    // Contoh validasi sederhana
    // Di production, gunakan database atau Google Sheets
    const validUsers = {
        'admin': { id: 'USR001', username: 'admin', name: 'Administrator', role: 'admin', password: 'admin123' },
        'user1': { id: 'USR002', username: 'user1', name: 'User Satu', role: 'user', password: 'user123' },
        'danru': { id: 'USR003', username: 'danru', name: 'Danru A', role: 'commander', password: 'danru123' }
    };
    
    const user = validUsers[username];
    if (user && user.password === password) {
        const { password, ...userWithoutPassword } = user;
        return userWithoutPassword;
    }
    
    return null;
}

/**
 * Verify authentication
 */
async function verifyAuth(request) {
    const authHeader = request.headers.get('Authorization');
    const token = authHeader && authHeader.split(' ')[1];
    
    if (!token) {
        return { valid: false, message: 'No token provided' };
    }
    
    try {
        const payload = await verifyJWT(token);
        return { valid: true, user: payload };
    } catch (error) {
        return { valid: false, message: error.message };
    }
}

/**
 * Rate limiting
 */
async function checkRateLimit(request) {
    const ip = request.headers.get('CF-Connecting-IP') || 
               request.headers.get('X-Forwarded-For') || 
               'unknown';
    
    const key = `ratelimit:${ip}`;
    const now = Date.now();
    const windowStart = now - CONFIG.RATE_LIMIT_WINDOW;
    
    let requests = await getFromKV(key);
    if (!requests) requests = [];
    
    // Filter requests within window
    requests = requests.filter(timestamp => timestamp > windowStart);
    
    if (requests.length >= CONFIG.RATE_LIMIT) {
        return { allowed: false, remaining: 0, reset: requests[0] + CONFIG.RATE_LIMIT_WINDOW };
    }
    
    requests.push(now);
    await saveToKV(key, requests);
    
    return { 
        allowed: true, 
        remaining: CONFIG.RATE_LIMIT - requests.length,
        reset: requests[0] + CONFIG.RATE_LIMIT_WINDOW
    };
}

/**
 * Save to Google Sheets (webhook)
 */
async function saveToGoogleSheets(sheetName, data) {
    if (!CONFIG.GOOGLE_SHEETS_WEBHOOK) return;
    
    try {
        await fetch(CONFIG.GOOGLE_SHEETS_WEBHOOK, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sheet: sheetName, data: data })
        });
    } catch (error) {
        console.error('Error saving to Google Sheets:', error);
    }
}

/**
 * Match route pattern
 */
function matchRoute(pattern, path) {
    const patternParts = pattern.split('/');
    const pathParts = path.split('/');
    
    if (patternParts.length !== pathParts.length) return null;
    
    const params = {};
    for (let i = 0; i < patternParts.length; i++) {
        if (patternParts[i].startsWith(':')) {
            params[patternParts[i].slice(1)] = pathParts[i];
        } else if (patternParts[i] !== pathParts[i]) {
            return null;
        }
    }
    
    return { params };
}

/**
 * JSON response helper
 */
function jsonResponse(data, status = 200) {
    return new Response(JSON.stringify(data), {
        status: status,
        headers: {
            'Content-Type': 'application/json'
        }
    });
}

/**
 * Add CORS headers
 */
function addCORSHeaders(response) {
    const headers = new Headers(response.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    
    return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: headers
    });
}

/**
 * Handle CORS preflight
 */
function handleCORS() {
    return new Response(null, {
        status: 204,
        headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Authorization',
            'Access-Control-Max-Age': '86400'
        }
    });
}