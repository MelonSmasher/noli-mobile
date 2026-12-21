package codes.noli.mobile.storage

import android.app.Application
import android.content.Context
import com.facebook.react.modules.network.OkHttpClientFactory
import com.facebook.react.modules.network.OkHttpClientProvider
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package

/**
 * Before React Native starts: its networking client (fetch, XMLHttpRequest, and whatever else asks
 * OkHttpClientProvider) gets no disk cache. React Native's default is a 10 MB OkHttp Cache in
 * cache/http-cache, where cacheable responses, private ones included, would stay on disk
 * (section 9.3 of .noli-port/PORT-PLAN.md). Cookie jar and timeouts stay React Native's own.
 */
class NoliStoragePackage : Package {
    override fun createApplicationLifecycleListeners(context: Context?): List<ApplicationLifecycleListener> =
        listOf(
            object : ApplicationLifecycleListener {
                override fun onCreate(application: Application) {
                    OkHttpClientProvider.setOkHttpClientFactory(memoryOnlyClients)
                }
            },
        )

    companion object {
        /** React Native's client builder without the disk cache it adds when given a Context. */
        val memoryOnlyClients = OkHttpClientFactory { OkHttpClientProvider.createClientBuilder().build() }
    }
}
