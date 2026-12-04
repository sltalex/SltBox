package com.kurocat.pet

import android.Manifest
import android.annotation.SuppressLint
import android.content.ComponentCallbacks2
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.SwitchCompat
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.roundToInt

class MainActivity : AppCompatActivity(), KuroPetListener {

    private var previewWebView: WebView? = null
    private var previewReady = false
    private var previewTreatActive = false
    private var previewFishingActive = false
    private var treatSessionId = 0

    private lateinit var mainScrollView: ScrollView
    private lateinit var previewCardView: FrameLayout
    private lateinit var previewBadge: TextView
    private lateinit var overlayStatusBadge: TextView
    private lateinit var overlayPermBtn: TextView
    private lateinit var a11yStatusBadge: TextView
    private lateinit var a11yPermBtn: TextView
    private lateinit var mainToggleBtn: TextView
    private lateinit var scaleValueText: TextView
    private lateinit var scaleSeekBar: SeekBar
    private lateinit var opacityValueText: TextView
    private lateinit var opacitySeekBar: SeekBar
    private lateinit var swHandover: SwitchCompat
    private lateinit var swTouchThrough: SwitchCompat
    private lateinit var swPrivacy: SwitchCompat
    private lateinit var swBubbles: SwitchCompat
    private lateinit var swShowMouse: SwitchCompat
    private lateinit var swSound: SwitchCompat
    private lateinit var swTypingSound: SwitchCompat
    private lateinit var swHeadphones: SwitchCompat
    private lateinit var swTablet: SwitchCompat
    private lateinit var swFpsEco: SwitchCompat
    private lateinit var collarLabelView: TextView
    private lateinit var collarRowView: LinearLayout
    private lateinit var nameTagContainer: LinearLayout
    private lateinit var swNameTag: SwitchCompat
    private lateinit var crownContainer: LinearLayout
    private lateinit var swWearCrown: SwitchCompat
    private lateinit var fishingCastsBadge: TextView
    private lateinit var fishingLuckyBadge: TextView
    private lateinit var btnFishingToggle: TextView
    private lateinit var btnFishModeAuto: TextView
    private lateinit var btnFishModeManual: TextView
    private lateinit var swFishingTyping: SwitchCompat
    private lateinit var fishingTypingProgText: TextView
    private lateinit var goldRodContainer: LinearLayout
    private lateinit var swUseGoldRod: SwitchCompat
    private lateinit var dexChickenPill: TextView
    private lateinit var dexSalmonPill: TextView
    private lateinit var dexLobsterPill: TextView
    private lateinit var dexCrownPill: TextView

    private val skinButtons = mutableMapOf<String, TextView>()
    private val langButtons = mutableMapOf<String, TextView>()
    private val collarButtons = mutableMapOf<String, TextView>()
    private val treatFlavorButtons = mutableMapOf<String, TextView>()
    private lateinit var btnTreatToggle: TextView
    private lateinit var btnRender3d: TextView
    private lateinit var btnRender3dFlat: TextView
    private lateinit var btnRender2d: TextView
    private lateinit var btnLayout65: TextView
    private lateinit var btnLayout98: TextView
    private lateinit var btnLayout108: TextView
    private lateinit var btnLayoutMac: TextView
    private lateinit var btnOrientCat: TextView
    private lateinit var btnOrientViewer: TextView
    private lateinit var btnTailSmart: TextView
    private lateinit var btnTailEdge: TextView
    private lateinit var btnTailOff: TextView
    private lateinit var btnGpAuto: TextView
    private lateinit var btnGpOn: TextView
    private lateinit var btnGpOff: TextView

    private var inAppPrivacyActive = false
    private var updatingUi = false
    private var localGpButtons = 0
    private var localGpLx = 0f
    private var localGpLy = 0f
    private var localGpRx = 0f
    private var localGpRy = 0f
    private var localGpLt = 0f
    private var localGpRt = 0f

