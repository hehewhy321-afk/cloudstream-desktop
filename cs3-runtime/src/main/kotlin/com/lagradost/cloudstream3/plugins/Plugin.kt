package com.lagradost.cloudstream3.plugins

import android.content.Context
import com.lagradost.cloudstream3.APIHolder
import com.lagradost.cloudstream3.MainAPI
import com.lagradost.cloudstream3.utils.ExtractorApi
import com.lagradost.cloudstream3.utils.extractorApis

@Target(AnnotationTarget.CLASS)
@Retention(AnnotationRetention.RUNTIME)
annotation class CloudstreamPlugin

abstract class BasePlugin {
    var openSettings: ((Context) -> Unit)? = null
    var __filename: String? = null

    internal val registeredApis = mutableListOf<MainAPI>()
    internal val registeredExtractors = mutableListOf<ExtractorApi>()

    open fun load(context: Context) {}
    open fun load() {}
    open fun beforeUnload() {}

    fun registerMainAPI(api: MainAPI) {
        api.sourcePlugin = __filename ?: APIHolder.currentPluginScope.get()
        registeredApis.add(api)
        APIHolder.registerProvider(api, api.sourcePlugin)
    }

    fun registerExtractorAPI(extractor: ExtractorApi) {
        registeredExtractors.add(extractor)
        if (!extractorApis.contains(extractor)) {
            extractorApis.add(extractor)
        }
        APIHolder.registerExtractor(extractor, __filename ?: APIHolder.currentPluginScope.get())
    }

    fun reload() {
        // No-op on desktop sidecar; reload is managed by Cs3Loader
    }
}

abstract class Plugin : BasePlugin()
