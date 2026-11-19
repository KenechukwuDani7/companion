package ng.com.ichaka.companion

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.suspendCancellableCoroutine
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume

/**
 * Reads the phone's built-in step counter (steps since the last reboot) and keeps a log of samples
 * ("epochMs,count,bootEpochMs" per line). Flutter turns the differences into steps per day.
 */
object StepSampler {
    private const val PREFS = "companion_steps"
    private const val KEY = "samples"
    private const val MAX_LINES = 3000 // ~30 days at 15-minute sampling

    fun hasSensor(ctx: Context) = (ctx.getSystemService(Context.SENSOR_SERVICE) as SensorManager).getDefaultSensor(Sensor.TYPE_STEP_COUNTER) != null

    /** Takes one reading (or null after 5 s / no sensor / no permission) and logs it. */
    fun sample(ctx: Context, done: (Int?) -> Unit) {
        val sm = ctx.getSystemService(Context.SENSOR_SERVICE) as SensorManager
        val sensor = sm.getDefaultSensor(Sensor.TYPE_STEP_COUNTER) ?: return done(null)
        val main = Handler(Looper.getMainLooper())
        var finished = false
        val listener = object : SensorEventListener {
            override fun onSensorChanged(e: SensorEvent) {
                if (finished) return
                finished = true
                sm.unregisterListener(this)
                val count = e.values[0].toInt()
                record(ctx, count)
                done(count)
            }
            override fun onAccuracyChanged(s: Sensor?, a: Int) {}
        }
        try {
            sm.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_NORMAL)
        } catch (_: SecurityException) { return done(null) }
        main.postDelayed({ if (!finished) { finished = true; sm.unregisterListener(listener); done(null) } }, 5000)
    }

    private fun record(ctx: Context, count: Int) {
        val now = System.currentTimeMillis()
        val boot = now - SystemClock.elapsedRealtime()
        val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val lines = (prefs.getString(KEY, "") ?: "").split('\n').filter { it.isNotBlank() }.toMutableList()
        lines.add("$now,$count,$boot")
        prefs.edit().putString(KEY, lines.takeLast(MAX_LINES).joinToString("\n")).apply()
    }

    fun samples(ctx: Context): String = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "") ?: ""
}

/** Background sampling every 15 minutes (Android's shortest periodic interval). */
class StepWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        suspendCancellableCoroutine { cont -> StepSampler.sample(applicationContext) { cont.resume(it) } }
        return Result.success()
    }

    companion object {
        fun schedule(ctx: Context) {
            WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(
                "steps", ExistingPeriodicWorkPolicy.KEEP, PeriodicWorkRequestBuilder<StepWorker>(15, TimeUnit.MINUTES).build(),
            )
        }
    }
}
