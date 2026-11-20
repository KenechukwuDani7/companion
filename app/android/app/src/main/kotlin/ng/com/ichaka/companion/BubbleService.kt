package ng.com.ichaka.companion

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.IBinder
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.TextView
import kotlin.math.abs

/**
 * The Ichaka bubble over other apps. Drag it anywhere; tap opens the assistant ready to talk.
 * Runs as a foreground service so HyperOS doesn't remove it; its notification can turn it off.
 */
class BubbleService : Service() {
    companion object {
        const val EXTRA_ACTION = "companion_action"
        const val ACTION_TALK = "talk"
        private const val CHANNEL = "bubble"
        private const val ID = 7301
    }

    private var wm: WindowManager? = null
    private var view: View? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.getBooleanExtra("stop", false) == true) { stopSelf(); return START_NOT_STICKY }
        startAsForeground()
        if (view == null) addBubble()
        return START_STICKY
    }

    private fun startAsForeground() {
        val nm = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(NotificationChannel(CHANNEL, "Ichaka bubble", NotificationManager.IMPORTANCE_MIN))
        val off = PendingIntent.getService(this, 1, Intent(this, BubbleService::class.java).putExtra("stop", true), PendingIntent.FLAG_IMMUTABLE)
        val n = Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("Ichaka is on your screen")
            .setContentText("Tap the bubble to talk.")
            .addAction(Notification.Action.Builder(null, "Hide bubble", off).build())
            .setOngoing(true)
            // Its own group: otherwise Android bundles it with reminders and the bundle can't be swiped away.
            .setGroup("bubble")
            .build()
        if (Build.VERSION.SDK_INT >= 34) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE) else startForeground(ID, n)
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun addBubble() {
        val wm = getSystemService(WINDOW_SERVICE) as WindowManager
        this.wm = wm
        val d = resources.displayMetrics.density
        val size = (56 * d).toInt()
        val bubble = TextView(this).apply {
            text = "Ichaka"
            textSize = 10f
            setTextColor(Color.parseColor("#F7E3A1"))
            gravity = Gravity.CENTER
            background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(Color.parseColor("#141414")) }
            elevation = 8 * d
            contentDescription = "Talk to Ichaka"
        }
        val type = if (Build.VERSION.SDK_INT >= 26) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE
        val lp = WindowManager.LayoutParams(size, size, type, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT).apply {
            gravity = Gravity.TOP or Gravity.START
            x = resources.displayMetrics.widthPixels - size - (12 * d).toInt()
            y = (resources.displayMetrics.heightPixels * 0.6).toInt()
        }
        var startX = 0; var startY = 0; var downX = 0f; var downY = 0f; var moved = false
        bubble.setOnTouchListener { v, e ->
            when (e.action) {
                MotionEvent.ACTION_DOWN -> { startX = lp.x; startY = lp.y; downX = e.rawX; downY = e.rawY; moved = false; v.animate().scaleX(0.94f).scaleY(0.94f).setDuration(100).start() }
                MotionEvent.ACTION_MOVE -> {
                    val dx = e.rawX - downX; val dy = e.rawY - downY
                    if (abs(dx) > 10 * d || abs(dy) > 10 * d) moved = true
                    if (moved) { lp.x = startX + dx.toInt(); lp.y = startY + dy.toInt(); wm.updateViewLayout(v, lp) }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    v.animate().scaleX(1f).scaleY(1f).setDuration(120).start()
                    if (moved) {
                        // Snap to the nearer side edge.
                        val w = resources.displayMetrics.widthPixels
                        lp.x = if (lp.x + size / 2 < w / 2) (12 * d).toInt() else w - size - (12 * d).toInt()
                        wm.updateViewLayout(v, lp)
                    } else if (e.action == MotionEvent.ACTION_UP) {
                        startActivity(Intent(this, MainActivity::class.java)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
                            .putExtra(EXTRA_ACTION, ACTION_TALK))
                    }
                }
            }
            true
        }
        wm.addView(bubble, lp)
        view = bubble
    }

    override fun onDestroy() {
        view?.let { wm?.removeView(it) }
        view = null
        super.onDestroy()
    }
}
