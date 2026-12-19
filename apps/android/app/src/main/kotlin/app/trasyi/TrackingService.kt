package app.trasyi

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.IBinder
import app.trasyi.logic.LocationPoint
import app.trasyi.logic.SamplingPolicy

// ------------------------------------------------------------
// Foreground GPS tracking. Started only by explicit user opt-in from the
// UI (never on boot, never automatically on login). Raw coordinates go
// to the durable outbox and then only to the user-configured hub; they
// are not shown in the notification or logged.
// ------------------------------------------------------------
class TrackingService : Service(), LocationListener {
    private var locationManager: LocationManager? = null
    private var lastAccepted: LocationPoint? = null
    private var firstFixPending = true

    private val appState: AppState
        get() = (application as TrasyiApp).appState

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopTracking()
            return START_NOT_STICKY
        }
        if (!hasLocationPermission() || !appState.state.value.loggedIn) {
            // ------------------------------------------------------
            // Permission revoked or logged out: do not run headless.
            // ------------------------------------------------------
            appState.setTracking(false)
            stopSelf()
            return START_NOT_STICKY
        }
        startForegroundWithNotification()
        startLocationUpdates()
        appState.setTracking(true)
        // ------------------------------------------------------------
        // Restart with a null intent after process death resumes tracking
        // (the user opted in; the notification makes it visible, and the
        // stop action is always available).
        // ------------------------------------------------------------
        return START_STICKY
    }

    override fun onDestroy() {
        locationManager?.removeUpdates(this)
        locationManager = null
        appState.setTracking(false)
        super.onDestroy()
    }

    override fun onLocationChanged(location: Location) {
        val point = LocationPoint(
            lat = location.latitude,
            lng = location.longitude,
            acc = if (location.hasAccuracy()) location.accuracy.toDouble() else null,
            ts = if (location.time > 0) location.time else System.currentTimeMillis(),
        )
        val distance = lastAccepted?.let { last ->
            val results = FloatArray(1)
            Location.distanceBetween(last.lat, last.lng, point.lat, point.lng, results)
            results[0].toDouble()
        }
        if (!SamplingPolicy.accept(lastAccepted, point, distance)) return
        lastAccepted = point
        val first = firstFixPending
        firstFixPending = false
        appState.onLocationFix(point, first)
    }

    @Deprecated("Deprecated in API 29; required override on older devices")
    override fun onStatusChanged(provider: String?, status: Int, extras: android.os.Bundle?) = Unit

    override fun onProviderEnabled(provider: String) = Unit

    override fun onProviderDisabled(provider: String) = Unit

    private fun hasLocationPermission(): Boolean =
        checkSelfPermission( android.Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED ||
            checkSelfPermission( android.Manifest.permission.ACCESS_COARSE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED

    private fun startLocationUpdates() {
        val manager = getSystemService(Context.LOCATION_SERVICE) as LocationManager
        locationManager = manager
        manager.removeUpdates(this)
        for (provider in listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)) {
            try {
                if (manager.isProviderEnabled(provider)) {
                    manager.requestLocationUpdates(
                        provider,
                        SamplingPolicy.REQUEST_INTERVAL_MS,
                        0f, // heartbeat fix must arrive while stationary
                        this,
                    )
                }
            } catch (e: SecurityException) {
                stopTracking()
                return
            } catch (e: IllegalArgumentException) {
                // ---------------------------------------------------------
                // Provider absent on this device; the other may still work.
                // ---------------------------------------------------------
            }
        }
    }

    private fun stopTracking() {
        locationManager?.removeUpdates(this)
        locationManager = null
        lastAccepted = null
        firstFixPending = true
        appState.setTracking(false)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun startForegroundWithNotification() {
        val manager = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            getString(R.string.tracking_channel_name),
            NotificationManager.IMPORTANCE_LOW,
        )
        manager.createNotificationChannel(channel)

        val openIntent = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val stopIntent = PendingIntent.getService(
            this, 1,
            Intent(this, TrackingService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification: Notification = Notification.Builder(this, CHANNEL_ID)
            .setContentTitle(getString(R.string.tracking_notification_title))
            .setContentText(getString(R.string.tracking_notification_text))
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .addAction(
                Notification.Action.Builder(null, getString(R.string.tracking_stop), stopIntent).build(),
            )
            .build()
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    companion object {
        const val ACTION_START = "app.trasyi.action.START_TRACKING"
        const val ACTION_STOP = "app.trasyi.action.STOP_TRACKING"
        private const val CHANNEL_ID = "gps-tracking"
        private const val NOTIFICATION_ID = 4202

        fun start(context: Context) {
            val intent = Intent(context, TrackingService::class.java).setAction(ACTION_START)
            context.startForegroundService(intent)
        }

        fun stop(context: Context) {
            val intent = Intent(context, TrackingService::class.java).setAction(ACTION_STOP)
            context.startService(intent)
        }
    }
}
