package com.kurocat.pet

import android.annotation.SuppressLint
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.PixelFormat
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.roundToInt

class KuroOverlayService : Service(), KuroPetListener {

    companion object {
        private const val CHANNEL_ID = "kurocat_overlay_channel"
        private const val NOTIF_ID = 4701

        const val ACTION_START = "com.kurocat.pet.ACTION_START"
        const val ACTION_STOP = "com.kurocat.pet.ACTION_STOP"
        const val ACTION_TOGGLE_LOCK = "com.kurocat.pet.ACTION_TOGGLE_LOCK"
        const val ACTION_NEXT_SKIN = "com.kurocat.pet.ACTION_NEXT_SKIN"
        const val ACTION_TOGGLE_VISIBLE = "com.kurocat.pet.ACTION_TOGGLE_VISIBLE"
        const val ACTION_RESET_POS = "com.kurocat.pet.ACTION_RESET_POS"

        fun start(ctx: Context) {
            val intent = Intent(ctx, KuroOverlayService::class.java).setAction(ACTION_START)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(intent)
            } else {
                ctx.startService(intent)
            }
        }

        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, KuroOverlayService::class.java))
        }
    }

    private lateinit var windowManager: WindowManager
    private var rootView: FrameLayout? = null
    private var webView: WebView? = null
    private var layoutParams: WindowManager.LayoutParams? = null
    private var pageReady = false
    private var petHidden = false
    private var displaySleeping = false
    private var overlayFishingActive = false
    @Volatile
    private var fishingDragRequested = false
    private var lastNotifKey: String? = null
    private var screenReceiverRegistered = false

    private val screenStateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                Intent.ACTION_SCREEN_OFF -> updateDisplaySleeping(true)
                Intent.ACTION_SCREEN_ON -> {
                    if (isDeviceAwakeForOverlay()) {
                        updateDisplaySleeping(false)
                    }
                }
                Intent.ACTION_USER_PRESENT -> {
                    val pm = getSystemService(POWER_SERVICE) as? PowerManager
                    if (pm == null || pm.isInteractive) {
                        updateDisplaySleeping(false)
                    }
                }
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
        ensureNotificationChannel()
        startForegroundWithNotification()
        registerScreenStateReceiver()
        displaySleeping = !isDeviceAwakeForOverlay()
        KuroEventBus.register(this)
    }

    private fun registerScreenStateReceiver() {
        if (screenReceiverRegistered) return
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_USER_PRESENT)
        }
        try {
            ContextCompat.registerReceiver(
                this,
                screenStateReceiver,
                filter,
                ContextCompat.RECEIVER_NOT_EXPORTED
            )
            screenReceiverRegistered = true
        } catch (_: Throwable) {
            screenReceiverRegistered = false
        }
    }

    private fun unregisterScreenStateReceiver() {
        if (!screenReceiverRegistered) return
        screenReceiverRegistered = false
        try {
            unregisterReceiver(screenStateReceiver)
        } catch (_: Throwable) {
        }
    }

    private fun isDeviceAwakeForOverlay(): Boolean {
        val pm = getSystemService(POWER_SERVICE) as? PowerManager
        val km = getSystemService(KEYGUARD_SERVICE) as? KeyguardManager
        val interactive = pm?.isInteractive ?: true
        val locked = km?.isKeyguardLocked ?: false
        return interactive && !locked
    }

    private fun updateDisplaySleeping(sleeping: Boolean) {
        val next = sleeping || petHidden
        if (displaySleeping == next) return
        displaySleeping = next
        if (next) {
            evalJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(true);")
            webView?.onPause()
        } else {
            webView?.onResume()
            evalJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(false);")
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_TOGGLE_LOCK -> {
                val next = !KuroPrefs.isTouchThroughLocked(this)
                KuroPrefs.setTouchThroughLocked(this, next)
                applyOverlayWindowFlags()
                updateNotification()
                KuroEventBus.postSettingsChanged()
                return START_STICKY
            }
            ACTION_NEXT_SKIN -> {
                KuroPrefs.nextBreed(this)
                syncSettingsToJs()
                updateNotification()
                KuroEventBus.postSettingsChanged()
                return START_STICKY
            }
            ACTION_TOGGLE_VISIBLE -> {
                petHidden = !petHidden
                rootView?.visibility = if (petHidden) View.GONE else View.VISIBLE
                if (petHidden) {
                    if (overlayFishingActive) {
                        evalJs("window.KuroAndroid && window.KuroAndroid.stopFishing();")
                        overlayFishingActive = false
                        fishingDragRequested = false
                        KuroEventBus.overlayFishingActive.set(false)
                    }
                    displaySleeping = true
                    evalJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(true);")
                    evalJs("window.KuroAndroid && window.KuroAndroid.onTrimMemory(true);")
                    webView?.onPause()
                } else {
                    val awake = isDeviceAwakeForOverlay()
                    displaySleeping = !awake
                    if (awake) {
                        webView?.onResume()
                        evalJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(false);")
                    }
                    applyOverlaySize()
                    syncSettingsToJs()
                }
                KuroEventBus.postOverlayHiddenChanged(petHidden)
                updateNotification()
                return START_STICKY
            }
            ACTION_RESET_POS -> {
                val (wPx, hPx) = computeOverlaySizePx()
                val (defaultX, defaultY) = computeDefaultOverlayPos(wPx, hPx)
                KuroPrefs.setOverlayPos(this, defaultX, defaultY)
                val root = rootView
                val lp = layoutParams
                if (root != null && lp != null) {
                    lp.x = defaultX
                    lp.y = defaultY
                    try {
                        windowManager.updateViewLayout(root, lp)
                    } catch (_: Throwable) {
                    }
                }
                return START_STICKY
            }
        }

        if (!Settings.canDrawOverlays(this)) {
            stopSelf()
            return START_NOT_STICKY
        }

        if (rootView == null) {
            attachOverlayWindow()
        } else {
            petHidden = false
            KuroEventBus.postOverlayHiddenChanged(false)
            rootView?.visibility = View.VISIBLE
            val awake = isDeviceAwakeForOverlay()
            displaySleeping = !awake
            if (awake) {
                webView?.onResume()
                evalJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(false);")
            }
            applyOverlayWindowFlags()
            applyOverlaySize()
            syncSettingsToJs()
            updateNotification()
        }
        KuroEventBus.postOverlayStateChanged(true)
        return START_STICKY
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val root = rootView ?: return
        val lp = layoutParams ?: return
        val dm = resources.displayMetrics
        val maxX = (dm.widthPixels - lp.width).coerceAtLeast(0)
        val maxY = (dm.heightPixels - lp.height).coerceAtLeast(0)
        val clampedX = lp.x.coerceIn(0, maxX)
        val clampedY = lp.y.coerceIn(0, maxY)
        if (clampedX != lp.x || clampedY != lp.y) {
            lp.x = clampedX
            lp.y = clampedY
            try {
                windowManager.updateViewLayout(root, lp)
            } catch (_: Throwable) {
            }
        }
    }

    @Suppress("DEPRECATION")
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (!pageReady) return
        val severe = petHidden || level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND
        if (severe || level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE) {
            evalJs("window.KuroAndroid && window.KuroAndroid.onTrimMemory($severe);")
        }
    }

    override fun onDestroy() {
        unregisterScreenStateReceiver()
        KuroEventBus.unregister(this)
        overlayFishingActive = false
        fishingDragRequested = false
        KuroEventBus.overlayFishingActive.set(false)
        KuroEventBus.postOverlayStateChanged(false)
        detachOverlayWindow()
        super.onDestroy()
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            val ch = NotificationChannel(
                CHANNEL_ID,
                KuroI18n.t(this, "notif_ch_name"),
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = KuroI18n.t(this@KuroOverlayService, "notif_ch_desc")
                setShowBadge(false)
            }
            nm.createNotificationChannel(ch)
        }
    }

    private fun buildNotification(): Notification {
        val openAppIntent = PendingIntent.getActivity(
            this,
            10,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val locked = KuroPrefs.isTouchThroughLocked(this)
        val lockPi = PendingIntent.getService(
            this,
            11,
            Intent(this, KuroOverlayService::class.java).setAction(ACTION_TOGGLE_LOCK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val skinPi = PendingIntent.getService(
            this,
            12,
            Intent(this, KuroOverlayService::class.java).setAction(ACTION_NEXT_SKIN),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val visPi = PendingIntent.getService(
            this,
            13,
            Intent(this, KuroOverlayService::class.java).setAction(ACTION_TOGGLE_VISIBLE),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val curSkin = KuroPrefs.SKINS.find { it.id == KuroPrefs.getBreed(this) } ?: KuroPrefs.SKINS[0]
        val skinLabel = "${curSkin.emoji} ${KuroI18n.skinName(this, curSkin.id)}"
        val statusText = when {
            petHidden -> KuroI18n.t(this, "notif_hidden")
            overlayFishingActive -> KuroI18n.t(this, "notif_fishing")
            locked -> KuroI18n.t(this, "notif_locked")
            else -> String.format(KuroI18n.t(this, "notif_active_fmt"), skinLabel)
        }

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_kurocat)
            .setContentTitle(KuroI18n.t(this, "notif_title"))
            .setContentText(statusText)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(openAppIntent)
            .addAction(0, KuroI18n.t(this, if (locked) "notif_unlock" else "notif_lock"), lockPi)
            .addAction(0, KuroI18n.t(this, "notif_skin"), skinPi)
            .addAction(0, KuroI18n.t(this, if (petHidden) "notif_show" else "notif_hide"), visPi)
            .build()
    }

    private fun currentNotifKey(): String {
        val locked = KuroPrefs.isTouchThroughLocked(this)
        val breed = KuroPrefs.getBreed(this)
        val lang = KuroI18n.resolveLocale(this)
        return "$petHidden|$overlayFishingActive|$locked|$breed|$lang"
    }

    private fun startForegroundWithNotification() {
        lastNotifKey = currentNotifKey()
        val notif = buildNotification()
        val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        } else {
            0
        }
        ServiceCompat.startForeground(this, NOTIF_ID, notif, fgsType)
    }

    private fun updateNotification() {
        val key = currentNotifKey()
        if (key == lastNotifKey) return
        lastNotifKey = key
        val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIF_ID, buildNotification())
    }

    private fun computeOverlaySizePx(): Pair<Int, Int> {
        val density = resources.displayMetrics.density
        val scale = KuroPrefs.getScale(this)
        val layout = KuroPrefs.getLayout(this)
        val baseWdp = when (layout) {
            "108" -> 270f
            "98" -> 240f
            else -> 210f
        }
        val baseHdp = when (layout) {
            "108" -> 228f
            "98" -> 225f
            else -> 220f
        }
        var w = (baseWdp * scale * density).roundToInt().coerceAtLeast((90 * density).roundToInt())
        var h = (baseHdp * scale * density).roundToInt().coerceAtLeast((95 * density).roundToInt())
        if (overlayFishingActive) {
            w = w.coerceAtLeast((220 * density).roundToInt())
            h = h.coerceAtLeast((235 * density).roundToInt())
        }
        return w to h
    }

    private fun computeDefaultOverlayPos(wPx: Int, hPx: Int): Pair<Int, Int> {
        val dm = resources.displayMetrics
        val defaultX = (dm.widthPixels - wPx - (12 * dm.density).roundToInt()).coerceAtLeast(0)
        val defaultY = (dm.heightPixels - hPx - (160 * dm.density).roundToInt()).coerceAtLeast(0)
        return defaultX to defaultY
    }

    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
    private fun attachOverlayWindow() {
        val dm = resources.displayMetrics
        val (wPx, hPx) = computeOverlaySizePx()
        val (defaultX, defaultY) = computeDefaultOverlayPos(wPx, hPx)
        val initX = KuroPrefs.getOverlayX(this, defaultX).coerceIn(0, (dm.widthPixels - wPx).coerceAtLeast(0))
        val initY = KuroPrefs.getOverlayY(this, defaultY).coerceIn(0, (dm.heightPixels - hPx).coerceAtLeast(0))

        val locked = KuroPrefs.isTouchThroughLocked(this)
        var wmFlags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        if (locked) {
            wmFlags = wmFlags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        }

        val lp = WindowManager.LayoutParams(
            wPx,
            hPx,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            wmFlags,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = initX
            y = initY
        }
        layoutParams = lp

        val dragSlop = 10f * dm.density
        var downRawX = 0f
        var downRawY = 0f
        var prevRawX = 0f
        var startX = 0
        var startY = 0
        var dragging = false
        var lastTapAt = 0L
        var lastDragVelMs = 0L

        val container = object : FrameLayout(this) {
            override fun onInterceptTouchEvent(ev: MotionEvent?): Boolean {
                if (!overlayFishingActive) return true
                if (ev == null) return false
                val curLp = this@KuroOverlayService.layoutParams ?: return false
                when (ev.actionMasked) {
                    MotionEvent.ACTION_DOWN -> {
                        KuroEventBus.markPetTouchDown()
                        downRawX = ev.rawX
                        downRawY = ev.rawY
                        prevRawX = ev.rawX
                        startX = curLp.x
                        startY = curLp.y
                        dragging = false
                        fishingDragRequested = false
                        return false
                    }
                    MotionEvent.ACTION_MOVE -> {
                        if (fishingDragRequested) {
                            fishingDragRequested = false
                            dragging = true
                            downRawX = ev.rawX
                            downRawY = ev.rawY
                            prevRawX = ev.rawX
                            startX = curLp.x
                            startY = curLp.y
                            return true
                        }
                        return false
                    }
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                        fishingDragRequested = false
                        return false
                    }
                }
                return false
            }
        }.apply {
            setBackgroundColor(Color.TRANSPARENT)
        }

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        val wv = WebView(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
            overScrollMode = View.OVER_SCROLL_NEVER
            isHorizontalScrollBarEnabled = false
            isVerticalScrollBarEnabled = false
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            addJavascriptInterface(object {
                @JavascriptInterface
                fun onMemoryTrimHint() {
                    post { clearCache(false) }
                }

                @JavascriptInterface
                fun onFishingStateChanged(json: String) {
                    post {
                        val st = KuroPrefs.mergeFishingStateFromJson(this@KuroOverlayService, json)
                        val prevActive = overlayFishingActive
                        overlayFishingActive = st.active
                        KuroEventBus.overlayFishingActive.set(st.active)
                        if (!st.active) {
                            fishingDragRequested = false
                        }
                        if (prevActive != st.active) {
                            applyOverlaySize()
                            updateNotification()
                        }
                        KuroEventBus.postFishingStateChanged(st, "overlay")
                    }
                }

                @JavascriptInterface
                fun onFishingDragRequested() {
                    if (overlayFishingActive) {
                        fishingDragRequested = true
                    }
                }
            }, "KuroAndroidHost")
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? = assetLoader.shouldInterceptRequest(request.url)

                override fun onPageFinished(view: WebView?, url: String?) {
                    pageReady = true
                    android.util.Log.i("KuroCat", "overlayWebViewReady url=$url")
                    syncSettingsToJs()
                    val shouldSleep = petHidden || !isDeviceAwakeForOverlay()
                    displaySleeping = shouldSleep
                    if (shouldSleep) {
                        evalJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(true);")
                        webView?.onPause()
                    }
                }
            }
            loadUrl("https://appassets.androidplatform.net/assets/web/android-web.html")
        }

        container.addView(
            wv,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )

        container.setOnTouchListener { _, ev ->
            val curLp = layoutParams ?: return@setOnTouchListener false
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    KuroEventBus.markPetTouchDown()
                    downRawX = ev.rawX
                    downRawY = ev.rawY
                    prevRawX = ev.rawX
                    startX = curLp.x
                    startY = curLp.y
                    dragging = false
                    lastDragVelMs = 0L
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = ev.rawX - downRawX
                    val dy = ev.rawY - downRawY
                    if (!dragging && (abs(dx) > dragSlop || abs(dy) > dragSlop)) {
                        dragging = true
                        prevRawX = ev.rawX
                        lastDragVelMs = 0L
                        if (!overlayFishingActive) {
                            evalJs("window.KuroAndroid && window.KuroAndroid.setDragging(true, 0);")
                        }
                    }
                    if (dragging) {
                        val metrics = resources.displayMetrics
                        val maxX = (metrics.widthPixels - curLp.width).coerceAtLeast(0)
                        val maxY = (metrics.heightPixels - curLp.height).coerceAtLeast(0)
                        curLp.x = (startX + dx).roundToInt().coerceIn(0, maxX)
                        curLp.y = (startY + dy).roundToInt().coerceIn(0, maxY)
                        try {
                            windowManager.updateViewLayout(container, curLp)
                        } catch (_: Throwable) {
                        }
                        if (!overlayFishingActive) {
                            val nowMs = SystemClock.uptimeMillis()
                            if (nowMs - lastDragVelMs >= 20L) {
                                val vx = ((ev.rawX - prevRawX) / metrics.widthPixels.coerceAtLeast(1)) * 68f
                                prevRawX = ev.rawX
                                lastDragVelMs = nowMs
                                if (vx.isFinite()) {
                                    evalJs("window.KuroAndroid && window.KuroAndroid.updateDragVelocity($vx);")
                                }
                            }
                        }
                    }
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (dragging) {
                        dragging = false
                        fishingDragRequested = false
                        if (!overlayFishingActive) {
                            evalJs("window.KuroAndroid && window.KuroAndroid.setDragging(false, 0);")
                        }
                        KuroPrefs.setOverlayPos(this@KuroOverlayService, curLp.x, curLp.y)
                    } else if (!overlayFishingActive) {
                        val now = System.currentTimeMillis()
                        if (now - lastTapAt < 340L) {
                            lastTapAt = 0L
                            // Double-tap opens settings panel
                            startActivity(
                                Intent(this@KuroOverlayService, MainActivity::class.java)
                                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            )
                        } else {
                            lastTapAt = now
                            // Single tap dispatches zone-aware tapAt(nx, ny)
                            val nx = (ev.x / container.width.coerceAtLeast(1)).coerceIn(0f, 1f)
                            val ny = (ev.y / container.height.coerceAtLeast(1)).coerceIn(0f, 1f)
                            evalJs("window.KuroAndroid && window.KuroAndroid.tapAt($nx, $ny);")
                        }
                    }
                    true
                }
                MotionEvent.ACTION_CANCEL -> {
                    if (dragging) {
                        dragging = false
                        fishingDragRequested = false
                        if (!overlayFishingActive) {
                            evalJs("window.KuroAndroid && window.KuroAndroid.setDragging(false, 0);")
                        }
                        KuroPrefs.setOverlayPos(this@KuroOverlayService, curLp.x, curLp.y)
                    }
                    true
                }
                else -> false
            }
        }

        rootView = container
        webView = wv
        windowManager.addView(container, lp)
    }

    private fun detachOverlayWindow() {
        pageReady = false
        val root = rootView
        val wv = webView
        rootView = null
        webView = null
        layoutParams = null
        if (root != null) {
            try {
                windowManager.removeView(root)
            } catch (_: Throwable) {
            }
        }
        if (wv != null) {
            try {
                wv.onPause()
                wv.stopLoading()
                wv.destroy()
            } catch (_: Throwable) {
            }
        }
    }

    private fun applyOverlayWindowFlags() {
        val root = rootView ?: return
        val lp = layoutParams ?: return
        val locked = KuroPrefs.isTouchThroughLocked(this)
        val base = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        lp.flags = if (locked) base or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE else base
        try {
            windowManager.updateViewLayout(root, lp)
        } catch (_: Throwable) {
        }
    }

    private fun applyOverlaySize() {
        val root = rootView ?: return
        val lp = layoutParams ?: return
        val (wPx, hPx) = computeOverlaySizePx()
        if (lp.width != wPx || lp.height != hPx) {
            val dm = resources.displayMetrics
            lp.width = wPx
            lp.height = hPx
            lp.x = lp.x.coerceIn(0, (dm.widthPixels - wPx).coerceAtLeast(0))
            lp.y = lp.y.coerceIn(0, (dm.heightPixels - hPx).coerceAtLeast(0))
            try {
                windowManager.updateViewLayout(root, lp)
            } catch (_: Throwable) {
            }
            evalJs("window.KuroAndroid && window.KuroAndroid.resize();")
        }
    }

    private fun evalJs(script: String) {
        if (!pageReady) return
        webView?.evaluateJavascript(script, null)
    }

    private fun syncSettingsToJs() {
        val json = KuroPrefs.toJsJson(
            ctx = this,
            privacyActive = KuroEventBus.privacyActive.get(),
            audioMuted = false,
            hostRole = "overlay",
            countTypingKeys = true
        )
        val escaped = JSONObject.quote(json)
        evalJs("window.KuroAndroid && window.KuroAndroid.setSettings($escaped);")
    }

    private fun syncFishingStateToJs(state: KuroFishingState) {
        val json = KuroPrefs.fishingStateToJson(state, forceInactive = !overlayFishingActive).toString()
        val escaped = JSONObject.quote(json)
        evalJs("window.KuroAndroid && window.KuroAndroid.syncFishingState($escaped);")
    }

    override fun onTypingBurst(count: Int, kind: String) {
        if (petHidden || displaySleeping) return
        val safeKind = JSONObject.quote(kind)
        evalJs("window.KuroAndroid && window.KuroAndroid.onTypingBurst($count, $safeKind);")
    }

    override fun onHardwareKey(vk: Int, isDown: Boolean, repeat: Boolean) {
        if (petHidden || displaySleeping) return
        if (isDown) {
            evalJs("window.KuroAndroid && window.KuroAndroid.onKeyDown($vk, $repeat);")
        } else {
            evalJs("window.KuroAndroid && window.KuroAndroid.onKeyUp($vk);")
        }
    }

    override fun onGamepadState(json: String) {
        if (petHidden || displaySleeping) return
        val escaped = JSONObject.quote(json)
        evalJs("window.KuroAndroid && window.KuroAndroid.onGamepadState($escaped);")
    }

    override fun onScreenTap(nx: Float, ny: Float) {
        if (petHidden || displaySleeping) return
        evalJs("window.KuroAndroid && window.KuroAndroid.onScreenTap($nx, $ny, false);")
    }

    override fun onPrivacyChanged(active: Boolean) {
        val effective = active && KuroPrefs.isPrivacyGuardEnabled(this)
        evalJs("window.KuroAndroid && window.KuroAndroid.setPrivacyMode($effective);")
    }

    override fun onPrivacyTyping() {
        if (KuroPrefs.isPrivacyGuardEnabled(this)) {
            evalJs("window.KuroAndroid && window.KuroAndroid.onPrivacyTyping();")
        }
    }

    override fun onSettingsChanged() {
        applyOverlayWindowFlags()
        applyOverlaySize()
        syncSettingsToJs()
        updateNotification()
    }

    override fun onFishingStateChanged(state: KuroFishingState, source: String) {
        if (source != "overlay") {
            syncFishingStateToJs(state)
        }
    }

    override fun onOverlayFishingCommand(action: String, arg: String?) {
        when (action) {
            "start" -> {
                if (petHidden) return
                evalJs("window.KuroAndroid && window.KuroAndroid.startFishing();")
            }
            "stop" -> {
                evalJs("window.KuroAndroid && window.KuroAndroid.stopFishing();")
            }
            "set-play-mode" -> {
                val safe = JSONObject.quote(if (arg == "manual") "manual" else "companion")
                evalJs("window.KuroAndroid && window.KuroAndroid.setFishingPlayMode($safe);")
            }
            "set-typing-count" -> {
                val enabled = arg == "true"
                evalJs("window.KuroAndroid && window.KuroAndroid.setFishingTypingCount($enabled);")
            }
            "toggle-crown" -> {
                val wear = arg == "true"
                evalJs("window.KuroAndroid && window.KuroAndroid.setWearCrown($wear);")
            }
            "toggle-gold-rod" -> {
                val use = arg == "true"
                evalJs("window.KuroAndroid && window.KuroAndroid.setUseGoldRod($use);")
            }
        }
    }
}
