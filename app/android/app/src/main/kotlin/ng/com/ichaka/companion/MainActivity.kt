package ng.com.ichaka.companion

import android.Manifest
import android.app.AppOpsManager
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Process
import android.os.SystemClock
import android.provider.Settings
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.util.Calendar

/**
 * Native bits Flutter plugins don't cover: the step counter, screen time (usage access), and the
 * Ichaka bubble over other apps. Channel "companion/device".
 */
class MainActivity : FlutterActivity() {
    private var channel: MethodChannel? = null
    private var pendingPermission: MethodChannel.Result? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val ch = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "companion/device")
        channel = ch
        ch.setMethodCallHandler { call, result ->
            when (call.method) {
                "activityPermission" -> {
                    if (Build.VERSION.SDK_INT < 29 || checkSelfPermission(Manifest.permission.ACTIVITY_RECOGNITION) == PackageManager.PERMISSION_GRANTED) {
                        result.success(true)
                    } else {
                        pendingPermission = result
                        requestPermissions(arrayOf(Manifest.permission.ACTIVITY_RECOGNITION), 41)
                    }
                }
                "hasStepSensor" -> result.success(StepSampler.hasSensor(this))
                "sampleSteps" -> StepSampler.sample(this) { result.success(it) }
                "stepSamples" -> result.success(StepSampler.samples(this))
                "scheduleStepSampling" -> { StepWorker.schedule(this); result.success(true) }
                "usageAccess" -> result.success(hasUsageAccess())
                "openUsageAccessSettings" -> {
                    startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); result.success(true)
                }
                "screenTimeToday" -> result.success(if (hasUsageAccess()) screenTimeToday() else null)
                "canDrawOverlays" -> result.success(Settings.canDrawOverlays(this))
                "openOverlaySettings" -> {
                    startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    result.success(true)
                }
                "showBubble" -> {
                    if (Settings.canDrawOverlays(this)) {
                        val i = Intent(this, BubbleService::class.java)
                        if (Build.VERSION.SDK_INT >= 26) startForegroundService(i) else startService(i)
                        result.success(true)
                    } else result.success(false)
                }
                "hideBubble" -> { stopService(Intent(this, BubbleService::class.java)); result.success(true) }
                "takeLaunchAction" -> {
                    val a = intent?.getStringExtra(BubbleService.EXTRA_ACTION)
                    intent?.removeExtra(BubbleService.EXTRA_ACTION)
                    result.success(a)
                }
                else -> result.notImplemented()
            }
        }
    }

    // The bubble relaunches this activity with an action; tell Flutter right away.
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        intent.getStringExtra(BubbleService.EXTRA_ACTION)?.let {
            intent.removeExtra(BubbleService.EXTRA_ACTION)
            channel?.invokeMethod("launchAction", it)
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == 41) {
            pendingPermission?.success(grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED)
            pendingPermission = null
        }
    }

    private fun hasUsageAccess(): Boolean {
        val ops = getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        val mode = if (Build.VERSION.SDK_INT >= 29) ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), packageName)
        else @Suppress("DEPRECATION") ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), packageName)
        return mode == AppOpsManager.MODE_ALLOWED
    }

    /** Foreground time per app since midnight, biggest first. Launchers and this app are left out. */
    private fun screenTimeToday(): Map<String, Any> {
        val usm = getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
        val start = Calendar.getInstance().apply { set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0) }.timeInMillis
        val now = System.currentTimeMillis()
        val launchers = packageManager.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), 0).map { it.activityInfo.packageName }.toSet()
        val apps = usm.queryAndAggregateUsageStats(start, now).values
            .filter { it.totalTimeInForeground > 60_000 && it.packageName !in launchers && it.packageName != packageName }
            .sortedByDescending { it.totalTimeInForeground }
        val pm = packageManager
        val top = apps.take(8).map {
            val label = try { pm.getApplicationLabel(pm.getApplicationInfo(it.packageName, 0)).toString() } catch (_: Exception) { it.packageName }
            mapOf("app" to label, "package" to it.packageName, "minutes" to (it.totalTimeInForeground / 60_000).toInt())
        }
        return mapOf("total_minutes" to (apps.sumOf { it.totalTimeInForeground } / 60_000).toInt(), "top" to top, "boot_at" to (now - SystemClock.elapsedRealtime()))
    }
}
