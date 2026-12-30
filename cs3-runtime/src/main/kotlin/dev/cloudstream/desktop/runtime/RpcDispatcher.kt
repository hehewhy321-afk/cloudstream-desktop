package dev.cloudstream.desktop.runtime

import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.NullNode
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.lagradost.cloudstream3.APIHolder
import com.lagradost.cloudstream3.ErrorLoadingException
import com.lagradost.cloudstream3.MainPageRequest
import com.lagradost.cloudstream3.SubtitleFile
import com.lagradost.cloudstream3.utils.ExtractorLink
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeout
import java.io.PrintWriter
import java.io.StringWriter
import java.nio.file.Path
import java.util.Collections
import java.util.concurrent.atomic.AtomicLong

class RpcDispatcher(
    private val loader: Cs3Loader,
    private val callTimeoutMs: Long = 60_000L,
    private val emitNotification: (String) -> Unit = {},
    private val onShutdown: () -> Unit = {}
) {
    private val mapper = jacksonObjectMapper()
        .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)
    private val lastGcAtMs = AtomicLong(0L)

    suspend fun handleLine(line: String): String? {
        val trimmed = line.trim().removePrefix("\uFEFF").trim()
        if (trimmed.isEmpty()) return null

        var idNode: JsonNode = NullNode.instance
        return try {
            val root = mapper.readTree(trimmed)
            idNode = root.get("id") ?: NullNode.instance
            val method = root.get("method")?.asText()
                ?: return errorJson(idNode, -32600, "Missing JSON-RPC 'method'", null)
            val params = root.get("params") ?: mapper.createObjectNode()

            val result: Any = if (method == "shutdown") {
                loader.unloadAll()
                onShutdown()
                mapOf("ok" to true)
            } else {
                withTimeout(callTimeoutMs) {
                    dispatch(method, params)
                }
            }
            successJson(idNode, result)
        } catch (t: Throwable) {
            val rootCause = if (t is java.lang.reflect.InvocationTargetException && t.cause != null) t.cause!! else t
            val sw = StringWriter()
            t.printStackTrace(PrintWriter(sw))
            val msg = rootCause.message?.takeIf { it.isNotBlank() } ?: rootCause::class.java.simpleName
            errorJson(idNode, -32000, msg, sw.toString())
        }
    }

    private suspend fun dispatch(method: String, params: JsonNode): Any {
        return when (method) {
            "ping" -> mapOf(
                "ok" to true,
                "javaVersion" to System.getProperty("java.version", "unknown"),
                "loadedPlugins" to loader.loadedCount(),
                "providers" to APIHolder.allProviders.size
            )

            "loadPlugin" -> {
                val path = params.requiredText("path")
                val id = params.requiredText("id")
                loader.loadPlugin(id, Path.of(path))
            }

            "unloadPlugin" -> {
                val id = params.requiredText("id")
                loader.unloadPlugin(id)
                mapOf("ok" to true)
            }

            "listProviders" -> {
                val list = loader.listProviders()
                val now = System.currentTimeMillis()
                val prev = lastGcAtMs.get()
                if (now - prev >= 30_000L && lastGcAtMs.compareAndSet(prev, now)) {
                    Thread {
                        try {
                            System.gc()
                        } catch (_: Throwable) {
                        }
                    }.apply {
                        isDaemon = true
                        name = "cs3-heap-trim"
                        start()
                    }
                }
                list
            }

            "getMainPage" -> {
                val apiName = params.requiredText("apiName")
                val page = params.get("page")?.asInt(1) ?: 1
                val requestId = params.get("requestId")
                    ?.takeIf { !it.isNull && it.isTextual }
                    ?.asText()
                    ?.trim()
                    ?.takeIf { it.isNotEmpty() }
                handleGetMainPage(apiName, page, requestId)
            }

            "search" -> {
                val apiName = params.requiredText("apiName")
                val query = params.requiredText("query")
                val page = params.get("page")?.asInt(1) ?: 1
                handleSearch(apiName, query, page)
            }

            "quickSearch" -> {
                val apiName = params.requiredText("apiName")
                val query = params.requiredText("query")
                handleQuickSearch(apiName, query)
            }

            "load" -> {
                val apiName = params.requiredText("apiName")
                val url = params.requiredText("url")
                handleLoad(apiName, url)
            }

            "loadLinks" -> {
                val apiName = params.requiredText("apiName")
                val data = params.requiredText("data")
                val streamId = params.get("streamId")
                    ?.takeIf { !it.isNull && it.isTextual }
                    ?.asText()
                    ?.trim()
                    ?.takeIf { it.isNotEmpty() }
                handleLoadLinks(apiName, data, streamId)
            }

            "getPluginSettings" -> {
                val pluginId = params.requiredText("pluginId")
                loader.getPluginSettings(pluginId)
            }

            "savePluginSettings" -> {
                val pluginId = params.requiredText("pluginId")
                val domainOverrides = params.stringMap("domainOverrides")
                val entries = params.stringMap("entries")
                loader.savePluginSettings(pluginId, domainOverrides, entries)
            }

            else -> throw IllegalArgumentException("Method not found: $method")
        }
    }

    private suspend fun handleGetMainPage(
        apiName: String,
        page: Int,
        requestId: String? = null
    ): HomePageResponseDto {
        val api = APIHolder.getApiFromName(apiName)
        val mainPages = api.mainPage
        val errors = Collections.synchronizedList(mutableListOf<String>())

        suspend fun fetchSection(
            name: String,
            data: String,
            horizontal: Boolean
        ): com.lagradost.cloudstream3.HomePageResponse? {
            return try {
                val resp = withTimeout(10_000L) {
                    api.getMainPage(page, MainPageRequest(name, data, horizontal))
                }
                if (resp != null && requestId != null && resp.items.isNotEmpty()) {
                    val sectionDtos = resp.items.map { list ->
                        HomePageSectionDto(
                            name = list.name,
                            items = list.list.map { it.toSearchItem(api.name) },
                            isHorizontal = list.isHorizontalImages
                        )
                    }.filter { it.items.isNotEmpty() }
                    if (sectionDtos.isNotEmpty()) {
                        emitHomeSectionFound(requestId, api.name, sectionDtos)
                    }
                }
                resp
            } catch (t: Throwable) {
                if (t is CancellationException) {
                    currentCoroutineContext().ensureActive()
                }
                val errSummary = "${t::class.java.name}: ${t.message ?: "no message"}"
                errors.add(if (name.isNotBlank()) "[$name] $errSummary" else errSummary)
                System.err.println("[RpcDispatcher] getMainPage section '$name' failed: $errSummary")
                t.printStackTrace(System.err)
                null
            }
        }

        val responses = if (mainPages.isEmpty()) {
            listOf(fetchSection("", "", false))
        } else if (api.sequentialMainPage) {
            val out = mutableListOf<com.lagradost.cloudstream3.HomePageResponse?>()
            val cappedDelay = minOf(api.sequentialMainPageDelay, 200L)
            for ((idx, mp) in mainPages.withIndex()) {
                if (idx > 0 && cappedDelay > 0L) {
                    delay(cappedDelay)
                }
                out.add(fetchSection(mp.name, mp.data, mp.horizontalImages))
            }
            out
        } else {
            coroutineScope {
                mainPages.map { mp ->
                    async(Dispatchers.IO) {
                        fetchSection(mp.name, mp.data, mp.horizontalImages)
                    }
                }.awaitAll()
            }
        }

        val sections = responses.filterNotNull().flatMap { resp ->
            resp.items.map { list ->
                HomePageSectionDto(
                    name = list.name,
                    items = list.list.map { it.toSearchItem(api.name) },
                    isHorizontal = list.isHorizontalImages
                )
            }
        }
        if (sections.isEmpty() && errors.isNotEmpty()) {
            throw ErrorLoadingException("All home sections failed: ${errors.first()}")
        }
        val hasNext = responses.any { it?.hasNext == true }
        return HomePageResponseDto(sections = sections, hasNext = hasNext)
    }

    private suspend fun handleSearch(apiName: String, query: String, page: Int): List<SearchItemDto> {
        val api = APIHolder.getApiFromName(apiName)
        val results = api.search(query, page)?.items
            ?: if (page <= 1) api.search(query).orEmpty() else emptyList()
        return results.map { it.toSearchItem(api.name) }
    }

    private suspend fun handleQuickSearch(apiName: String, query: String): List<SearchItemDto> {
        val api = APIHolder.getApiFromName(apiName)
        val results = if (api.hasQuickSearch) {
            api.quickSearch(query) ?: api.search(query, 1)?.items ?: api.search(query).orEmpty()
        } else {
            api.search(query, 1)?.items ?: api.search(query).orEmpty()
        }
        return results.map { it.toSearchItem(api.name) }
    }

    private suspend fun handleLoad(apiName: String, url: String): MediaDetailsDto {
        val api = APIHolder.getApiFromName(apiName)
        val loaded = api.load(url) ?: throw ErrorLoadingException("Provider '$apiName' returned null for $url")
        return loaded.toMediaDetails(api.name)
    }

    private suspend fun handleLoadLinks(
        apiName: String,
        data: String,
        streamId: String? = null
    ): LoadLinksResultDto {
        val api = APIHolder.getApiFromName(apiName)
        val links = Collections.synchronizedList(mutableListOf<ExtractorLink>())
        val subtitles = Collections.synchronizedList(mutableListOf<SubtitleFile>())
        val seenLinkKeys = HashSet<Triple<String, Int, String>>()
        val seenSubKeys = HashSet<Pair<String, String>>()

        try {
            val finished = kotlinx.coroutines.withTimeoutOrNull(22_000L) {
                api.loadLinks(
                    data = data,
                    isCasting = false,
                    subtitleCallback = { sub ->
                        val isNew = synchronized(subtitles) {
                            subtitles.add(sub)
                            seenSubKeys.add(Pair(sub.url, sub.lang))
                        }
                        if (isNew && streamId != null) {
                            emitLoadLinksProgress(streamId = streamId, subtitle = sub.toSubtitleTrackDto())
                        }
                    },
                    callback = { link ->
                        val isNew = synchronized(links) {
                            links.add(link)
                            seenLinkKeys.add(Triple(link.url, link.quality, link.name))
                        }
                        if (isNew && streamId != null) {
                            emitLoadLinksProgress(streamId = streamId, link = link.toStreamLinkDto())
                        }
                    }
                )
                true
            }
            if (finished == null) {
                System.err.println("[RpcDispatcher] loadLinks timed out on $apiName after 22000ms (returning ${links.size} partial links)")
            }
        } catch (t: Throwable) {
            if (t is CancellationException) throw t
            System.err.println("[RpcDispatcher] loadLinks partial failure on $apiName: ${t.message}")
            t.printStackTrace(System.err)
            if (links.isEmpty()) {
                throw t
            }
        }

        val linkDtos = synchronized(links) {
            links.distinctBy { Triple(it.url, it.quality, it.name) }.map { it.toStreamLinkDto() }
        }
        val subDtos = synchronized(subtitles) {
            subtitles.distinctBy { Pair(it.url, it.lang) }.map { it.toSubtitleTrackDto() }
        }
        return LoadLinksResultDto(links = linkDtos, subtitles = subDtos)
    }

    private fun emitHomeSectionFound(
        requestId: String,
        apiName: String,
        sections: List<HomePageSectionDto>
    ) {
        val notification = linkedMapOf<String, Any?>(
            "jsonrpc" to "2.0",
            "method" to "homeSectionFound",
            "params" to linkedMapOf<String, Any?>(
                "requestId" to requestId,
                "apiName" to apiName,
                "sections" to sections
            )
        )
        try {
            emitNotification(mapper.writeValueAsString(notification))
        } catch (t: Throwable) {
            System.err.println("[RpcDispatcher] Failed to emit homeSectionFound: ${t.message}")
        }
    }

    private fun emitLoadLinksProgress(
        streamId: String,
        link: StreamLinkDto? = null,
        subtitle: SubtitleTrackDto? = null
    ) {
        val paramsMap = linkedMapOf<String, Any?>("streamId" to streamId)
        if (link != null) {
            paramsMap["link"] = link
        }
        if (subtitle != null) {
            paramsMap["subtitle"] = subtitle
        }
        val notification = linkedMapOf<String, Any?>(
            "jsonrpc" to "2.0",
            "method" to "loadLinksProgress",
            "params" to paramsMap
        )
        try {
            emitNotification(mapper.writeValueAsString(notification))
        } catch (t: Throwable) {
            System.err.println("[RpcDispatcher] Failed to emit loadLinksProgress: ${t.message}")
        }
    }

    private fun JsonNode.requiredText(field: String): String {
        val node = get(field)
            ?: throw IllegalArgumentException("Missing required param '$field'")
        if (node.isNull || !node.isTextual || node.asText().isBlank()) {
            throw IllegalArgumentException("Param '$field' must be a non-empty string")
        }
        return node.asText()
    }

    private fun JsonNode.stringMap(field: String): Map<String, String> {
        val node = get(field) ?: return emptyMap()
        if (!node.isObject) return emptyMap()
        val out = linkedMapOf<String, String>()
        val fields = node.fields()
        while (fields.hasNext()) {
            val (k, v) = fields.next()
            if (!v.isNull) {
                out[k] = if (v.isTextual) v.asText() else v.toString()
            }
        }
        return out
    }

    private fun successJson(idNode: JsonNode, result: Any): String {
        val envelope = linkedMapOf<String, Any?>(
            "jsonrpc" to "2.0",
            "id" to idNode,
            "result" to result
        )
        return mapper.writeValueAsString(envelope)
    }

    private fun errorJson(idNode: JsonNode, code: Int, message: String, data: String?): String {
        val err = linkedMapOf<String, Any?>(
            "code" to code,
            "message" to message
        )
        if (data != null) {
            err["data"] = data
        }
        val envelope = linkedMapOf<String, Any?>(
            "jsonrpc" to "2.0",
            "id" to idNode,
            "error" to err
        )
        return mapper.writeValueAsString(envelope)
    }
}
