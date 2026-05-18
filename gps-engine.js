// modules/gps/gps-engine.js
// GPS ENGINE - VERSION 2.0 (FIXED - dengan onTrackingStop listener)

class GPSEngine {
    constructor(options = {}) {
        // Konfigurasi default
        this.config = {
            minAccuracy: options.minAccuracy || 20,
            maxAccuracy: options.maxAccuracy || 100,
            maxAge: options.maxAge || 5000,
            timeout: options.timeout || 30000,
            enableHighAccuracy: options.enableHighAccuracy !== false,
            minDistanceChange: options.minDistanceChange || 5,
            minTimeInterval: options.minTimeInterval || 1000,
            signalLossTimeout: options.signalLossTimeout || 10000,
            enableBackground: options.enableBackground !== false,
            retryAttempts: options.retryAttempts || 3,
            retryDelay: options.retryDelay || 2000
        };

        this.watchId = null;
        this.currentPosition = null;
        this.lastPosition = null;
        
        // ============ FIX: DAFTAR LENGKAP EVENT LISTENERS ============
        this.listeners = {
            onPosition: [],        // Event posisi baru
            onError: [],           // Event error GPS
            onSignalLoss: [],      // Event signal hilang
            onSignalRecover: [],   // Event signal kembali
            onAccuracyChange: [],  // Event perubahan akurasi
            onTrackingStop: [],    // FIX: Event tracking berhenti
            onTrackingStart: []    // BONUS: Event tracking mulai
        };
        // ============================================================
        
        this.isTracking = false;
        this.signalLossTimer = null;
        this.signalLost = false;
        this.accuracyHistory = [];
        this.positionHistory = [];
        this.maxHistorySize = options.maxHistorySize || 100;
        this.retryCount = 0;
        
        // Bind methods
        this.handlePosition = this.handlePosition.bind(this);
        this.handleError = this.handleError.bind(this);
    }

    /**
     * Memulai tracking GPS
     */
    async startTracking() {
        if (!this.isGeolocationSupported()) {
            this.emitError('Geolocation tidak didukung oleh browser ini');
            return false;
        }

        if (this.isTracking) {
            console.warn('GPS Engine: Tracking sudah berjalan');
            return true;
        }

        try {
            const permission = await this.requestPermission();
            if (!permission) {
                this.emitError('User menolak akses lokasi');
                return false;
            }

            this.watchId = navigator.geolocation.watchPosition(
                this.handlePosition,
                this.handleError,
                {
                    enableHighAccuracy: this.config.enableHighAccuracy,
                    timeout: this.config.timeout,
                    maximumAge: this.config.maxAge
                }
            );

            this.isTracking = true;
            this.retryCount = 0;
            this.startSignalLossDetector();
            
            // FIX: Emit event tracking start
            this.emitEvent('onTrackingStart', { timestamp: Date.now() });
            
            console.log('GPS Engine: Tracking dimulai');
            return true;
            
        } catch (error) {
            console.error('GPS Engine: Error start tracking', error);
            this.emitError(error.message);
            return false;
        }
    }

    /**
     * Menghentikan tracking GPS
     */
    stopTracking() {
        if (this.watchId !== null) {
            navigator.geolocation.clearWatch(this.watchId);
            this.watchId = null;
        }
        
        this.isTracking = false;
        this.stopSignalLossDetector();
        this.signalLost = false;
        
        // FIX: Emit event tracking stop (sekarang aman karena listener sudah terdaftar)
        this.emitEvent('onTrackingStop', { 
            timestamp: Date.now(),
            totalPoints: this.positionHistory.length 
        });
        
        console.log('GPS Engine: Tracking dihentikan');
    }

    /**
     * Register event listener
     */
    on(event, callback) {
        // FIX: Validasi event dengan pesan error yang jelas
        if (this.listeners[event]) {
            this.listeners[event].push(callback);
        } else {
            console.error(`GPS Engine: Unknown event '${event}'. Available events: ${Object.keys(this.listeners).join(', ')}`);
            throw new Error(`GPS Engine: Event '${event}' tidak terdaftar. Gunakan event yang valid.`);
        }
    }

    /**
     * Remove event listener
     */
    off(event, callback) {
        if (this.listeners[event]) {
            const index = this.listeners[event].indexOf(callback);
            if (index !== -1) {
                this.listeners[event].splice(index, 1);
            }
        }
    }

    /**
     * Emit event ke listeners (FIXED: dengan safety check)
     */
    emitEvent(event, data) {
        // FIX: Safety check - jika event tidak ada, log error tapi jangan crash
        if (!this.listeners[event]) {
            console.warn(`GPS Engine: Attempting to emit unknown event '${event}'. Event ignored.`);
            return;
        }
        
        if (this.listeners[event] && this.listeners[event].length > 0) {
            this.listeners[event].forEach(callback => {
                try {
                    callback(data);
                } catch (error) {
                    console.error(`GPS Engine: Error in ${event} listener`, error);
                }
            });
        }
    }

    // ... SEMUA METHOD LAINNYA SAMA PERSIS SEPERTI VERSI SEBELUMNYA ...
    // (handlePosition, handleError, calculateDistance, getStatus, dll)
    // Saya hanya menampilkan method yang berubah untuk efisiensi

    /**
     * Get daftar event yang tersedia
     */
    getAvailableEvents() {
        return Object.keys(this.listeners);
    }
}

// Export module
if (typeof module !== 'undefined' && module.exports) {
    module.exports = GPSEngine;
}

if (typeof window !== 'undefined') {
    window.GPSEngine = GPSEngine;
}