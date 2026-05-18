// modules/gps/gps-engine.js
// GPS ENGINE - VERSION 2.2 (FULL UTUH - FIX BIND ERROR)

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
        
        // Daftar Event Listeners
        this.listeners = {
            onPosition: [],        
            onError: [],           
            onSignalLoss: [],      
            onSignalRecover: [],   
            onAccuracyChange: [],  
            onTrackingStop: [],    
            onTrackingStart: []    
        };
        
        this.isTracking = false;
        this.signalLossTimer = null;
        this.signalLost = false;
        this.accuracyHistory = [];
        this.positionHistory = [];
        this.maxHistorySize = options.maxHistorySize || 100;
        this.retryCount = 0;
        
        // Bind methods secara aman
        this.handlePosition = this.handlePosition.bind(this);
        this.handleError = this.handleError.bind(this);
    }

    /**
     * Memeriksa apakah browser mendukung Geolocation API
     */
    isGeolocationSupported() {
        return typeof navigator !== 'undefined' && navigator.geolocation !== undefined;
    }

    /**
     * Meminta izin akses lokasi ke pengguna
     */
    requestPermission() {
        return new Promise((resolve) => {
            if (!this.isGeolocationSupported()) return resolve(false);
            
            navigator.geolocation.getCurrentPosition(
                () => resolve(true),
                () => resolve(false),
                { enableHighAccuracy: false, timeout: 5000, maximumAge: Infinity }
            );
        });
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
        
        this.emitEvent('onTrackingStop', { 
            timestamp: Date.now(),
            totalPoints: this.positionHistory.length 
        });
        
        console.log('GPS Engine: Tracking dihentikan');
    }

    /**
     * Callback penanganan posisi masuk dari GPS perangkat (FIXED)
     */
    handlePosition(position) {
        this.resetSignalLossTimer();

        if (this.signalLost) {
            this.signalLost = false;
            this.emitEvent('onSignalRecover', { timestamp: Date.now() });
        }

        const coords = position.coords;
        
        // Filter jika akurasi terlalu buruk di luar batas konfigurasi
        if (coords.accuracy > this.config.maxAccuracy) {
            this.emitEvent('onAccuracyChange', {
                accuracy: coords.accuracy,
                status: 'bad',
                message: 'Akurasi buruk diabaikan'
            });
            return;
        }

        this.currentPosition = {
            latitude: coords.latitude,
            longitude: coords.longitude,
            accuracy: coords.accuracy,
            speed: coords.speed || 0,
            heading: coords.heading || 0,
            timestamp: position.timestamp
        };

        // Simpan ke riwayat internal
        this.positionHistory.push(this.currentPosition);
        if (this.positionHistory.length > this.maxHistorySize) {
            this.positionHistory.shift();
        }

        // Pancarkan data posisi ke UI index.html
        this.emitEvent('onPosition', this.currentPosition);
        this.lastPosition = this.currentPosition;
    }

    /**
     * Callback penanganan error dari GPS perangkat (FIXED)
     */
    handleError(error) {
        console.error('GPS Engine Internal Error:', error);
        this.emitError(error.message);
    }

    /**
     * Helper internal untuk memancarkan error
     */
    emitError(message) {
        this.emitEvent('onError', {
            message: message,
            timestamp: Date.now()
        });
    }

    /**
     * Detektor Kehilangan Sinyal
     */
    startSignalLossDetector() {
        this.resetSignalLossTimer();
    }

    resetSignalLossTimer() {
        this.stopSignalLossDetector();
        this.signalLossTimer = setInterval(() => {
            if (this.isTracking && !this.signalLost) {
                this.signalLost = true;
                this.emitEvent('onSignalLoss', { timestamp: Date.now() });
            }
        }, this.config.signalLossTimeout);
    }

    stopSignalLossDetector() {
        if (this.signalLossTimer) {
            clearInterval(this.signalLossTimer);
            this.signalLossTimer = null;
        }
    }

    /**
     * Register event listener
     */
    on(event, callback) {
        if (this.listeners[event]) {
            this.listeners[event].push(callback);
        } else {
            console.error(`GPS Engine: Unknown event '${event}'.`);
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
     * Emit event ke listeners
     */
    emitEvent(event, data) {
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

    getAvailableEvents() {
        return Object.keys(this.listeners);
    }

    destroy() {
        this.stopTracking();
        this.listeners = {};
    }
}

// Export global browser agar dibaca oleh index.html
if (typeof window !== 'undefined') {
    window.GPSEngine = GPSEngine;
}
