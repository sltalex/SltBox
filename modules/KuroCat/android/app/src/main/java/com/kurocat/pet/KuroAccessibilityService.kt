package com.kurocat.pet

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.InputType
import android.util.Log
import android.view.Gravity
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import org.json.JSONObject
import java.util.Locale

/**
 * Privacy-first AccessibilityService for KuroCat Android:
 * - Drives cat / BigFish typing rhythm purely from event character-count deltas and a
 *   coordinate-free `TYPE_ACCESSIBILITY_OVERLAY` outside-touch pulse attached ONLY while the
 *   soft keyboard is open (NEVER stores, reads, or transmits typed text or tap coordinates!).
 * - Detects password fields via `isPassword` / `InputType`, semantic field metadata (viewId, hint,
 *   contentDescription, labeledBy — never `src.text`), custom financial password classes, and
 *   payment PIN keyboard/dialog titles to automatically close eyes / cover eyes.
 * - Captures physical Bluetooth/USB keyboard KeyEvents (returning `false` so keys are never consumed).
 */
class KuroAccessibilityService : AccessibilityService(), KuroPetListener {

    companion object {
        // Explicit denylist mirrored from `src-tauri/src/privacy.rs` (#163) to prevent false
        // positives on search bars, omniboxes, OTP fields, or chat/editor inputs while NEVER
        // suppressing combined password fields like "账号密码" / "邮箱密码" / "Account Password".
        private val DENY_SUBSTRINGS = arrayOf(
            "搜索",
            "查找",
            "地址",
            "网址",
            "验证码",
            "动态码",
            "短信",
            "图形码",
            "备注",
            "标题",
            "正文",
            "评论",
            "聊天",
            "消息",
            "search",
            "find",
            "address",
            "url",
            "captcha",
            "otp",
            "sms",
            "filter",
            "query",
            "chat",
            "message",
            "comment",
            "editor",
            "console",
            "terminal",
        )

        private val PASSWORD_TOKENS = setOf(
            "password",
            "passcode",
            "passwd",
            "passphrase",
            "pwd",
            "pin",
        )

        private val CUSTOM_PWD_CLASS_KEYWORDS = arrayOf(
            "pwd",
            "pass",
            "safeedit",
            "securityedit",
            "pininput",
        )

        private val CUSTOM_PWD_CLASS_EXCLUDES = arrayOf(
            "list",
            "button",
            "viewgroup",
            "recycler",
            "compass",
            "passenger",
        )

        private val PASSWORD_WINDOW_KEYWORDS = arrayOf(
            "支付密码",
            "安全键盘",
            "密码键盘",
            "交易密码",
            "资金密码",
        )

        private val PASSWORD_WINDOW_ASCII_KEYWORDS = arrayOf(
            "paypwddialog",
            "safekeyboard",
            "pwdkeyboard",
            "passwordkeyboard",
        )

        private val TRANSIENT_PKG_SUBSTRINGS = arrayOf(
            "inputmethod",
            "keyboard",
            "gboard",
            "sogou",
            "baidu.input",
            "iflytek",
            "xunfei",
            "systemui",
            "autofill",
            "honeyboard",
            "swiftkey",
            "wetype",
            "qqpinyin",
            "com.kurocat.pet",
        )

        private val NON_IME_SUFFIXES = arrayOf(
            "time",
            "anime",
            "prime",
            "crime",
            "mime",
            "chime",
            "slime",
        )
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val delayedImeRefreshRunnable = Runnable { refreshImeWindowState(force = true) }
    private val secondDelayedImeRefreshRunnable = Runnable { refreshImeWindowState(force = true) }
    private var imeTouchSensorView: View? = null
    private var lastImeTouchSensorMs = 0L
    private var pendingImeTouchRunnable: Runnable? = null
    private var lastTextEventMs = 0L
    private var lastClickEventMs = 0L
    private var lastImeContentPulseMs = 0L
    private var lastSelectionEventMs = 0L
    private var lastSelectionIndex = -1
    private var lastSelectionPkg: String? = null
    private var lastWindowsRefreshMs = 0L
    private var lastDefaultImeQueryMs = 0L
    private var cachedDefaultImePkg: String? = null
    private var activeImeWindowId = -1
    private var gamepadButtonsMask = 0
    private var gamepadLtDown = false
    private var gamepadRtDown = false
    private val gamepadIdleRunnable = Runnable {
        gamepadButtonsMask = 0
        gamepadLtDown = false
        gamepadRtDown = false
        emitGamepadSnapshot(active = false)
    }

    private fun emitGamepadSnapshot(active: Boolean) {
        val json = JSONObject().apply {
            put("active", active)
            put("lx", 0.0)
            put("ly", 0.0)
            put("rx", 0.0)
            put("ry", 0.0)
            put("lt", if (gamepadLtDown) 1.0 else 0.0)
            put("rt", if (gamepadRtDown) 1.0 else 0.0)
            put("buttons", gamepadButtonsMask)
        }.toString()
        KuroEventBus.postGamepadState(json)
    }

    private fun handleGamepadKeyEvent(event: KeyEvent): Boolean {
        val isGamepadSource = (event.source and InputDevice.SOURCE_GAMEPAD) == InputDevice.SOURCE_GAMEPAD ||
            (event.source and InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK
        val isDown = event.action == KeyEvent.ACTION_DOWN
        val isUp = event.action == KeyEvent.ACTION_UP
        if (!isDown && !isUp) return false

        val mask = when (event.keyCode) {
            KeyEvent.KEYCODE_BUTTON_A -> 1 shl 0
            KeyEvent.KEYCODE_BUTTON_B -> 1 shl 1
            KeyEvent.KEYCODE_BUTTON_X -> 1 shl 2
            KeyEvent.KEYCODE_BUTTON_Y -> 1 shl 3
            KeyEvent.KEYCODE_BUTTON_L1 -> 1 shl 4
            KeyEvent.KEYCODE_BUTTON_R1 -> 1 shl 5
            KeyEvent.KEYCODE_DPAD_UP -> if (isGamepadSource) 1 shl 6 else 0
            KeyEvent.KEYCODE_DPAD_DOWN -> if (isGamepadSource) 1 shl 7 else 0
            KeyEvent.KEYCODE_DPAD_LEFT -> if (isGamepadSource) 1 shl 8 else 0
            KeyEvent.KEYCODE_DPAD_RIGHT -> if (isGamepadSource) 1 shl 9 else 0
            KeyEvent.KEYCODE_BUTTON_START -> 1 shl 10
            KeyEvent.KEYCODE_BUTTON_SELECT -> 1 shl 11
            else -> 0
        }
        val isL2 = event.keyCode == KeyEvent.KEYCODE_BUTTON_L2
        val isR2 = event.keyCode == KeyEvent.KEYCODE_BUTTON_R2
        if (mask == 0 && !isL2 && !isR2) return false

        if (mask != 0) {
            gamepadButtonsMask = if (isDown) gamepadButtonsMask or mask else gamepadButtonsMask and mask.inv()
        }
        if (isL2) gamepadLtDown = isDown
        if (isR2) gamepadRtDown = isDown

        emitGamepadSnapshot(active = true)
        mainHandler.removeCallbacks(gamepadIdleRunnable)
        mainHandler.postDelayed(gamepadIdleRunnable, 12_000L)
        return true
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        // Explicitly refresh serviceInfo at runtime so in-place APK upgrades over older releases
        // immediately pick up new event types and FLAG_RETRIEVE_INTERACTIVE_WINDOWS even on OEM
        // ROMs that cache accessibility XML metadata across updates.
        try {
            serviceInfo?.let { info ->
                info.eventTypes = info.eventTypes or
                    AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED or
                    AccessibilityEvent.TYPE_VIEW_TEXT_SELECTION_CHANGED or
                    AccessibilityEvent.TYPE_VIEW_FOCUSED or
                    AccessibilityEvent.TYPE_VIEW_CLICKED or
                    AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED or
                    AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED or
                    AccessibilityEvent.TYPE_WINDOWS_CHANGED
                info.flags = info.flags or
                    AccessibilityServiceInfo.DEFAULT or
                    AccessibilityServiceInfo.FLAG_REQUEST_FILTER_KEY_EVENTS or
                    AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS or
                    AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
                serviceInfo = info
            }
        } catch (_: Throwable) {
            // Safe fallback on restricted builds
        }
        KuroEventBus.accessibilityConnected.set(true)
        KuroEventBus.register(this)
        refreshDefaultImePackage(force = true)
        refreshImeWindowState(force = true)
        syncImeTouchSensor()
        KuroEventBus.postSettingsChanged()
    }

    override fun onInterrupt() {
        // Nothing to interrupt
    }

    override fun onDestroy() {
        KuroEventBus.unregister(this)
        mainHandler.removeCallbacks(delayedImeRefreshRunnable)
        mainHandler.removeCallbacks(secondDelayedImeRefreshRunnable)
        mainHandler.removeCallbacks(gamepadIdleRunnable)
        cancelPendingImeTouch()
        detachImeTouchSensor()
        KuroEventBus.accessibilityConnected.set(false)
        KuroEventBus.postImeVisibilityChanged(false)
        KuroEventBus.postPrivacyChanged(false)
        KuroEventBus.postSettingsChanged()
        super.onDestroy()
    }

    private fun cancelPendingImeTouch() {
        pendingImeTouchRunnable?.let { mainHandler.removeCallbacks(it) }
        pendingImeTouchRunnable = null
    }

    private fun scheduleDelayedImeRefresh() {
        mainHandler.removeCallbacks(delayedImeRefreshRunnable)
        mainHandler.removeCallbacks(secondDelayedImeRefreshRunnable)
        mainHandler.postDelayed(delayedImeRefreshRunnable, 180L)
        mainHandler.postDelayed(secondDelayedImeRefreshRunnable, 440L)
    }

    /**
     * Privacy-safe 1x1 transparent sensor hosted in AccessibilityService with
     * `TYPE_ACCESSIBILITY_OVERLAY` (Z-order layer 30+, strictly ABOVE `TYPE_INPUT_METHOD` at 14/15
     * and treated as a trusted overlay on Android 12+ so untrusted-touch occlusion never drops it).
     *
     * Attached ONLY while the soft keyboard is visible and a KuroCat pet view is visible.
     * Receives coordinate-free `MotionEvent.ACTION_OUTSIDE` on every finger-down tap on 9-key,
     * 16-key, and 26-key Chinese/English IMEs (including custom-Canvas keyboards like Sogou /
     * Baidu / WeType / iFlytek / OEM IMEs) without ever reading tap coordinates or typed text.
     */
    private fun syncImeTouchSensor() {
        val shouldAttach = KuroEventBus.accessibilityConnected.get() &&
            KuroEventBus.imeVisible.get() &&
            KuroEventBus.isAnyPetVisible()
        if (!shouldAttach) {
            detachImeTouchSensor()
            return
        }
        if (imeTouchSensorView != null) return

        val wm = getSystemService(WINDOW_SERVICE) as? WindowManager ?: return
        val sensor = object : View(this) {
            override fun onTouchEvent(event: MotionEvent): Boolean {
                if (event.actionMasked == MotionEvent.ACTION_OUTSIDE) {
                    onImeOutsideTouch()
                }
                return false
            }
        }.apply {
            setBackgroundColor(Color.TRANSPARENT)
            isClickable = false
            isFocusable = false
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        val lp = WindowManager.LayoutParams(
            1,
            1,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = 0
            y = 0
        }
        try {
            wm.addView(sensor, lp)
            imeTouchSensorView = sensor
            if (Log.isLoggable("KuroCat", Log.DEBUG)) {
                Log.d("KuroCat", "imeSensorAttached type=TYPE_ACCESSIBILITY_OVERLAY")
            }
        } catch (t: Throwable) {
            imeTouchSensorView = null
            Log.w("KuroCat", "imeSensorAttachFailed: ${t.javaClass.simpleName}")
        }
    }

    private fun detachImeTouchSensor() {
        cancelPendingImeTouch()
        val sensor = imeTouchSensorView ?: return
        imeTouchSensorView = null
        try {
            val wm = getSystemService(WINDOW_SERVICE) as? WindowManager
            wm?.removeView(sensor)
            if (Log.isLoggable("KuroCat", Log.DEBUG)) {
                Log.d("KuroCat", "imeSensorDetached")
            }
        } catch (_: Throwable) {
        }
    }

    private fun onImeOutsideTouch() {
        if (!KuroEventBus.imeVisible.get() || !KuroEventBus.isAnyPetVisible()) return
        val tapMs = System.currentTimeMillis()
        val privacyGuardOn = KuroPrefs.isPrivacyGuardEnabled(this)

        if (KuroEventBus.privacyActive.get() && privacyGuardOn) {
            if (tapMs - lastImeTouchSensorMs >= 95L) {
                lastImeTouchSensorMs = tapMs
                if (Log.isLoggable("KuroCat", Log.DEBUG)) {
                    Log.d("KuroCat", "imeSensorPrivacyPulse")
                }
                KuroEventBus.postPrivacyTyping()
            }
            return
        }

        if (tapMs - lastImeTouchSensorMs < 48L) return
        lastImeTouchSensorMs = tapMs

        // Defer by 24ms (~1.5 frames): if a real TYPE_VIEW_TEXT_CHANGED (e.g. Backspace delete,
        // English direct char, or candidate word commit) or a touch on KuroCat's own floating pet
        // arrives for this tap, cancel cleanly to avoid double-striking or false typing. Otherwise
        // (Chinese 9-key / 26-key composing taps where EditText text hasn't changed yet), fire
        // immediately so every single pinyin tap moves the cat's paws!
        cancelPendingImeTouch()
        val runnable = Runnable {
            pendingImeTouchRunnable = null
            if (!KuroEventBus.imeVisible.get() || !KuroEventBus.isAnyPetVisible()) return@Runnable
            if (KuroEventBus.privacyActive.get() && KuroPrefs.isPrivacyGuardEnabled(this)) return@Runnable
            if (KuroEventBus.lastPetTouchDownMs >= tapMs - 55L) {
                if (Log.isLoggable("KuroCat", Log.DEBUG)) {
                    Log.d("KuroCat", "imeSensorSuppressed reason=pet_touch")
                }
                return@Runnable
            }
            if (KuroEventBus.lastTypingSignalMs >= tapMs - 4L) {
                if (Log.isLoggable("KuroCat", Log.DEBUG)) {
                    Log.d("KuroCat", "imeSensorSuppressed reason=text_or_ime_event")
                }
                return@Runnable
            }
            if (Log.isLoggable("KuroCat", Log.DEBUG)) {
                Log.d("KuroCat", "imeSensorEmit kind=char")
            }
            KuroEventBus.lastImeSensorEmitMs = System.currentTimeMillis()
            KuroEventBus.postTypingBurst(1, "char")
        }
        pendingImeTouchRunnable = runnable
        mainHandler.postDelayed(runnable, 24L)
    }

    override fun onImeVisibilityChanged(visible: Boolean) {
        syncImeTouchSensor()
    }

    override fun onPetVisibilityChanged(visible: Boolean) {
        syncImeTouchSensor()
    }

    override fun onOverlayStateChanged(running: Boolean) {
        syncImeTouchSensor()
    }

    private fun refreshDefaultImePackage(force: Boolean = false): String? {
        val now = System.currentTimeMillis()
        if (!force && now - lastDefaultImeQueryMs < 5000L) {
            return cachedDefaultImePkg
        }
        lastDefaultImeQueryMs = now
        cachedDefaultImePkg = try {
            Settings.Secure.getString(contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD)
                ?.substringBefore('/')
                ?.lowercase(Locale.ROOT)
                ?.takeIf { it.isNotBlank() }
        } catch (_: Throwable) {
            cachedDefaultImePkg
        }
        return cachedDefaultImePkg
    }

    private fun refreshImeWindowState(force: Boolean = false) {
        val now = System.currentTimeMillis()
        if (!force && now - lastWindowsRefreshMs < 120L) return
        lastWindowsRefreshMs = now
        var foundImeId = -1
        try {
            val winList = windows
            if (winList != null) {
                val bounds = Rect()
                for (w in winList) {
                    if (w.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD) {
                        w.getBoundsInScreen(bounds)
                        if (bounds.width() > 0 && bounds.height() > 0) {
                            foundImeId = w.id
                            break
                        }
                    }
                }
                // OEM fallback using parcelled local metadata ONLY (NEVER call `w.root` here:
                // KuroOverlayService's own TYPE_APPLICATION_OVERLAY window appears as TYPE_SYSTEM
                // in `windows`, and calling `w.root` on our own process deadlocks the main thread!).
                if (foundImeId == -1) {
                    for (w in winList) {
                        if (w.type == AccessibilityWindowInfo.TYPE_APPLICATION ||
                            w.type == AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY
                        ) {
                            continue
                        }
                        w.getBoundsInScreen(bounds)
                        if (bounds.width() <= 0 || bounds.height() <= 0) continue
                        val title = w.title?.toString()?.lowercase(Locale.ROOT)
                        if (!title.isNullOrEmpty() && (
                                title.contains("input method") ||
                                    title.contains("keyboard") ||
                                    title.contains("输入法") ||
                                    title.contains("键盘")
                                )
                        ) {
                            foundImeId = w.id
                            break
                        }
                    }
                }
            }
        } catch (_: Throwable) {
            // Safe fallback on restricted OEM builds
        }
        activeImeWindowId = foundImeId
        KuroEventBus.postImeVisibilityChanged(foundImeId != -1)
    }

    private fun isKnownImePackage(rawPkg: String?): Boolean {
        if (rawPkg.isNullOrEmpty()) return false
        val pkg = rawPkg.lowercase(Locale.ROOT)
        if (pkg == packageName.lowercase(Locale.ROOT) || pkg.contains("systemui") || pkg.contains("autofill")) {
            return false
        }
        val activeDefaultIme = refreshDefaultImePackage()
        if (activeDefaultIme != null && pkg == activeDefaultIme) return true
        if (TRANSIENT_PKG_SUBSTRINGS.any { pkg.contains(it) }) return true
        val segments = pkg.split('.', '_', '-')
        return segments.any { seg ->
            seg == "ime" || (seg.endsWith("ime") && NON_IME_SUFFIXES.none { seg.endsWith(it) })
        }
    }

    private fun safeEventSource(event: AccessibilityEvent): AccessibilityNodeInfo? = try {
        event.source
    } catch (_: Throwable) {
        null
    }

    private fun safeRecycle(node: AccessibilityNodeInfo?) {
        if (node == null) return
        try {
            @Suppress("DEPRECATION")
            node.recycle()
        } catch (_: Throwable) {
            // Safe no-op on API 34+ or if already recycled
        }
    }

    private fun isPasswordInputType(inputType: Int): Boolean {
        val cls = inputType and InputType.TYPE_MASK_CLASS
        val variation = inputType and InputType.TYPE_MASK_VARIATION
        return when (cls) {
            InputType.TYPE_CLASS_TEXT -> variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
                variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD ||
                variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
            InputType.TYPE_CLASS_NUMBER -> variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD
            else -> false
        }
    }

    internal fun looksLikePasswordFieldLabel(raw: String?): Boolean {
        if (raw.isNullOrBlank()) return false
        val trimmed = raw.trim()
        if (trimmed.isEmpty() || trimmed.codePointCount(0, trimmed.length) > 64) {
            return false
        }
        val lower = trimmed.lowercase(Locale.ROOT)
        if (DENY_SUBSTRINGS.any { lower.contains(it) }) {
            return false
        }
        if (trimmed.contains("密码") || trimmed.contains("口令")) {
            return true
        }

        // Split ASCII identifiers on non-alphanumeric boundaries AND camelCase transitions
        // (mirrors `looks_like_password_field_label` in `src-tauri/src/privacy.rs`).
        val cur = StringBuilder()
        var prevLower = false
        for (ch in trimmed) {
            if (ch in 'a'..'z' || ch in 'A'..'Z' || ch in '0'..'9') {
                if (ch in 'A'..'Z' && prevLower && cur.isNotEmpty()) {
                    if (cur.toString() in PASSWORD_TOKENS) return true
                    cur.setLength(0)
                }
                prevLower = ch in 'a'..'z'
                cur.append(if (ch in 'A'..'Z') (ch.code + 32).toChar() else ch)
            } else {
                if (cur.isNotEmpty()) {
                    if (cur.toString() in PASSWORD_TOKENS) return true
                    cur.setLength(0)
                }
                prevLower = false
            }
        }
        return cur.isNotEmpty() && cur.toString() in PASSWORD_TOKENS
    }

    private fun isCustomPasswordClass(className: String?): Boolean {
        if (className.isNullOrBlank()) return false
        val simple = className.substringAfterLast('.').lowercase(Locale.ROOT)
        if (simple.isEmpty()) return false
        if (CUSTOM_PWD_CLASS_EXCLUDES.any { simple.contains(it) }) {
            return false
        }
        return CUSTOM_PWD_CLASS_KEYWORDS.any { simple.contains(it) }
    }

    private fun isEligibleForSemanticPasswordCheck(
        src: AccessibilityNodeInfo,
        className: String?,
        eventType: Int
    ): Boolean {
        val simple = className?.substringAfterLast('.')?.lowercase(Locale.ROOT).orEmpty()
        if (simple.contains("button") ||
            simple.contains("checkbox") ||
            simple.contains("switch") ||
            simple.contains("list") ||
            simple.contains("recycler") ||
            simple.contains("spinner") ||
            simple.contains("seekbar") ||
            simple.contains("progressbar")
        ) {
            return false
        }
        if (eventType == AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED) {
            return true
        }
        if (src.isEditable || src.inputType != InputType.TYPE_NULL) {
            return true
        }
        val hasHint = try {
            !src.hintText.isNullOrEmpty()
        } catch (_: Throwable) {
            false
        }
        if (hasHint) return true
        if (simple.contains("edit") || simple.contains("input")) {
            return true
        }
        if (eventType == AccessibilityEvent.TYPE_VIEW_FOCUSED && simple != "textview") {
            return true
        }
        return false
    }

    // NEVER inspect `src.text` here — typed user input must never be read.
    private fun isPasswordNode(src: AccessibilityNodeInfo, eventType: Int): Boolean {
        if (src.isPassword || isPasswordInputType(src.inputType)) {
            return true
        }
        if (src.isMultiLine) {
            return false
        }

        val className = src.className?.toString()
        if (isCustomPasswordClass(className)) {
            return true
        }

        if (!isEligibleForSemanticPasswordCheck(src, className, eventType)) {
            return false
        }

        val viewIdEntry = src.viewIdResourceName?.let { it.substringAfterLast('/', it) }
        if (looksLikePasswordFieldLabel(viewIdEntry)) {
            return true
        }

        val hint = try {
            src.hintText?.toString()
        } catch (_: Throwable) {
            null
        }
        if (looksLikePasswordFieldLabel(hint)) {
            return true
        }

        if (looksLikePasswordFieldLabel(src.contentDescription?.toString())) {
            return true
        }

        val labelNode: AccessibilityNodeInfo? = try {
            src.labeledBy
        } catch (_: Throwable) {
            null
        }
        if (labelNode != null) {
            try {
                if (labelNode != src && looksLikePasswordFieldLabel(labelNode.text?.toString())) {
                    return true
                }
            } finally {
                safeRecycle(labelNode)
            }
        }

        return false
    }

    private fun isPasswordEvent(event: AccessibilityEvent): Boolean {
        if (event.isPassword) return true
        val src = safeEventSource(event) ?: return false
        return try {
            isPasswordNode(src, event.eventType)
        } finally {
            safeRecycle(src)
        }
    }

    private fun matchesPasswordWindowToken(raw: String?, checkDeny: Boolean): Boolean {
        if (raw.isNullOrBlank()) return false
        val trimmed = raw.trim()
        if (trimmed.isEmpty() || trimmed.codePointCount(0, trimmed.length) > 128) return false
        val lower = trimmed.lowercase(Locale.ROOT)
        if (checkDeny && (lower.contains("搜索") || lower.contains("search"))) {
            return false
        }
        if (PASSWORD_WINDOW_KEYWORDS.any { trimmed.contains(it) }) {
            return true
        }
        return PASSWORD_WINDOW_ASCII_KEYWORDS.any { lower.contains(it) }
    }

    private fun isPasswordWindowEvent(event: AccessibilityEvent): Boolean {
        if (event.isPassword) return true
        if (matchesPasswordWindowToken(event.className?.toString(), checkDeny = false)) {
            return true
        }
        if (matchesPasswordWindowToken(event.contentDescription?.toString(), checkDeny = true)) {
            return true
        }
        val texts = event.text
        if (!texts.isNullOrEmpty()) {
            for (cs in texts) {
                if (matchesPasswordWindowToken(cs?.toString(), checkDeny = true)) {
                    return true
                }
            }
        }
        return false
    }

    private fun isTransientImeOrSystemEvent(event: AccessibilityEvent): Boolean {
        val pkg = event.packageName?.toString()?.lowercase(Locale.ROOT)
        if (!pkg.isNullOrEmpty()) {
            if (pkg == packageName.lowercase(Locale.ROOT)) return true
            if (TRANSIENT_PKG_SUBSTRINGS.any { pkg.contains(it) }) return true
            val segments = pkg.split('.', '_', '-')
            if (segments.any { seg ->
                    seg == "ime" || (seg.endsWith("ime") && NON_IME_SUFFIXES.none { seg.endsWith(it) })
                }
            ) {
                return true
            }
        }
        val cls = event.className?.toString()?.lowercase(Locale.ROOT)
        if (!cls.isNullOrEmpty()) {
            if (cls.contains("inputmethod") || cls.contains("softinput") || cls.contains("autofill")) {
                return true
            }
        }
        return false
    }

    private fun isFocusedInputStillPassword(): Boolean {
        val root: AccessibilityNodeInfo = try {
            rootInActiveWindow
        } catch (_: Throwable) {
            null
        } ?: return false
        var focused: AccessibilityNodeInfo? = null
        return try {
            if (root.packageName?.toString() == packageName) return false
            focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
            focused != null && isPasswordNode(focused, AccessibilityEvent.TYPE_VIEW_FOCUSED)
        } catch (_: Throwable) {
            false
        } finally {
            if (focused != null && focused !== root) {
                safeRecycle(focused)
            }
            safeRecycle(root)
        }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        // CRITICAL: Never call `event.source` on events from our own package! Both MainActivity
        // and KuroAccessibilityService share the main thread, so querying `event.source` for our
        // own window deadlocks the AccessibilityInteractionController binder call (5s ANR!).
        // MainActivity handles its own in-app test typing & password boxes directly.
        if (event.packageName?.toString() == packageName) return
        val privacyGuardOn = KuroPrefs.isPrivacyGuardEnabled(this)

        when (event.eventType) {
            AccessibilityEvent.TYPE_WINDOWS_CHANGED -> {
                refreshImeWindowState(force = true)
            }

            AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED -> {
                if (!KuroEventBus.systemImeVisible.get()) {
                    refreshImeWindowState(force = true)
                }
                if (isPasswordEvent(event)) {
                    if (privacyGuardOn) {
                        KuroEventBus.postPrivacyChanged(true)
                        KuroEventBus.postPrivacyTyping()
                    }
                    return
                }

                val added = event.addedCount
                val removed = event.removedCount
                val now = System.currentTimeMillis()

                if (KuroEventBus.privacyActive.get()) {
                    KuroEventBus.postPrivacyChanged(false)
                }

                // Pure delete always triggers backspace paw (even right after an IME touch pulse)
                if (removed > 0 && added <= 0) {
                    if (now - lastTextEventMs < 35L) return
                    lastTextEventMs = now
                    KuroEventBus.postTypingBurst(1, "delete")
                    return
                }

                // Some Chinese IMEs emit composing-span updates with addedCount <= 0 && removedCount <= 0
                if (added <= 0 && removed <= 0) {
                    if (!KuroEventBus.imeVisible.get()) return
                    if (now - lastTextEventMs < 75L || now - KuroEventBus.lastTypingSignalMs < 60L) return
                    lastTextEventMs = now
                    KuroEventBus.postTypingBurst(1, "char")
                    return
                }

                if (now - lastTextEventMs < 35L) return
                lastTextEventMs = now

                // Avoid double-striking if the IME tap sensor already fired on ACTION_DOWN for this tap
                // (typical finger-down to finger-up duration on touchscreen keyboards is 55-120ms).
                if (added <= 3 && now - KuroEventBus.lastImeSensorEmitMs < 135L) return
                if (added == 1 && now - KuroEventBus.lastTypingSignalMs < 48L) return

                when {
                    added >= 4 -> KuroEventBus.postTypingBurst(2, "char")
                    added >= 2 -> KuroEventBus.postTypingBurst(1, "char")
                    else -> KuroEventBus.postTypingBurst(1, "char")
                }
            }

            AccessibilityEvent.TYPE_VIEW_TEXT_SELECTION_CHANGED -> {
                // Catches inline Chinese Pinyin (9-key / 16-key / 26-key) & English composing cursor
                // progression inside EditTexts where TYPE_VIEW_TEXT_CHANGED is deferred until word selection.
                if (privacyGuardOn && (KuroEventBus.privacyActive.get() || event.isPassword)) {
                    return
                }
                if (!KuroEventBus.imeVisible.get()) return
                val from = event.fromIndex
                val to = event.toIndex
                if (from < 0 || from != to) {
                    lastSelectionIndex = -1
                    return
                }
                val pkg = event.packageName?.toString()
                val prevIdx = if (pkg == lastSelectionPkg) lastSelectionIndex else -1
                lastSelectionPkg = pkg
                lastSelectionIndex = from
                if (prevIdx < 0 || prevIdx == from) return

                val now = System.currentTimeMillis()
                // Ignore cursor jumps immediately caused by tapping to focus/move the caret, or
                // selection callbacks trailing a real TYPE_VIEW_TEXT_CHANGED / IME touch sensor pulse.
                if (now - lastClickEventMs < 160L) return
                if (now - lastTextEventMs < 140L || now - KuroEventBus.lastImeSensorEmitMs < 140L) return
                if (now - lastSelectionEventMs < 65L || now - KuroEventBus.lastTypingSignalMs < 55L) return
                lastSelectionEventMs = now
                val delta = from - prevIdx
                if (delta in 1..6) {
                    KuroEventBus.postTypingBurst(1, "char")
                } else if (delta in -3..-1) {
                    KuroEventBus.postTypingBurst(1, "delete")
                }
            }

            AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED -> {
                // Privacy-safe IME candidate/pinyin-strip refresh detector (never reads any text!):
                // When 9-key / 16-key / 26-key Chinese IMEs update their candidate bar before committing
                // characters to the EditText, the TYPE_INPUT_METHOD window emits content changes.
                val pkg = event.packageName?.toString()
                val matchesImePkg = isKnownImePackage(pkg)
                val isFromImeWindow =
                    (activeImeWindowId != -1 && event.windowId == activeImeWindowId) || matchesImePkg
                if (!isFromImeWindow) return

                // OEM ROM fallback: if the active system IME window is actively refreshing content
                // before TYPE_WINDOWS_CHANGED fires, promote imeVisible so the tap sensor attaches too.
                if (matchesImePkg && !KuroEventBus.imeVisible.get()) {
                    if (event.windowId != -1) {
                        activeImeWindowId = event.windowId
                    }
                    KuroEventBus.postImeVisibilityChanged(true)
                }

                // When the trusted TYPE_ACCESSIBILITY_OVERLAY touch sensor is attached, it already
                // receives 1:1 finger-down pulses on every keyboard tap — skip IME subtree/popup
                // animations here to avoid double-strikes and ghost taps during keyboard dismiss.
                if (imeTouchSensorView != null) return

                val changeTypes = event.contentChangeTypes
                val relevant = changeTypes == 0 ||
                    (changeTypes and (
                        AccessibilityEvent.CONTENT_CHANGE_TYPE_TEXT or
                            AccessibilityEvent.CONTENT_CHANGE_TYPE_SUBTREE or
                            AccessibilityEvent.CONTENT_CHANGE_TYPE_CONTENT_DESCRIPTION
                        )) != 0
                if (!relevant) return

                val now = System.currentTimeMillis()
                if (privacyGuardOn && KuroEventBus.privacyActive.get()) {
                    if (now - lastImeContentPulseMs >= 110L) {
                        lastImeContentPulseMs = now
                        KuroEventBus.postPrivacyTyping()
                    }
                    return
                }
                if (now - lastImeContentPulseMs < 75L || now - KuroEventBus.lastTypingSignalMs < 60L) {
                    return
                }
                lastImeContentPulseMs = now
                KuroEventBus.postTypingBurst(1, "char")
            }

            AccessibilityEvent.TYPE_VIEW_FOCUSED -> {
                refreshImeWindowState()
                scheduleDelayedImeRefresh()
                lastSelectionIndex = -1
                val isPwd = isPasswordEvent(event)
                if (isPwd) {
                    KuroEventBus.postPrivacyChanged(privacyGuardOn)
                } else if (KuroEventBus.privacyActive.get() && !isTransientImeOrSystemEvent(event)) {
                    KuroEventBus.postPrivacyChanged(false)
                }
            }

            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED -> {
                refreshImeWindowState(force = true)
                scheduleDelayedImeRefresh()
                // Detect payment PIN keyboards / safe keyboard dialogs immediately
                if (isPasswordWindowEvent(event)) {
                    if (privacyGuardOn) {
                        KuroEventBus.postPrivacyChanged(true)
                    }
                    return
                }
                if (!KuroEventBus.privacyActive.get()) return
                // Ignore transient IME / autofill / SystemUI overlays that appear over password fields
                if (isTransientImeOrSystemEvent(event)) return
                // Keep privacy mode active if the underlying focused input is still a password field
                if (isFocusedInputStillPassword()) return
                KuroEventBus.postPrivacyChanged(false)
            }

            AccessibilityEvent.TYPE_VIEW_CLICKED -> {
                if (privacyGuardOn && KuroEventBus.privacyActive.get()) {
                    KuroEventBus.postPrivacyTyping()
                    return
                }

                val src = safeEventSource(event)
                try {
                    if (src != null && (src.isEditable || src.inputType != InputType.TYPE_NULL)) {
                        // Re-tapping an already-focused EditText (e.g. WeChat / Douyin input bar)
                        // raises the soft keyboard without re-emitting TYPE_VIEW_FOCUSED.
                        refreshImeWindowState()
                        scheduleDelayedImeRefresh()
                    }
                    if (privacyGuardOn &&
                        (event.isPassword || (src != null && isPasswordNode(src, event.eventType)))
                    ) {
                        KuroEventBus.postPrivacyChanged(true)
                        KuroEventBus.postPrivacyTyping()
                        return
                    }

                    val now = System.currentTimeMillis()
                    if (now - lastClickEventMs < 90L) return
                    lastClickEventMs = now

                    if (!KuroPrefs.isShowMouse(this)) return

                    var nx = 0.5f
                    var ny = 0.5f
                    if (src != null) {
                        val r = Rect()
                        src.getBoundsInScreen(r)
                        val dm = resources.displayMetrics
                        if (dm.widthPixels > 0 && dm.heightPixels > 0 && !r.isEmpty) {
                            nx = (r.centerX().toFloat() / dm.widthPixels).coerceIn(0f, 1f)
                            ny = (r.centerY().toFloat() / dm.heightPixels).coerceIn(0f, 1f)
                        }
                    }
                    KuroEventBus.postScreenTap(nx, ny)
                } finally {
                    safeRecycle(src)
                }
            }
        }
    }

    override fun onKeyEvent(event: KeyEvent?): Boolean {
        if (event == null) return false
        if (handleGamepadKeyEvent(event)) {
            return false
        }
        val vk = androidKeyCodeToVk(event.keyCode) ?: return false
        val suppressForPrivacy = KuroEventBus.privacyActive.get() && KuroPrefs.isPrivacyGuardEnabled(this)
        when (event.action) {
            KeyEvent.ACTION_DOWN -> {
                if (suppressForPrivacy) {
                    if (event.repeatCount == 0) {
                        KuroEventBus.postPrivacyTyping()
                    }
                } else {
                    KuroEventBus.postHardwareKey(vk, true, event.repeatCount > 0)
                }
            }
            KeyEvent.ACTION_UP -> {
                if (!suppressForPrivacy) {
                    KuroEventBus.postHardwareKey(vk, false, false)
                }
            }
        }
        // Always return false so KuroCat never intercepts or blocks normal user input!
        return false
    }

    private fun androidKeyCodeToVk(code: Int): Int? = when (code) {
        in KeyEvent.KEYCODE_A..KeyEvent.KEYCODE_Z -> 0x41 + (code - KeyEvent.KEYCODE_A)
        in KeyEvent.KEYCODE_0..KeyEvent.KEYCODE_9 -> 0x30 + (code - KeyEvent.KEYCODE_0)
        KeyEvent.KEYCODE_ENTER -> 0x0D
        KeyEvent.KEYCODE_NUMPAD_ENTER -> 0x10D
        KeyEvent.KEYCODE_SPACE -> 0x20
        KeyEvent.KEYCODE_DEL -> 0x08
        KeyEvent.KEYCODE_FORWARD_DEL -> 0x2E
        KeyEvent.KEYCODE_TAB -> 0x09
        KeyEvent.KEYCODE_ESCAPE -> 0x1B
        KeyEvent.KEYCODE_CAPS_LOCK -> 0x14
        KeyEvent.KEYCODE_SHIFT_LEFT -> 0xA0
        KeyEvent.KEYCODE_SHIFT_RIGHT -> 0xA1
        KeyEvent.KEYCODE_CTRL_LEFT -> 0xA2
        KeyEvent.KEYCODE_CTRL_RIGHT -> 0xA3
        KeyEvent.KEYCODE_ALT_LEFT -> 0xA4
        KeyEvent.KEYCODE_ALT_RIGHT -> 0xA5
        KeyEvent.KEYCODE_META_LEFT -> 0x5B
        KeyEvent.KEYCODE_META_RIGHT -> 0x5C
        KeyEvent.KEYCODE_DPAD_LEFT -> 0x25
        KeyEvent.KEYCODE_DPAD_UP -> 0x26
        KeyEvent.KEYCODE_DPAD_RIGHT -> 0x27
        KeyEvent.KEYCODE_DPAD_DOWN -> 0x28
        KeyEvent.KEYCODE_MINUS -> 0xBD
        KeyEvent.KEYCODE_EQUALS -> 0xBB
        KeyEvent.KEYCODE_LEFT_BRACKET -> 0xDB
        KeyEvent.KEYCODE_RIGHT_BRACKET -> 0xDD
        KeyEvent.KEYCODE_BACKSLASH -> 0xDC
        KeyEvent.KEYCODE_SEMICOLON -> 0xBA
        KeyEvent.KEYCODE_APOSTROPHE -> 0xDE
        KeyEvent.KEYCODE_GRAVE -> 0xC0
        KeyEvent.KEYCODE_COMMA -> 0xBC
        KeyEvent.KEYCODE_PERIOD -> 0xBE
        KeyEvent.KEYCODE_SLASH -> 0xBF
        in KeyEvent.KEYCODE_F1..KeyEvent.KEYCODE_F12 -> 0x70 + (code - KeyEvent.KEYCODE_F1)
        in KeyEvent.KEYCODE_NUMPAD_0..KeyEvent.KEYCODE_NUMPAD_9 -> 0x60 + (code - KeyEvent.KEYCODE_NUMPAD_0)
        else -> null
    }
}