    private fun t(key: String): String = KuroI18n.t(this, key)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(buildUi())
        KuroEventBus.register(this)
        requestNotificationPermissionIfNeeded()
        refreshAllUi()
    }

    override fun onResume() {
        super.onResume()
        previewWebView?.onResume()
        evalPreviewJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(false);")
        KuroEventBus.postMainActivityResumedChanged(true)
        refreshAllUi()
    }

    override fun onPause() {
        KuroEventBus.postMainActivityResumedChanged(false)
        stopPreviewTreat()
        evalPreviewJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(true);")
        previewWebView?.onPause()
        super.onPause()
    }

    override fun onStop() {
        if (!isChangingConfigurations) {
            if (previewFishingActive) {
                stopPreviewFishing()
            }
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onTrimMemory(true);")
        }
        super.onStop()
    }

    @Suppress("DEPRECATION")
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (!previewReady) return
        val severe = level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN
        if (severe || level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE) {
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onTrimMemory($severe);")
        }
    }

    override fun onDestroy() {
        KuroEventBus.previewFishingActive.set(false)
        KuroEventBus.unregister(this)
        previewWebView?.destroy()
        previewWebView = null
        super.onDestroy()
    }

    override fun dispatchGenericMotionEvent(ev: MotionEvent?): Boolean {
        if (ev != null &&
            (ev.source and InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK &&
            ev.action == MotionEvent.ACTION_MOVE
        ) {
            fun dz(v: Float): Float = if (abs(v) < 0.16f) 0f else v.coerceIn(-1f, 1f)
            localGpLx = dz(ev.getAxisValue(MotionEvent.AXIS_X))
            localGpLy = dz(-ev.getAxisValue(MotionEvent.AXIS_Y))
            localGpRx = dz(ev.getAxisValue(MotionEvent.AXIS_Z))
            localGpRy = dz(-ev.getAxisValue(MotionEvent.AXIS_RZ))
            val ltRaw = maxOf(
                ev.getAxisValue(MotionEvent.AXIS_LTRIGGER),
                ev.getAxisValue(MotionEvent.AXIS_BRAKE)
            ).coerceIn(0f, 1f)
            val rtRaw = maxOf(
                ev.getAxisValue(MotionEvent.AXIS_RTRIGGER),
                ev.getAxisValue(MotionEvent.AXIS_GAS)
            ).coerceIn(0f, 1f)
            localGpLt = if (ltRaw < 0.08f) 0f else ltRaw
            localGpRt = if (rtRaw < 0.08f) 0f else rtRaw
            val hatX = ev.getAxisValue(MotionEvent.AXIS_HAT_X)
            val hatY = ev.getAxisValue(MotionEvent.AXIS_HAT_Y)
            localGpButtons = localGpButtons and (0x0F shl 6).inv()
            if (hatY < -0.5f) localGpButtons = localGpButtons or (1 shl 6)
            if (hatY > 0.5f) localGpButtons = localGpButtons or (1 shl 7)
            if (hatX < -0.5f) localGpButtons = localGpButtons or (1 shl 8)
            if (hatX > 0.5f) localGpButtons = localGpButtons or (1 shl 9)
            postLocalGamepadSnapshot()
        }
        return super.dispatchGenericMotionEvent(ev)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if ((event.source and InputDevice.SOURCE_GAMEPAD) == InputDevice.SOURCE_GAMEPAD ||
            (event.source and InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK
        ) {
            val isDown = event.action == KeyEvent.ACTION_DOWN
            val isUp = event.action == KeyEvent.ACTION_UP
            if (isDown || isUp) {
                val mask = when (event.keyCode) {
                    KeyEvent.KEYCODE_BUTTON_A -> 1 shl 0
                    KeyEvent.KEYCODE_BUTTON_B -> 1 shl 1
                    KeyEvent.KEYCODE_BUTTON_X -> 1 shl 2
                    KeyEvent.KEYCODE_BUTTON_Y -> 1 shl 3
                    KeyEvent.KEYCODE_BUTTON_L1 -> 1 shl 4
                    KeyEvent.KEYCODE_BUTTON_R1 -> 1 shl 5
                    KeyEvent.KEYCODE_DPAD_UP -> 1 shl 6
                    KeyEvent.KEYCODE_DPAD_DOWN -> 1 shl 7
                    KeyEvent.KEYCODE_DPAD_LEFT -> 1 shl 8
                    KeyEvent.KEYCODE_DPAD_RIGHT -> 1 shl 9
                    KeyEvent.KEYCODE_BUTTON_START -> 1 shl 10
                    KeyEvent.KEYCODE_BUTTON_SELECT -> 1 shl 11
                    else -> 0
                }
                if (mask != 0) {
                    localGpButtons = if (isDown) localGpButtons or mask else localGpButtons and mask.inv()
                    postLocalGamepadSnapshot()
                }
            }
        }
        return super.dispatchKeyEvent(event)
    }

    private fun postLocalGamepadSnapshot() {
        val hasInput = localGpButtons != 0 ||
            abs(localGpLx) > 0.01f || abs(localGpLy) > 0.01f ||
            abs(localGpRx) > 0.01f || abs(localGpRy) > 0.01f ||
            localGpLt > 0.01f || localGpRt > 0.01f
        val json = JSONObject().apply {
            put("active", hasInput)
            put("lx", localGpLx.toDouble())
            put("ly", localGpLy.toDouble())
            put("rx", localGpRx.toDouble())
            put("ry", localGpRy.toDouble())
            put("lt", localGpLt.toDouble())
            put("rt", localGpRt.toDouble())
            put("buttons", localGpButtons)
        }.toString()
        KuroEventBus.postGamepadState(json)
    }

    private fun dp(v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics)
            .roundToInt()

    private fun roundedBg(fill: Int, radiusDp: Int, strokeColor: Int = 0, strokeDp: Int = 0): GradientDrawable {
        return GradientDrawable().apply {
            setColor(fill)
            cornerRadius = dp(radiusDp).toFloat()
            if (strokeDp > 0) setStroke(dp(strokeDp), strokeColor)
        }
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1001)
            }
        }
    }

    private fun isAccessibilityEnabled(): Boolean {
        if (KuroEventBus.accessibilityConnected.get()) return true
        val expected = ComponentName(this, KuroAccessibilityService::class.java).flattenToString()
        val enabled = Settings.Secure.getString(
            contentResolver,
            Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
        ) ?: return false
        return enabled.split(':').any { it.equals(expected, ignoreCase = true) }
    }

    private fun isPreviewPrivacyActive(): Boolean =
        (inAppPrivacyActive || KuroEventBus.privacyActive.get()) &&
            KuroPrefs.isPrivacyGuardEnabled(this)

    private fun isAnyFishingActiveNow(): Boolean =
        previewFishingActive || KuroEventBus.overlayFishingActive.get()

    private fun updatePreviewCardForFishing() {
        if (!::previewCardView.isInitialized) return
        val lp = previewCardView.layoutParams as? LinearLayout.LayoutParams
        val targetH = dp(if (previewFishingActive) 292 else 238)
        if (lp != null && lp.height != targetH) {
            lp.height = targetH
            previewCardView.layoutParams = lp
            previewCardView.post {
                evalPreviewJs("window.KuroAndroid && window.KuroAndroid.resize();")
            }
        }
        if (::previewBadge.isInitialized) {
            previewBadge.visibility = if (previewFishingActive) View.GONE else View.VISIBLE
        }
    }

    private fun startPreviewFishing() {
        if (isPreviewPrivacyActive()) {
            Toast.makeText(this, t("toast_fishing_privacy"), Toast.LENGTH_SHORT).show()
            return
        }
        if (previewTreatActive) {
            stopPreviewTreat()
        }
        previewFishingActive = true
        KuroEventBus.previewFishingActive.set(true)
        updatePreviewCardForFishing()
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.startFishing();")
        if (::mainScrollView.isInitialized) {
            mainScrollView.smoothScrollTo(0, 0)
        }
        refreshFishingUi(KuroPrefs.getFishingState(this).copy(active = true))
    }

    private fun stopPreviewFishing() {
        val wasActive = previewFishingActive
        previewFishingActive = false
        KuroEventBus.previewFishingActive.set(false)
        if (wasActive) {
            updatePreviewCardForFishing()
        }
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.stopFishing();")
        refreshFishingUi(KuroPrefs.getFishingState(this).copy(active = false))
    }

    private fun onClickFishingToggle() {
        if (KuroEventBus.overlayFishingActive.get()) {
            KuroEventBus.postOverlayFishingCommand("stop")
            return
        }
        if (previewFishingActive) {
            stopPreviewFishing()
            return
        }
        if (isPreviewPrivacyActive()) {
            Toast.makeText(this, t("toast_fishing_privacy"), Toast.LENGTH_SHORT).show()
            return
        }
        if (KuroEventBus.overlayRunning.get() && !KuroEventBus.overlayHidden.get()) {
            KuroEventBus.postOverlayFishingCommand("start")
            Toast.makeText(this, t("toast_fishing_overlay_started"), Toast.LENGTH_SHORT).show()
            return
        }
        startPreviewFishing()
    }

    private fun startPreviewTreat() {
        if (KuroPrefs.getBreed(this) == "dafeiyu") {
            if (previewTreatActive) stopPreviewTreat()
            Toast.makeText(this, t("toast_treat_dafeiyu"), Toast.LENGTH_SHORT).show()
            return
        }
        if (isPreviewPrivacyActive()) {
            if (previewTreatActive) stopPreviewTreat()
            return
        }
        val curFlavor = KuroPrefs.getTreatFlavor(this)
        val (consumed, updatedFishing) = KuroPrefs.consumeTreatForFeeding(this, curFlavor)
        if (!consumed) {
            Toast.makeText(this, t("toast_treat_empty"), Toast.LENGTH_SHORT).show()
            refreshTreatUi(updatedFishing)
            return
        }
        if (previewFishingActive) {
            stopPreviewFishing()
        }
        syncPreviewFishingStateJs(updatedFishing)
        KuroEventBus.postFishingStateChanged(updatedFishing, "native")
        treatSessionId += 1
        previewTreatActive = true
        refreshTreatUi(updatedFishing)
        val flavor = JSONObject.quote(curFlavor)
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.startTreat($flavor, $treatSessionId);")
        if (::mainScrollView.isInitialized) {
            mainScrollView.smoothScrollTo(0, 0)
        }
    }

    private fun stopPreviewTreat() {
        treatSessionId += 1
        previewTreatActive = false
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.stopTreat($treatSessionId);")
        refreshTreatUi()
    }

    private fun refreshTreatUi(state: KuroFishingState = KuroPrefs.getFishingState(this)) {
        if (!::previewBadge.isInitialized || !::btnTreatToggle.isInitialized) return
        previewBadge.visibility = if (previewFishingActive) View.GONE else View.VISIBLE
        previewBadge.text = if (previewTreatActive) t("preview_treat_hint") else t("preview_hint")

        val curFlavor = KuroPrefs.getTreatFlavor(this)
        treatFlavorButtons["chicken"]?.text = "${t("treat_chicken")} ×${state.treatChicken}"
        treatFlavorButtons["salmon"]?.text = "${t("treat_salmon")} ×${state.treatSalmon}"
        treatFlavorButtons["lobster"]?.text = "${t("treat_lobster")} ×${state.treatLobster}"
        treatFlavorButtons.forEach { (flavor, tv) -> styleSeg(tv, flavor == curFlavor) }

        val stock = state.treatStock(curFlavor)
        if (previewTreatActive) {
            btnTreatToggle.text = t("btn_feed_stop")
            btnTreatToggle.setTextColor(0xFFFF9696.toInt())
            btnTreatToggle.background = roundedBg(0x2BFF5C5C, 10, 0x66FF5C5C, 1)
        } else if (stock >= 1) {
            btnTreatToggle.text = t("btn_feed_start")
            btnTreatToggle.setTextColor(0xFF0B0E15.toInt())
            btnTreatToggle.background = roundedBg(0xFFFFAE42.toInt(), 10)
        } else {
            btnTreatToggle.text = t("btn_feed_empty")
            btnTreatToggle.setTextColor(0xFF9FB0CB.toInt())
            btnTreatToggle.background = roundedBg(0x18FFFFFF, 10, 0x26FFFFFF, 1)
        }
    }

    private fun refreshFishingUi(state: KuroFishingState = KuroPrefs.getFishingState(this)) {
        if (!::btnFishingToggle.isInitialized) return
        val prevUpdating = updatingUi
        updatingUi = true
        try {
            val fishingLive = state.active || isAnyFishingActiveNow()
            fishingCastsBadge.text = String.format(t("fishing_casts_fmt"), state.fishingCasts)
            if (state.fishingCasts <= 0) {
                fishingCastsBadge.setTextColor(0xFFFF9696.toInt())
                fishingCastsBadge.background = roundedBg(0x26FF5C5C, 99)
            } else {
                fishingCastsBadge.setTextColor(0xFF0B0E15.toInt())
                fishingCastsBadge.background = roundedBg(0xFFC8F538.toInt(), 99)
            }

            if (state.luckyCastsLeft > 0) {
                fishingLuckyBadge.text = "✨${state.luckyCastsLeft}"
                fishingLuckyBadge.visibility = View.VISIBLE
            } else {
                fishingLuckyBadge.visibility = View.GONE
            }

            if (fishingLive) {
                btnFishingToggle.text = t("btn_fishing_stop")
                btnFishingToggle.setTextColor(0xFFFF9696.toInt())
                btnFishingToggle.background = roundedBg(0x2BFF5C5C, 12, 0x66FF5C5C, 1)
            } else {
                btnFishingToggle.text = t("btn_fishing_start")
                btnFishingToggle.setTextColor(0xFF0B0E15.toInt())
                btnFishingToggle.background = roundedBg(0xFFC8F538.toInt(), 12)
            }

            styleSeg(btnFishModeAuto, state.playMode != "manual")
            styleSeg(btnFishModeManual, state.playMode == "manual")

            if (swFishingTyping.isChecked != state.typingCountEnabled) {
                swFishingTyping.isChecked = state.typingCountEnabled
            }
            if (state.typingCountEnabled) {
                fishingTypingProgText.text = String.format(
                    t("fishing_typing_prog_fmt"),
                    state.typingProgress,
                    state.keysPerCast
                )
                fishingTypingProgText.visibility = View.VISIBLE
            } else {
                fishingTypingProgText.visibility = View.GONE
            }

            // Secret 1% unlocks: strictly hidden (View.GONE) until actually caught & unlocked!
            crownContainer.visibility = if (state.crownUnlocked) View.VISIBLE else View.GONE
            val wearCrown = state.crownUnlocked && state.wearCrown
            if (swWearCrown.isChecked != wearCrown) {
                swWearCrown.isChecked = wearCrown
            }

            goldRodContainer.visibility = if (state.goldRodUnlocked) View.VISIBLE else View.GONE
            val useGoldRod = state.goldRodUnlocked && state.useGoldRod
            if (swUseGoldRod.isChecked != useGoldRod) {
                swUseGoldRod.isChecked = useGoldRod
            }

            dexChickenPill.text = String.format(t("fishing_dex_chicken_fmt"), state.dexDrumstick)
            dexSalmonPill.text = String.format(t("fishing_dex_salmon_fmt"), state.dexSalmon)
            dexLobsterPill.text = String.format(t("fishing_dex_lobster_fmt"), state.dexLobster)
            dexCrownPill.text = t("fishing_dex_crown")
            dexCrownPill.visibility = if (state.crownUnlocked) View.VISIBLE else View.GONE
        } finally {
            updatingUi = prevUpdating
        }
    }

    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
    private fun buildUi(): View {
        val scroll = ScrollView(this).apply {
            setBackgroundColor(0xFF0B0E15.toInt())
            isFillViewport = true
        }
        mainScrollView = scroll

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(20), dp(18), dp(28))
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime())
            KuroEventBus.postInAppImeVisibilityChanged(imeVisible)
            v.setPadding(
                dp(18) + bars.left,
                dp(16) + bars.top,
                dp(18) + bars.right,
                dp(28) + bars.bottom
            )
            insets
        }
        scroll.addView(
            root,
            ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        )

        // Header
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val titleCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        titleCol.addView(TextView(this).apply {
            text = "🐈‍⬛ KuroCat Android"
            setTextColor(0xFFF4F6FA.toInt())
            textSize = 23f
            typeface = Typeface.DEFAULT_BOLD
        })
        titleCol.addView(TextView(this).apply {
            text = t("subtitle")
            setTextColor(0xFF8F9DB5.toInt())
            textSize = 12.5f
            setPadding(0, dp(2), 0, 0)
        })
        header.addView(titleCol)
        header.addView(TextView(this).apply {
            text = t("skins_badge")
            setTextColor(0xFF0B0E15.toInt())
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0xFFC8F538.toInt(), 99)
            setPadding(dp(11), dp(5), dp(11), dp(5))
        })
        root.addView(header)

        // Live Interactive Preview Card
        val previewCard = FrameLayout(this).apply {
            background = roundedBg(0xFF131824.toInt(), 20, 0x33FFFFFF, 1)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(238)).apply {
                topMargin = dp(14)
            }
        }
        previewCardView = previewCard
        val loadingLabel = TextView(this).apply {
            text = t("waking")
            setTextColor(0xFF8F9DB5.toInt())
            textSize = 13.5f
            gravity = Gravity.CENTER
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
            )
        }
        previewCard.addView(loadingLabel)
        previewBadge = TextView(this).apply {
            text = t("preview_hint")
            setTextColor(0xFFA9B7CE.toInt())
            textSize = 11.5f
            background = roundedBg(0x9910141F.toInt(), 99, 0x26FFFFFF, 1)
            setPadding(dp(10), dp(4), dp(10), dp(4))
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP or Gravity.START
            ).apply {
                setMargins(dp(12), dp(10), 0, 0)
            }
        }
        previewCard.addView(previewBadge)
        previewCard.postDelayed({
            if (isFinishing || isDestroyed) return@postDelayed
            val assetLoader = WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
                .build()
            val rubSlop = dp(8).toFloat()
            val rubSlopSq = rubSlop * rubSlop
            var downX = 0f
            var downY = 0f
            var downAt = 0L
            var rubbing = false
            var lastMoveJsAt = 0L
            val wv = WebView(this).apply {
                setBackgroundColor(Color.TRANSPARENT)
                overScrollMode = View.OVER_SCROLL_NEVER
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = true
                settings.mediaPlaybackRequiresUserGesture = false
                settings.cacheMode = WebSettings.LOAD_DEFAULT
                addJavascriptInterface(object {
                    @JavascriptInterface
                    fun onTreatEnded() {
                        runOnUiThread {
                            previewTreatActive = false
                            refreshTreatUi()
                        }
                    }

                    @JavascriptInterface
                    fun onTreatEndedWithSession(sessionId: Int) {
                        runOnUiThread {
                            if (sessionId != treatSessionId) return@runOnUiThread
                            previewTreatActive = false
                            refreshTreatUi()
                        }
                    }

                    @JavascriptInterface
                    fun onTreatSyncActive(active: Boolean, sessionId: Int) {
                        runOnUiThread {
                            if (sessionId != treatSessionId) return@runOnUiThread
                            if (previewTreatActive != active) {
                                previewTreatActive = active
                                refreshTreatUi()
                            }
                        }
                    }

                    @JavascriptInterface
                    fun onMemoryTrimHint() {
                        runOnUiThread {
                            previewWebView?.clearCache(false)
                        }
                    }

                    @JavascriptInterface
                    fun onFishingStateChanged(json: String) {
                        runOnUiThread {
                            val st = KuroPrefs.mergeFishingStateFromJson(this@MainActivity, json)
                            val wasActive = previewFishingActive
                            previewFishingActive = st.active
                            KuroEventBus.previewFishingActive.set(st.active)
                            if (wasActive != st.active) {
                                updatePreviewCardForFishing()
                            }
                            KuroEventBus.postFishingStateChanged(st, "preview")
                            refreshFishingUi(st)
                            refreshTreatUi(st)
                        }
                    }
                }, "KuroAndroidHost")
                webViewClient = object : WebViewClient() {
                    override fun shouldInterceptRequest(
                        view: WebView,
                        request: WebResourceRequest
                    ): WebResourceResponse? = assetLoader.shouldInterceptRequest(request.url)

                    override fun onPageFinished(view: WebView?, url: String?) {
                        previewReady = true
                        loadingLabel.visibility = View.GONE
                        syncPreviewJs()
                        if (previewTreatActive) {
                            val flavor = JSONObject.quote(KuroPrefs.getTreatFlavor(this@MainActivity))
                            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.startTreat($flavor, $treatSessionId);")
                        }
                        if (previewFishingActive) {
                            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.startFishing();")
                        }
                    }
                }
                loadUrl("https://appassets.androidplatform.net/assets/web/android-web.html")
                setOnTouchListener { v, ev ->
                    if (previewFishingActive) {
                        when (ev.actionMasked) {
                            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE, MotionEvent.ACTION_POINTER_DOWN -> {
                                KuroEventBus.markPetTouchDown()
                                v.parent?.requestDisallowInterceptTouchEvent(true)
                            }
                            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                                v.parent?.requestDisallowInterceptTouchEvent(false)
                            }
                        }
                        return@setOnTouchListener false
                    }
                    val w = v.width.coerceAtLeast(1).toFloat()
                    val h = v.height.coerceAtLeast(1).toFloat()
                    val nx = (if (ev.x.isFinite()) ev.x / w else 0.5f).coerceIn(0f, 1f)
                    val ny = (if (ev.y.isFinite()) ev.y / h else 0.5f).coerceIn(0f, 1f)
                    when (ev.actionMasked) {
                        MotionEvent.ACTION_DOWN -> {
                            KuroEventBus.markPetTouchDown()
                            v.parent?.requestDisallowInterceptTouchEvent(true)
                            downX = ev.x
                            downY = ev.y
                            downAt = System.currentTimeMillis()
                            rubbing = false
                            lastMoveJsAt = 0L
                            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onPreviewTouch('down', $nx, $ny, false, false);")
                            true
                        }
                        MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_POINTER_UP -> {
                            v.parent?.requestDisallowInterceptTouchEvent(true)
                            true
                        }
                        MotionEvent.ACTION_MOVE -> {
                            v.parent?.requestDisallowInterceptTouchEvent(true)
                            val dx = ev.x - downX
                            val dy = ev.y - downY
                            if (!rubbing && (dx * dx + dy * dy) >= rubSlopSq) {
                                rubbing = true
                            }
                            val now = System.currentTimeMillis()
                            if (now - lastMoveJsAt >= 16L) {
                                lastMoveJsAt = now
                                evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onPreviewTouch('move', $nx, $ny, $rubbing, false);")
                            }
                            true
                        }
                        MotionEvent.ACTION_UP -> {
                            v.parent?.requestDisallowInterceptTouchEvent(false)
                            val wasRubbing = rubbing
                            rubbing = false
                            val isTap = !wasRubbing && (System.currentTimeMillis() - downAt) < 450L
                            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onPreviewTouch('up', $nx, $ny, $wasRubbing, $isTap);")
                            true
                        }
                        MotionEvent.ACTION_CANCEL -> {
                            v.parent?.requestDisallowInterceptTouchEvent(false)
                            val wasRubbing = rubbing
                            rubbing = false
                            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onPreviewTouch('cancel', $nx, $ny, $wasRubbing, false);")
                            true
                        }
                        else -> false
                    }
                }
            }
            previewWebView = wv
            previewCard.addView(
                wv,
                0,
                FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.MATCH_PARENT
                )
            )
        }, 120L)
        root.addView(previewCard)

        // Primary Start / Stop Floating Pet Button
        mainToggleBtn = TextView(this).apply {
            text = t("btn_start")
            gravity = Gravity.CENTER
            textSize = 16.5f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(0xFF0B0E15.toInt())
            background = roundedBg(0xFFC8F538.toInt(), 16)
            setPadding(dp(16), dp(15), dp(16), dp(15))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(14)
            }
            setOnClickListener { onClickMainToggle() }
        }
        root.addView(mainToggleBtn)

        // 2-Step Permission Setup Card
        val permCard = makeCard(root, t("card_perms"))
        val (ovBadge, ovBtn) = addPermissionRow(
            permCard,
            t("perm_overlay_title"),
            t("perm_overlay_desc"),
            t("btn_enable")
        ) {
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:$packageName")
            )
            startActivity(intent)
        }
        overlayStatusBadge = ovBadge
        overlayPermBtn = ovBtn

        addDivider(permCard)

        val (a11yBadge, a11yBtn) = addPermissionRow(
            permCard,
            t("perm_a11y_title"),
            t("perm_a11y_desc"),
            t("btn_enable")
        ) {
            Toast.makeText(this, t("toast_a11y_guide"), Toast.LENGTH_LONG).show()
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
        }
        a11yStatusBadge = a11yBadge
        a11yPermBtn = a11yBtn

        // Skin, Render Mode, Collar & Treat Feeding Card
        val skinCard = makeCard(root, t("card_skin"))
        val skinScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
        }
        val skinRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        KuroPrefs.SKINS.forEachIndexed { idx, skin ->
            val btn = TextView(this).apply {
                text = "${skin.emoji} ${KuroI18n.skinName(this@MainActivity, skin.id)}"
                textSize = 13.5f
                typeface = Typeface.DEFAULT_BOLD
                setPadding(dp(14), dp(9), dp(14), dp(9))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply {
                    if (idx > 0) leftMargin = dp(8)
                }
                setOnClickListener {
                    KuroPrefs.setBreed(this@MainActivity, skin.id)
                    if (skin.id == "dafeiyu" && previewTreatActive) {
                        stopPreviewTreat()
                    }
                    KuroEventBus.postSettingsChanged()
                    refreshAllUi()
                }
            }
            skinButtons[skin.id] = btn
            skinRow.addView(btn)
        }
        skinScroll.addView(skinRow)
        skinCard.addView(skinScroll)

        addSubLabel(skinCard, t("label_render"))
        val renderRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        btnRender3d = makeSegButton(t("render_3d")) {
            KuroPrefs.setRenderMode(this, "3d")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnRender3dFlat = makeSegButton(t("render_3d_flat")) {
            KuroPrefs.setRenderMode(this, "3d-flat")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnRender2d = makeSegButton(t("render_2d")) {
            KuroPrefs.setRenderMode(this, "2d")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        renderRow.addView(btnRender3d)
        renderRow.addView(btnRender3dFlat)
        renderRow.addView(btnRender2d)
        skinCard.addView(renderRow)

        collarLabelView = addSubLabel(skinCard, t("label_collar"))
        val collarRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        listOf(
            "none" to t("collar_none"),
            "red" to t("collar_red"),
            "blue" to t("collar_blue"),
            "pink" to t("collar_pink"),
            "green" to t("collar_green")
        ).forEach { (id, label) ->
            val b = makeSegButton(label) {
                KuroPrefs.setCollarColor(this, id)
                KuroEventBus.postSettingsChanged()
                refreshAllUi()
            }
            collarButtons[id] = b
            collarRow.addView(b)
        }
        collarRowView = collarRow
        skinCard.addView(collarRow)

        nameTagContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        swNameTag = addSwitchRow(
            nameTagContainer,
            t("sw_nametag_title"),
            t("sw_nametag_desc")
        ) { checked ->
            val curBreed = KuroPrefs.getBreed(this)
            KuroPrefs.setNameTagHidden(this, curBreed, !checked)
            KuroEventBus.postSettingsChanged()
        }
        skinCard.addView(nameTagContainer)

        // Secret 1% Golden Crown toggle — strictly hidden (View.GONE) until unlocked by fishing!
        crownContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        swWearCrown = addSwitchRow(
            crownContainer,
            t("sw_crown_title"),
            t("sw_crown_desc")
        ) { checked ->
            val next = KuroPrefs.setFishingWearCrown(this, checked)
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setWearCrown($checked);")
            KuroEventBus.postOverlayFishingCommand("toggle-crown", checked.toString())
            refreshFishingUi(next)
        }
        skinCard.addView(crownContainer)

        addSubLabel(skinCard, t("label_treat"))
        val treatFlavorRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        listOf(
            "chicken" to t("treat_chicken"),
            "salmon" to t("treat_salmon"),
            "lobster" to t("treat_lobster")
        ).forEach { (flavor, label) ->
            val b = makeSegButton(label) {
                KuroPrefs.setTreatFlavor(this, flavor)
                refreshAllUi()
            }
            treatFlavorButtons[flavor] = b
            treatFlavorRow.addView(b)
        }
        skinCard.addView(treatFlavorRow)
        btnTreatToggle = TextView(this).apply {
            text = t("btn_feed_start")
            gravity = Gravity.CENTER
            textSize = 13f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(12), dp(10), dp(12), dp(10))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
            setOnClickListener {
                if (previewTreatActive) stopPreviewTreat() else startPreviewTreat()
            }
        }
        skinCard.addView(btnTreatToggle)

        // 3D & 2D Sailboat Fishing Card
        val fishingCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = roundedBg(0xFF141926.toInt(), 18, 0x22FFFFFF, 1)
            setPadding(dp(15), dp(14), dp(15), dp(14))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(14) }
        }
        val fishingHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(10) }
        }
        fishingHeader.addView(TextView(this).apply {
            text = t("card_fishing")
            setTextColor(0xFF9FB0CB.toInt())
            textSize = 12.5f
            typeface = Typeface.DEFAULT_BOLD
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        fishingLuckyBadge = TextView(this).apply {
            text = ""
            visibility = View.GONE
            setTextColor(0xFFFEF08A.toInt())
            textSize = 11f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0x2AFACC15, 99, 0x55FACC15, 1)
            setPadding(dp(7), dp(2), dp(7), dp(2))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { rightMargin = dp(6) }
        }
        fishingHeader.addView(fishingLuckyBadge)
        fishingCastsBadge = TextView(this).apply {
            text = String.format(t("fishing_casts_fmt"), KuroPrefs.INITIAL_FISHING_CASTS)
            setTextColor(0xFF0B0E15.toInt())
            textSize = 11.5f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0xFFC8F538.toInt(), 99)
            setPadding(dp(9), dp(3), dp(9), dp(3))
        }
        fishingHeader.addView(fishingCastsBadge)
        fishingCard.addView(fishingHeader)

        btnFishingToggle = TextView(this).apply {
            text = t("btn_fishing_start")
            gravity = Gravity.CENTER
            textSize = 14f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(12), dp(11), dp(12), dp(11))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            setOnClickListener { onClickFishingToggle() }
        }
        fishingCard.addView(btnFishingToggle)

        addSubLabel(fishingCard, t("label_fishing_mode"), topMarginDp = 12)
        val fishModeRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        btnFishModeAuto = makeSegButton(t("fishing_mode_auto")) {
            val next = KuroPrefs.setFishingPlayMode(this, "companion")
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setFishingPlayMode('companion');")
            KuroEventBus.postOverlayFishingCommand("set-play-mode", "companion")
            refreshFishingUi(next)
        }
        btnFishModeManual = makeSegButton(t("fishing_mode_manual")) {
            val next = KuroPrefs.setFishingPlayMode(this, "manual")
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setFishingPlayMode('manual');")
            KuroEventBus.postOverlayFishingCommand("set-play-mode", "manual")
            refreshFishingUi(next)
        }
        fishModeRow.addView(btnFishModeAuto)
        fishModeRow.addView(btnFishModeManual)
        fishingCard.addView(fishModeRow)

        addDivider(fishingCard)
        swFishingTyping = addSwitchRow(
            fishingCard,
            t("sw_fishing_typing_title"),
            t("sw_fishing_typing_desc")
        ) { checked ->
            val next = KuroPrefs.setFishingTypingCountEnabled(this, checked)
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setFishingTypingCount($checked);")
            KuroEventBus.postOverlayFishingCommand("set-typing-count", checked.toString())
            refreshFishingUi(next)
        }
        fishingTypingProgText = TextView(this).apply {
            text = ""
            visibility = View.GONE
            setTextColor(0xFFC8F538.toInt())
            textSize = 11.5f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(0, dp(6), 0, 0)
        }
        fishingCard.addView(fishingTypingProgText)

        // Secret Golden Rod toggle — strictly hidden (View.GONE) until unlocked by fishing!
        goldRodContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        addDivider(goldRodContainer)
        swUseGoldRod = addSwitchRow(
            goldRodContainer,
            t("sw_gold_rod_title"),
            t("sw_gold_rod_desc")
        ) { checked ->
            val next = KuroPrefs.setFishingUseGoldRod(this, checked)
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setUseGoldRod($checked);")
            KuroEventBus.postOverlayFishingCommand("toggle-gold-rod", checked.toString())
            refreshFishingUi(next)
        }
        fishingCard.addView(goldRodContainer)

        val dexRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(12) }
        }
        fun makeDexPill(gold: Boolean = false): TextView = TextView(this).apply {
            gravity = Gravity.CENTER
            textSize = 11.5f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(if (gold) 0xFFFEF08A.toInt() else 0xFFDCE4F2.toInt())
            background = if (gold) {
                roundedBg(0x2AFACC15, 9, 0x55FACC15, 1)
            } else {
                roundedBg(0x14FFFFFF, 9, 0x20FFFFFF, 1)
            }
            setPadding(dp(6), dp(6), dp(6), dp(6))
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                setMargins(dp(2), 0, dp(2), 0)
            }
        }
        dexChickenPill = makeDexPill()
        dexSalmonPill = makeDexPill()
        dexLobsterPill = makeDexPill()
        dexCrownPill = makeDexPill(gold = true).apply { visibility = View.GONE }
        dexRow.addView(dexChickenPill)
        dexRow.addView(dexSalmonPill)
        dexRow.addView(dexLobsterPill)
        dexRow.addView(dexCrownPill)
        fishingCard.addView(dexRow)
        root.addView(fishingCard)

        // Keyboard Layout & Scale Card
        val styleCard = makeCard(root, t("card_style"))

        val kbRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        btnLayout65 = makeSegButton(t("kb_65")) {
            KuroPrefs.setLayout(this, "65")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnLayout98 = makeSegButton(t("kb_98")) {
            KuroPrefs.setLayout(this, "98")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnLayout108 = makeSegButton(t("kb_108")) {
            KuroPrefs.setLayout(this, "108")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnLayoutMac = makeSegButton(t("kb_mac")) {
            KuroPrefs.setLayout(this, "macbook")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        kbRow.addView(btnLayout65)
        kbRow.addView(btnLayout98)
        kbRow.addView(btnLayout108)
        kbRow.addView(btnLayoutMac)
        styleCard.addView(kbRow)

        val orientRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        btnOrientCat = makeSegButton(t("orient_cat")) {
            KuroPrefs.setOrientation(this, "cat")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnOrientViewer = makeSegButton(t("orient_viewer")) {
            KuroPrefs.setOrientation(this, "viewer")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        orientRow.addView(btnOrientCat)
        orientRow.addView(btnOrientViewer)
        styleCard.addView(orientRow)

        addSubLabel(styleCard, t("label_tail"))
        val tailSegRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        btnTailSmart = makeSegButton(t("tail_smart")) {
            KuroPrefs.setTailKeyMode(this, "smart")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnTailEdge = makeSegButton(t("tail_edge")) {
            KuroPrefs.setTailKeyMode(this, "edge")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnTailOff = makeSegButton(t("tail_off")) {
            KuroPrefs.setTailKeyMode(this, "off")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        tailSegRow.addView(btnTailSmart)
        tailSegRow.addView(btnTailEdge)
        tailSegRow.addView(btnTailOff)
        styleCard.addView(tailSegRow)

        val scaleHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(16) }
        }
        scaleHeader.addView(TextView(this).apply {
            text = t("label_scale")
            setTextColor(0xFFE6ECF7.toInt())
            textSize = 14f
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        scaleValueText = TextView(this).apply {
            text = "78%"
            setTextColor(0xFFC8F538.toInt())
            textSize = 13.5f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0x16C8F538, 8)
            setPadding(dp(8), dp(3), dp(8), dp(3))
            setOnClickListener {
                KuroPrefs.setScale(this@MainActivity, 0.78f)
                KuroEventBus.postSettingsChanged()
                refreshAllUi()
                Toast.makeText(this@MainActivity, t("toast_scale_reset"), Toast.LENGTH_SHORT).show()
            }
        }
        scaleHeader.addView(scaleValueText)
        styleCard.addView(scaleHeader)

        scaleSeekBar = SeekBar(this).apply {
            max = 105
            progress = (KuroPrefs.getScale(this@MainActivity) * 100).roundToInt() - 35
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                    val pct = (progress + 35).coerceIn(35, 140)
                    scaleValueText.text = "$pct%"
                    if (fromUser) {
                        KuroPrefs.setScale(this@MainActivity, pct / 100f)
                        KuroEventBus.postSettingsChanged()
                    }
                }
                override fun onStartTrackingTouch(seekBar: SeekBar?) {}
                override fun onStopTrackingTouch(seekBar: SeekBar?) {}
            })
        }
        styleCard.addView(scaleSeekBar)

        val opacityHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(12) }
        }
        opacityHeader.addView(TextView(this).apply {
            text = t("label_opacity")
            setTextColor(0xFFE6ECF7.toInt())
            textSize = 14f
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        opacityValueText = TextView(this).apply {
            text = "100%"
            setTextColor(0xFFC8F538.toInt())
            textSize = 13.5f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0x16C8F538, 8)
            setPadding(dp(8), dp(3), dp(8), dp(3))
            setOnClickListener {
                KuroPrefs.setOpacity(this@MainActivity, 1.0f)
                KuroEventBus.postSettingsChanged()
                refreshAllUi()
                Toast.makeText(this@MainActivity, t("toast_opacity_reset"), Toast.LENGTH_SHORT).show()
            }
        }
        opacityHeader.addView(opacityValueText)
        styleCard.addView(opacityHeader)

        opacitySeekBar = SeekBar(this).apply {
            max = 80
            progress = (KuroPrefs.getOpacity(this@MainActivity) * 100).roundToInt() - 20
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                    val pct = (progress + 20).coerceIn(20, 100)
                    opacityValueText.text = "$pct%"
                    if (fromUser) {
                        KuroPrefs.setOpacity(this@MainActivity, pct / 100f)
                        KuroEventBus.postSettingsChanged()
                    }
                }
                override fun onStartTrackingTouch(seekBar: SeekBar?) {}
                override fun onStopTrackingTouch(seekBar: SeekBar?) {}
            })
        }
        styleCard.addView(opacitySeekBar)

        val resetPosRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(12) }
        }
        resetPosRow.addView(TextView(this).apply {
            text = t("label_reset_pos")
            setTextColor(0xFF8C9AB3.toInt())
            textSize = 12f
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                rightMargin = dp(8)
            }
        })
        resetPosRow.addView(TextView(this).apply {
            text = t("btn_reset_pos")
            setTextColor(0xFFDCE4F2.toInt())
            textSize = 12.5f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0x18FFFFFF, 10, 0x26FFFFFF, 1)
            setPadding(dp(12), dp(7), dp(12), dp(7))
            setOnClickListener {
                KuroPrefs.clearOverlayPos(this@MainActivity)
                if (KuroEventBus.overlayRunning.get()) {
                    val intent = Intent(this@MainActivity, KuroOverlayService::class.java)
                        .setAction(KuroOverlayService.ACTION_RESET_POS)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        startForegroundService(intent)
                    } else {
                        startService(intent)
                    }
                }
                Toast.makeText(this@MainActivity, t("toast_pos_reset"), Toast.LENGTH_SHORT).show()
            }
        })
        styleCard.addView(resetPosRow)

        // Switches & Peripherals Card
        val switchCard = makeCard(root, t("card_switches"))
        swHandover = addSwitchRow(
            switchCard,
            t("sw_handover_title"),
            t("sw_handover_desc")
        ) { checked ->
            KuroPrefs.setLaoWuHandoverEnabled(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swTouchThrough = addSwitchRow(
            switchCard,
            t("sw_lock_title"),
            t("sw_lock_desc")
        ) { checked ->
            KuroPrefs.setTouchThroughLocked(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swPrivacy = addSwitchRow(
            switchCard,
            t("sw_privacy_title"),
            t("sw_privacy_desc")
        ) { checked ->
            KuroPrefs.setPrivacyGuardEnabled(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swBubbles = addSwitchRow(
            switchCard,
            t("sw_bubbles_title"),
            t("sw_bubbles_desc")
        ) { checked ->
            KuroPrefs.setShowKeyBubbles(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swShowMouse = addSwitchRow(
            switchCard,
            t("sw_mouse_title"),
            t("sw_mouse_desc")
        ) { checked ->
            KuroPrefs.setShowMouse(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swSound = addSwitchRow(
            switchCard,
            t("sw_sound_title"),
            t("sw_sound_desc")
        ) { checked ->
            KuroPrefs.setSoundEnabled(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swTypingSound = addSwitchRow(
            switchCard,
            t("sw_typing_title"),
            t("sw_typing_desc")
        ) { checked ->
            KuroPrefs.setTypingSoundEnabled(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swHeadphones = addSwitchRow(
            switchCard,
            t("sw_headphones_title"),
            t("sw_headphones_desc")
        ) { checked ->
            KuroPrefs.setHeadphonesEnabled(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        addSubLabel(switchCard, t("label_gamepad"), topMarginDp = 2)
        val gpRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        btnGpAuto = makeSegButton(t("gp_auto")) {
            KuroPrefs.setGamepadMode(this, "auto")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnGpOn = makeSegButton(t("gp_on")) {
            KuroPrefs.setGamepadMode(this, "on")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnGpOff = makeSegButton(t("gp_off")) {
            KuroPrefs.setGamepadMode(this, "off")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        gpRow.addView(btnGpAuto)
        gpRow.addView(btnGpOn)
        gpRow.addView(btnGpOff)
        switchCard.addView(gpRow)
        addDivider(switchCard)
        swTablet = addSwitchRow(
            switchCard,
            t("sw_tablet_title"),
            t("sw_tablet_desc")
        ) { checked ->
            KuroPrefs.setTabletEnabled(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swFpsEco = addSwitchRow(
            switchCard,
            t("sw_fps_title"),
            t("sw_fps_desc")
        ) { checked ->
            KuroPrefs.setFpsCap(this, if (checked) 30 else 0)
            KuroEventBus.postSettingsChanged()
        }

        // 9-Language Selector Card
        val langCard = makeCard(root, t("card_lang"))
        val langScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
        }
        val langRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        KuroI18n.LANG_OPTIONS.forEachIndexed { idx, opt ->
            val btn = TextView(this).apply {
                text = opt.label
                textSize = 12.5f
                typeface = Typeface.DEFAULT_BOLD
                setPadding(dp(12), dp(8), dp(12), dp(8))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply {
                    if (idx > 0) leftMargin = dp(6)
                }
                setOnClickListener {
                    if (KuroPrefs.getLanguage(this@MainActivity) != opt.code) {
                        KuroPrefs.setLanguage(this@MainActivity, opt.code)
                        KuroEventBus.postSettingsChanged()
                        recreate()
                    }
                }
            }
            langButtons[opt.code] = btn
            langRow.addView(btn)
        }
        langScroll.addView(langRow)
        langCard.addView(langScroll)

        // Built-in Live Test Card
        val testCard = makeCard(root, t("card_test"))
        val normalInput = EditText(this).apply {
            hint = t("hint_normal")
            setHintTextColor(0xFF6B7791.toInt())
            setTextColor(0xFFF4F6FA.toInt())
            textSize = 13.5f
            background = roundedBg(0xFF0D111A.toInt(), 12, 0x2EFFFFFF, 1)
            setPadding(dp(12), dp(11), dp(12), dp(11))
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                    inAppPrivacyActive = false
                    KuroEventBus.postPrivacyChanged(false)
                    if (count == 0 && before > 0) {
                        KuroEventBus.postTypingBurst(1, "delete")
                    } else if (count > 0) {
                        val sinceSensor = System.currentTimeMillis() - KuroEventBus.lastImeSensorEmitMs
                        if (count > 3 || sinceSensor >= 135L) {
                            KuroEventBus.postTypingBurst(count.coerceAtMost(3), "char")
                        }
                    }
                }
                override fun afterTextChanged(s: Editable?) {}
            })
            setOnFocusChangeListener { _, hasFocus ->
                if (hasFocus) {
                    inAppPrivacyActive = false
                    KuroEventBus.postPrivacyChanged(false)
                }
            }
        }
        testCard.addView(normalInput)

        val pwdInput = EditText(this).apply {
            hint = t("hint_pwd")
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            setHintTextColor(0xFF6B7791.toInt())
            setTextColor(0xFFF4F6FA.toInt())
            textSize = 13.5f
            background = roundedBg(0xFF0D111A.toInt(), 12, 0x33FFD859, 1)
            setPadding(dp(12), dp(11), dp(12), dp(11))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
            setOnFocusChangeListener { _, hasFocus ->
                inAppPrivacyActive = hasFocus
                KuroEventBus.postPrivacyChanged(hasFocus && KuroPrefs.isPrivacyGuardEnabled(this@MainActivity))
            }
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                    if (KuroPrefs.isPrivacyGuardEnabled(this@MainActivity)) {
                        inAppPrivacyActive = true
                        KuroEventBus.postPrivacyChanged(true)
                        KuroEventBus.postPrivacyTyping()
                    }
                }
                override fun afterTextChanged(s: Editable?) {}
            })
        }
        testCard.addView(pwdInput)

        // Footer Tip
        root.addView(TextView(this).apply {
            text = t("footer")
            gravity = Gravity.CENTER
            setTextColor(0xFF6F7B94.toInt())
            textSize = 11.5f
            setLineSpacing(dp(3).toFloat(), 1f)
            setPadding(0, dp(16), 0, dp(6))
        })

        return scroll
    }

    private fun addSubLabel(parent: LinearLayout, label: String, topMarginDp: Int = 14): TextView {
        val tv = TextView(this).apply {
            text = label
            setTextColor(0xFFE6ECF7.toInt())
            textSize = 13.5f
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(topMarginDp) }
        }
        parent.addView(tv)
        return tv
    }

    private fun makeCard(parent: LinearLayout, title: String): LinearLayout {
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = roundedBg(0xFF141926.toInt(), 18, 0x22FFFFFF, 1)
            setPadding(dp(15), dp(14), dp(15), dp(14))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(14) }
        }
        card.addView(TextView(this).apply {
            text = title
            setTextColor(0xFF9FB0CB.toInt())
            textSize = 12.5f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(0, 0, 0, dp(10))
        })
        parent.addView(card)
        return card
    }

    private fun addDivider(parent: LinearLayout) {
        parent.addView(View(this).apply {
            setBackgroundColor(0x18FFFFFF)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)).apply {
                topMargin = dp(10)
                bottomMargin = dp(10)
            }
        })
    }

    private fun addPermissionRow(
        parent: LinearLayout,
        title: String,
        desc: String,
        btnText: String,
        onClick: () -> Unit
    ): Pair<TextView, TextView> {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                rightMargin = dp(10)
            }
        }
        val titleRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        titleRow.addView(TextView(this).apply {
            text = title
            setTextColor(0xFFF4F6FA.toInt())
            textSize = 14.5f
            typeface = Typeface.DEFAULT_BOLD
        })
        val badge = TextView(this).apply {
            text = t("badge_disabled")
            textSize = 11f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(7), dp(2), dp(7), dp(2))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { leftMargin = dp(8) }
        }
        titleRow.addView(badge)
        col.addView(titleRow)
        col.addView(TextView(this).apply {
            text = desc
            setTextColor(0xFF8C9AB3.toInt())
            textSize = 12f
            setPadding(0, dp(3), 0, 0)
        })
        row.addView(col)

        val btn = TextView(this).apply {
            text = btnText
            textSize = 12.5f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(12), dp(7), dp(12), dp(7))
            setOnClickListener { onClick() }
        }
        row.addView(btn)
        parent.addView(row)
        return badge to btn
    }

    private fun makeSegButton(label: String, onClick: () -> Unit): TextView {
        return TextView(this).apply {
            text = label
            gravity = Gravity.CENTER
            textSize = 12.5f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(6), dp(9), dp(6), dp(9))
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                setMargins(dp(2), 0, dp(2), 0)
            }
            setOnClickListener { onClick() }
        }
    }

    private fun addSwitchRow(
        parent: LinearLayout,
        title: String,
        desc: String,
        onToggle: (Boolean) -> Unit
    ): SwitchCompat {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                rightMargin = dp(10)
            }
        }
        col.addView(TextView(this).apply {
            text = title
            setTextColor(0xFFF0F4FA.toInt())
            textSize = 14f
            typeface = Typeface.DEFAULT_BOLD
        })
        col.addView(TextView(this).apply {
            text = desc
            setTextColor(0xFF8795AE.toInt())
            textSize = 11.5f
            setPadding(0, dp(2), 0, 0)
        })
        row.addView(col)

        val sw = SwitchCompat(this).apply {
            setOnCheckedChangeListener { _, isChecked ->
                if (!updatingUi) onToggle(isChecked)
            }
        }
        row.addView(sw)
        parent.addView(row)
        return sw
    }

    private fun onClickMainToggle() {
        val running = KuroEventBus.overlayRunning.get()
        val canDraw = Settings.canDrawOverlays(this)
        if (running) {
            KuroOverlayService.stop(this)
            refreshAllUi()
            return
        }
        if (!canDraw) {
            Toast.makeText(this, t("toast_need_overlay"), Toast.LENGTH_SHORT).show()
            startActivity(
                Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:$packageName")
                )
            )
            return
        }
        if (previewFishingActive) {
            stopPreviewFishing()
        }
        KuroOverlayService.start(this)
        refreshAllUi()
    }

    private fun refreshAllUi() {
        updatingUi = true
        try {
            val hasOverlay = Settings.canDrawOverlays(this)
            val hasA11y = isAccessibilityEnabled()
            val running = KuroEventBus.overlayRunning.get()

            if (hasOverlay) {
                overlayStatusBadge.text = t("badge_enabled")
                overlayStatusBadge.setTextColor(0xFF0B0E15.toInt())
                overlayStatusBadge.background = roundedBg(0xFFC8F538.toInt(), 99)
                overlayPermBtn.text = t("btn_ready")
                overlayPermBtn.setTextColor(0xFF9AA8C0.toInt())
                overlayPermBtn.background = roundedBg(0x18FFFFFF, 10)
            } else {
                overlayStatusBadge.text = t("badge_required")
                overlayStatusBadge.setTextColor(0xFFFFD859.toInt())
                overlayStatusBadge.background = roundedBg(0x26FFD859, 99)
                overlayPermBtn.text = t("btn_enable")
                overlayPermBtn.setTextColor(0xFF0B0E15.toInt())
                overlayPermBtn.background = roundedBg(0xFFC8F538.toInt(), 10)
            }

            if (hasA11y) {
                a11yStatusBadge.text = t("badge_enabled")
                a11yStatusBadge.setTextColor(0xFF0B0E15.toInt())
                a11yStatusBadge.background = roundedBg(0xFF5CC8FF.toInt(), 99)
                a11yPermBtn.text = t("btn_ready")
                a11yPermBtn.setTextColor(0xFF9AA8C0.toInt())
                a11yPermBtn.background = roundedBg(0x18FFFFFF, 10)
            } else {
                a11yStatusBadge.text = t("badge_disabled")
                a11yStatusBadge.setTextColor(0xFF9AA8C0.toInt())
                a11yStatusBadge.background = roundedBg(0x1AFFFFFF, 99)
                a11yPermBtn.text = t("btn_enable")
                a11yPermBtn.setTextColor(0xFF0B0E15.toInt())
                a11yPermBtn.background = roundedBg(0xFF5CC8FF.toInt(), 10)
            }

            if (running) {
                mainToggleBtn.text = t("btn_stop")
                mainToggleBtn.setTextColor(0xFFFF9696.toInt())
                mainToggleBtn.background = roundedBg(0x2BFF5C5C, 16, 0x66FF5C5C, 1)
            } else {
                mainToggleBtn.text = t("btn_start")
                mainToggleBtn.setTextColor(0xFF0B0E15.toInt())
                mainToggleBtn.background = roundedBg(0xFFC8F538.toInt(), 16)
            }

            val curBreed = KuroPrefs.getBreed(this)
            if (curBreed == "dafeiyu" && previewTreatActive) {
                stopPreviewTreat()
            }
            KuroPrefs.SKINS.forEach { skin ->
                val tv = skinButtons[skin.id] ?: return@forEach
                if (skin.id == curBreed) {
                    tv.setTextColor(0xFF0B0E15.toInt())
                    tv.background = roundedBg(skin.accentHex, 12)
                } else {
                    tv.setTextColor(0xFFDCE4F2.toInt())
                    tv.background = roundedBg(0x14FFFFFF, 12, 0x22FFFFFF, 1)
                }
            }

            val curRender = KuroPrefs.getRenderMode(this)
            styleSeg(btnRender3d, curRender == "3d")
            styleSeg(btnRender3dFlat, curRender == "3d-flat")
            styleSeg(btnRender2d, curRender == "2d")

            val curCollar = KuroPrefs.getCollarColor(this)
            val collarAllowed = curBreed != "dafeiyu"
            collarLabelView.visibility = if (collarAllowed) View.VISIBLE else View.GONE
            collarRowView.visibility = if (collarAllowed) View.VISIBLE else View.GONE
            collarButtons.forEach { (id, tv) -> styleSeg(tv, id == curCollar) }
            nameTagContainer.visibility = if (collarAllowed && curCollar != "none") View.VISIBLE else View.GONE
            val showNameTag = !KuroPrefs.isNameTagHidden(this, curBreed)
            if (swNameTag.isChecked != showNameTag) {
                swNameTag.isChecked = showNameTag
            }

            val fishingState = KuroPrefs.getFishingState(this).copy(active = isAnyFishingActiveNow())
            refreshTreatUi(fishingState)
            refreshFishingUi(fishingState)

            val curLayout = KuroPrefs.getLayout(this)
            styleSeg(btnLayout65, curLayout == "65")
            styleSeg(btnLayout98, curLayout == "98")
            styleSeg(btnLayout108, curLayout == "108")
            styleSeg(btnLayoutMac, curLayout == "macbook")

            val isViewer = KuroPrefs.getOrientation(this) == "viewer"
            styleSeg(btnOrientCat, !isViewer)
            styleSeg(btnOrientViewer, isViewer)

            val tailMode = KuroPrefs.getTailKeyMode(this)
            styleSeg(btnTailSmart, tailMode == "smart")
            styleSeg(btnTailEdge, tailMode == "edge")
            styleSeg(btnTailOff, tailMode == "off")

            val gpMode = KuroPrefs.getGamepadMode(this)
            styleSeg(btnGpAuto, gpMode == "auto")
            styleSeg(btnGpOn, gpMode == "on")
            styleSeg(btnGpOff, gpMode == "off")

            val curLang = KuroPrefs.getLanguage(this)
            langButtons.forEach { (code, tv) ->
                if (code == curLang) {
                    tv.setTextColor(0xFF0B0E15.toInt())
                    tv.background = roundedBg(0xFFC8F538.toInt(), 10)
                } else {
                    tv.setTextColor(0xFFD1DAEB.toInt())
                    tv.background = roundedBg(0x14FFFFFF, 10)
                }
            }

            val pct = (KuroPrefs.getScale(this) * 100).roundToInt()
            scaleValueText.text = "$pct%"
            if (scaleSeekBar.progress != pct - 35) {
                scaleSeekBar.progress = (pct - 35).coerceIn(0, 105)
            }

            val opacityPct = (KuroPrefs.getOpacity(this) * 100).roundToInt().coerceIn(20, 100)
            opacityValueText.text = "$opacityPct%"
            if (opacitySeekBar.progress != opacityPct - 20) {
                opacitySeekBar.progress = (opacityPct - 20).coerceIn(0, 80)
            }

            if (swHandover.isChecked != KuroPrefs.isLaoWuHandoverEnabled(this)) {
                swHandover.isChecked = KuroPrefs.isLaoWuHandoverEnabled(this)
            }
            if (swTouchThrough.isChecked != KuroPrefs.isTouchThroughLocked(this)) {
                swTouchThrough.isChecked = KuroPrefs.isTouchThroughLocked(this)
            }
            if (swPrivacy.isChecked != KuroPrefs.isPrivacyGuardEnabled(this)) {
                swPrivacy.isChecked = KuroPrefs.isPrivacyGuardEnabled(this)
            }
            if (swBubbles.isChecked != KuroPrefs.isShowKeyBubbles(this)) {
                swBubbles.isChecked = KuroPrefs.isShowKeyBubbles(this)
            }
            if (swShowMouse.isChecked != KuroPrefs.isShowMouse(this)) {
                swShowMouse.isChecked = KuroPrefs.isShowMouse(this)
            }
            if (swSound.isChecked != KuroPrefs.isSoundEnabled(this)) {
                swSound.isChecked = KuroPrefs.isSoundEnabled(this)
            }
            if (swTypingSound.isChecked != KuroPrefs.isTypingSoundEnabled(this)) {
                swTypingSound.isChecked = KuroPrefs.isTypingSoundEnabled(this)
            }
            if (swHeadphones.isChecked != KuroPrefs.isHeadphonesEnabled(this)) {
                swHeadphones.isChecked = KuroPrefs.isHeadphonesEnabled(this)
            }
            if (swTablet.isChecked != KuroPrefs.isTabletEnabled(this)) {
                swTablet.isChecked = KuroPrefs.isTabletEnabled(this)
            }
            val fpsEco = KuroPrefs.getFpsCap(this) == 30
            if (swFpsEco.isChecked != fpsEco) {
                swFpsEco.isChecked = fpsEco
            }
        } finally {
            updatingUi = false
        }

        syncPreviewJs()
    }

    private fun styleSeg(tv: TextView, active: Boolean) {
        if (active) {
            tv.setTextColor(0xFF0B0E15.toInt())
            tv.background = roundedBg(0xFFC8F538.toInt(), 10)
        } else {
            tv.setTextColor(0xFFD1DAEB.toInt())
            tv.background = roundedBg(0x14FFFFFF, 10)
        }
    }

    private fun evalPreviewJs(script: String) {
        if (!previewReady) return
        previewWebView?.evaluateJavascript(script, null)
    }

    private fun syncPreviewJs() {
        val overlayUp = KuroEventBus.overlayRunning.get()
        val json = KuroPrefs.toJsJson(
            ctx = this,
            privacyActive = inAppPrivacyActive || KuroEventBus.privacyActive.get(),
            audioMuted = overlayUp,
            hostRole = "preview",
            countTypingKeys = !overlayUp
        )
        val escaped = JSONObject.quote(json)
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setSettings($escaped);")
    }

    private fun syncPreviewFishingStateJs(state: KuroFishingState) {
        val json = KuroPrefs.fishingStateToJson(state, forceInactive = !previewFishingActive).toString()
        val escaped = JSONObject.quote(json)
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.syncFishingState($escaped);")
    }

    override fun onTypingBurst(count: Int, kind: String) {
        val safeKind = JSONObject.quote(kind)
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onTypingBurst($count, $safeKind);")
    }

    override fun onHardwareKey(vk: Int, isDown: Boolean, repeat: Boolean) {
        if (isDown) {
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onKeyDown($vk, $repeat);")
        } else {
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onKeyUp($vk);")
        }
    }

    override fun onGamepadState(json: String) {
        val escaped = JSONObject.quote(json)
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onGamepadState($escaped);")
    }

    override fun onPrivacyChanged(active: Boolean) {
        val effective = active && KuroPrefs.isPrivacyGuardEnabled(this)
        if (effective && previewTreatActive) {
            stopPreviewTreat()
        }
        if (effective && previewFishingActive) {
            stopPreviewFishing()
        }
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setPrivacyMode($effective);")
    }

    override fun onPrivacyTyping() {
        if (KuroPrefs.isPrivacyGuardEnabled(this)) {
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onPrivacyTyping();")
        }
    }

    override fun onSettingsChanged() {
        refreshAllUi()
    }

    override fun onOverlayStateChanged(running: Boolean) {
        refreshAllUi()
    }

    override fun onFishingStateChanged(state: KuroFishingState, source: String) {
        if (source != "preview") {
            syncPreviewFishingStateJs(state)
        }
        val effective = state.copy(active = state.active || isAnyFishingActiveNow())
        refreshFishingUi(effective)
        refreshTreatUi(effective)
    }
}
