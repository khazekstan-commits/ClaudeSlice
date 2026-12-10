package com.pocketslicer.app

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject

/**
 * Hosts the PocketSlicer web UI (app/src/main/assets/www) in a WebView.
 * The slicer itself runs in JavaScript inside a Web Worker; this class only
 * handles opening files, saving G-code / profiles, and keeping the screen on.
 */
class MainActivity : ComponentActivity() {

    private lateinit var webView: WebView
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingSaveText: String? = null

    // Opening an STL (or a profile .json) from the <input type="file"> in the page
    private val openDocument = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val cb = filePathCallback
        filePathCallback = null
        cb?.onReceiveValue(if (uri != null) arrayOf(uri) else null)
    }

    // Picking several STLs at once (<input type="file" multiple>)
    private val openMultiple = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        val cb = filePathCallback
        filePathCallback = null
        cb?.onReceiveValue(if (uris.isNullOrEmpty()) null else uris.toTypedArray())
    }

    // Saving G-code / profiles
    private val createDocument = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val text = pendingSaveText
        pendingSaveText = null
        val uri = result.data?.data
        if (uri == null || text == null) {
            notifySaved(false, "cancelled")
            return@registerForActivityResult
        }
        Thread {
            try {
                contentResolver.openOutputStream(uri, "wt")?.use { out ->
                    out.bufferedWriter(Charsets.UTF_8).use { it.write(text) }
                } ?: throw IllegalStateException("could not open file")
                runOnUiThread { notifySaved(true, displayName(uri)) }
            } catch (e: Exception) {
                runOnUiThread { notifySaved(false, e.message ?: "error") }
            }
        }.start()
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        // Serve assets from an https origin so Web Workers and fetch work.
        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView = WebView(this)
        setContentView(webView)

        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true          // profiles live in localStorage
            allowFileAccess = false
            allowContentAccess = true
            builtInZoomControls = false
            displayZoomControls = false
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                assetLoader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                // keep everything inside the app; open real web links in the browser
                val url = request.url
                if (url.host == "appassets.androidplatform.net") return false
                startActivity(Intent(Intent.ACTION_VIEW, url))
                return true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams
            ): Boolean {
                filePathCallback?.onReceiveValue(null)
                filePathCallback = callback
                return try {
                    // STL files have no reliable MIME type on Android, so allow everything.
                    if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) openMultiple.launch(arrayOf("*/*"))
                    else openDocument.launch(arrayOf("*/*"))
                    true
                } catch (e: Exception) {
                    filePathCallback = null
                    false
                }
            }
        }

        webView.addJavascriptInterface(Bridge(), "AndroidBridge")

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) webView.goBack() else finish()
            }
        })

        if (savedInstanceState != null) webView.restoreState(savedInstanceState)
        else webView.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    private fun notifySaved(ok: Boolean, msg: String) {
        webView.evaluateJavascript("window.PSOnSaved && window.PSOnSaved($ok, ${JSONObject.quote(msg)})", null)
    }

    private fun displayName(uri: Uri): String {
        contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) return c.getString(0) ?: ""
        }
        return ""
    }

    inner class Bridge {
        /** Called from JS: opens the system "Save as" picker and writes [text] to the chosen file. */
        @JavascriptInterface
        fun saveFile(fileName: String, mimeType: String, text: String) {
            runOnUiThread {
                pendingSaveText = text
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    // Many file managers hide unknown MIME types, so G-code is saved as octet-stream.
                    type = if (mimeType == "application/json") "application/json" else "application/octet-stream"
                    putExtra(Intent.EXTRA_TITLE, fileName)
                }
                try {
                    createDocument.launch(intent)
                } catch (e: Exception) {
                    pendingSaveText = null
                    notifySaved(false, e.message ?: "no file picker available")
                }
            }
        }
    }
}
