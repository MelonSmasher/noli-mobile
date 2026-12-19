package codes.noli.mobile.qrscanner

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.util.Size
import android.view.ViewGroup
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.UseCase
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * A camera preview that reads QR codes: CameraX frames,
 * decoded by [QrDecoder] on one background thread. It runs only while
 * `active` and the camera is allowed, stops when the activity pauses
 * (CameraX follows its lifecycle), and stops reading after the first code
 * until it is activated again. Frames never leave the device.
 */
class QrScannerView(
    context: Context,
    appContext: AppContext,
) : ExpoView(context, appContext) {
    private val onCode by EventDispatcher()
    private val onCameraError by EventDispatcher()

    private val previewView =
        PreviewView(context).apply {
            implementationMode = PreviewView.ImplementationMode.COMPATIBLE
            scaleType = PreviewView.ScaleType.FILL_CENTER
            // The viewfinder is one element (React Native sets its label); TalkBack doesn't descend into the preview.
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        }
    private val analysisExecutor: ExecutorService = Executors.newSingleThreadExecutor()

    private var active = false
    private var provider: ProcessCameraProvider? = null

    /** The use cases this view bound, which only it unbinds. */
    private var bound: Array<UseCase>? = null

    /** Cleared after a code is read, so later frames aren't decoded until the next activation. */
    @Volatile private var reading = false

    /** The frame's Y plane, reused across frames (analysis thread only). */
    private var frame = ByteArray(0)

    init {
        addView(previewView, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    fun setActive(value: Boolean) {
        if (active == value) return
        active = value
        if (value) start() else stop()
    }

    fun release() {
        active = false
        stop()
        analysisExecutor.shutdown()
    }

    @Suppress("TooGenericExceptionCaught") // Every camera failure must reach the user, not crash the app.
    private fun start() {
        val owner = appContext.currentActivity as? LifecycleOwner
        if (owner == null) {
            fail("The camera can start only while Noli is on screen.")
            return
        }
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            fail("Camera access is off for Noli.")
            return
        }
        reading = true
        val future = ProcessCameraProvider.getInstance(context)
        future.addListener({
            if (!active) return@addListener
            try {
                val cameraProvider = future.get()
                val selector =
                    when {
                        cameraProvider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA) -> {
                            CameraSelector.DEFAULT_BACK_CAMERA
                        }

                        cameraProvider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA) -> {
                            CameraSelector.DEFAULT_FRONT_CAMERA
                        }

                        else -> {
                            fail("This device has no camera.")
                            return@addListener
                        }
                    }
                val preview = Preview.Builder().build().also { it.surfaceProvider = previewView.surfaceProvider }
                val analysis =
                    ImageAnalysis
                        .Builder()
                        .setResolutionSelector(
                            ResolutionSelector
                                .Builder()
                                .setResolutionStrategy(
                                    ResolutionStrategy(
                                        ANALYSIS_SIZE,
                                        ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER,
                                    ),
                                ).build(),
                        ).setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .build()
                analysis.setAnalyzer(analysisExecutor, ::analyze)
                // Only this view's own use cases: another CameraX user (expo-camera) keeps its own.
                bound?.let { cameraProvider.unbind(*it) }
                cameraProvider.bindToLifecycle(owner, selector, preview, analysis)
                provider = cameraProvider
                bound = arrayOf(preview, analysis)
            } catch (error: Exception) {
                fail("The camera couldn't start: ${error.message ?: error.javaClass.simpleName}")
            }
        }, ContextCompat.getMainExecutor(context))
    }

    private fun stop() {
        reading = false
        bound?.let { provider?.unbind(*it) }
        bound = null
    }

    private fun analyze(image: ImageProxy) {
        image.use {
            if (!reading) return
            // YUV_420_888: plane 0 is luminance, one byte per pixel.
            val plane = it.planes[0]
            val buffer = plane.buffer
            val size = buffer.remaining()
            if (frame.size < size) frame = ByteArray(size)
            buffer.get(frame, 0, size)
            val text = QrDecoder.decode(frame, it.width, it.height, plane.rowStride) ?: return
            reading = false
            post { if (active) onCode(mapOf("data" to text)) }
        }
    }

    private fun fail(message: String) {
        post { onCameraError(mapOf("message" to message)) }
    }

    private companion object {
        /** Enough pixels for a phone-held code on a screen, few enough to decode each frame quickly. */
        val ANALYSIS_SIZE = Size(1280, 720)
    }
}
