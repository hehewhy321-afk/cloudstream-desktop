@file:JvmName("MainAPIKt")

package com.lagradost.cloudstream3

import android.util.Base64
import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.json.JsonMapper
import com.fasterxml.jackson.module.kotlin.kotlinModule
import com.lagradost.cloudstream3.utils.AppUtils
import com.lagradost.cloudstream3.utils.ExtractorLink
import com.lagradost.cloudstream3.utils.Qualities
import com.lagradost.cloudstream3.utils.getQualityFromName
import kotlinx.serialization.json.Json
import java.net.URI
import java.nio.charset.StandardCharsets
import java.util.Date
import java.util.EnumSet

val json: Json = Json {
    ignoreUnknownKeys = true
    isLenient = true
    coerceInputValues = true
}

val mapper: JsonMapper = JsonMapper.builder()
    .addModule(kotlinModule())
    .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)
    .configure(DeserializationFeature.ACCEPT_SINGLE_VALUE_AS_ARRAY, true)
    .build()

open class MainAPI {
    open var name: String = "MainAPI"
    open var mainUrl: String = ""
    open var lang: String = "en"
    open var hasMainPage: Boolean = false
    open var hasQuickSearch: Boolean = false
    open var hasChromecastSupport: Boolean = true
    open var hasDownloadSupport: Boolean = true
    open var sequentialMainPage: Boolean = false
    open var sequentialMainPageDelay: Long = 0L
    open var usesWebView: Boolean = false
    open var supportedTypes: Set<TvType> = setOf(TvType.Movie, TvType.TvSeries)
    open var mainPage: List<MainPageData> = emptyList()
    open var vpnStatus: VPNStatus = VPNStatus.None
    open var providerType: ProviderType = ProviderType.DirectProvider
    open var instantLinkLoading: Boolean = false
    open val iconId: Int? = null
    open val iconBackgroundId: Int? = null
    open var sourcePlugin: String? = null

    open suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse? = null

    open suspend fun search(query: String): List<SearchResponse>? = null

    open suspend fun search(query: String, page: Int): SearchResponseList? {
        val list = if (page <= 1) search(query) else null
        return list?.let { SearchResponseList(it, hasNext = false) }
    }

    open suspend fun quickSearch(query: String): List<SearchResponse>? = null

    open suspend fun load(url: String): LoadResponse? = null

    open suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit
    ): Boolean = false

    open fun getVideoInterceptor(extractorLink: ExtractorLink): okhttp3.Interceptor? = null
}

fun MainAPI.fixUrlNull(url: String?): String? {
    if (url.isNullOrBlank()) return null
    return fixUrl(url)
}

fun MainAPI.fixUrl(url: String): String {
    val trimmed = url.trim()
    if (trimmed.isEmpty()) return ""
    // Preserve raw JSON payloads used as episode/channel data URLs (e.g. Elite Streams)
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        return trimmed
    }
    if (trimmed.startsWith("http://", ignoreCase = true) || trimmed.startsWith("https://", ignoreCase = true)) {
        return trimmed
    }
    if (trimmed.startsWith("//")) {
        val scheme = try {
            URI(mainUrl).scheme ?: "https"
        } catch (_: Throwable) {
            "https"
        }
        return "$scheme:$trimmed"
    }
    return try {
        URI(mainUrl).resolve(trimmed).toString()
    } catch (_: Throwable) {
        val base = mainUrl.trimEnd('/')
        if (trimmed.startsWith("/")) "$base$trimmed" else "$base/$trimmed"
    }
}

fun fixTitle(str: String): String {
    return str.trim().replace(Regex("\\s+"), " ")
}

fun httpsify(url: String): String {
    return if (url.startsWith("http://", ignoreCase = true)) {
        "https://" + url.substring(7)
    } else {
        url
    }
}

fun mainPageOf(vararg elements: Pair<String, String>): List<MainPageData> {
    return elements.map { (data, name) -> MainPageData(name = name, data = data) }
}

fun newHomePageResponse(
    name: String,
    list: List<SearchResponse>,
    hasNext: Boolean? = null
): HomePageResponse {
    return HomePageResponse(listOf(HomePageList(name, list)), hasNext ?: list.isNotEmpty())
}

fun newHomePageResponse(
    list: HomePageList,
    hasNext: Boolean? = null
): HomePageResponse {
    return HomePageResponse(listOf(list), hasNext ?: list.list.isNotEmpty())
}

fun newHomePageResponse(
    list: List<HomePageList>,
    hasNext: Boolean? = null
): HomePageResponse {
    return HomePageResponse(list, hasNext ?: list.any { it.list.isNotEmpty() })
}

fun newSearchResponseList(
    items: List<SearchResponse>,
    hasNext: Boolean = false
): SearchResponseList {
    return SearchResponseList(items, hasNext)
}

fun MainAPI.newMovieSearchResponse(
    name: String,
    url: String,
    type: TvType = TvType.Movie,
    fix: Boolean = true,
    initializer: MovieSearchResponse.() -> Unit = {}
): MovieSearchResponse {
    return MovieSearchResponse(
        name = fixTitle(name),
        url = if (fix) fixUrl(url) else url,
        apiName = this.name,
        type = type
    ).apply(initializer)
}

fun MainAPI.newTvSeriesSearchResponse(
    name: String,
    url: String,
    type: TvType = TvType.TvSeries,
    fix: Boolean = true,
    initializer: TvSeriesSearchResponse.() -> Unit = {}
): TvSeriesSearchResponse {
    return TvSeriesSearchResponse(
        name = fixTitle(name),
        url = if (fix) fixUrl(url) else url,
        apiName = this.name,
        type = type
    ).apply(initializer)
}

fun MainAPI.newAnimeSearchResponse(
    name: String,
    url: String,
    type: TvType = TvType.Anime,
    fix: Boolean = true,
    initializer: AnimeSearchResponse.() -> Unit = {}
): AnimeSearchResponse {
    return AnimeSearchResponse(
        name = fixTitle(name),
        url = if (fix) fixUrl(url) else url,
        apiName = this.name,
        type = type
    ).apply(initializer)
}

fun MainAPI.newLiveSearchResponse(
    name: String,
    url: String,
    type: TvType = TvType.Live,
    fix: Boolean = true,
    initializer: LiveSearchResponse.() -> Unit = {}
): LiveSearchResponse {
    return LiveSearchResponse(
        name = fixTitle(name),
        url = if (fix) fixUrl(url) else url,
        apiName = this.name,
        type = type
    ).apply(initializer)
}

suspend fun MainAPI.newMovieLoadResponse(
    name: String,
    url: String,
    type: TvType = TvType.Movie,
    dataUrl: String?,
    initializer: suspend MovieLoadResponse.() -> Unit = {}
): MovieLoadResponse {
    val fixedUrl = fixUrl(url)
    val fixedData = dataUrl?.let { if (it.startsWith("http") || it.startsWith("/")) fixUrl(it) else it } ?: fixedUrl
    return MovieLoadResponse(
        name = fixTitle(name),
        url = fixedUrl,
        apiName = this.name,
        type = type,
        dataUrl = fixedData
    ).apply { initializer() }
}

suspend fun MainAPI.newTvSeriesLoadResponse(
    name: String,
    url: String,
    type: TvType = TvType.TvSeries,
    episodes: List<Episode>,
    initializer: suspend TvSeriesLoadResponse.() -> Unit = {}
): TvSeriesLoadResponse {
    return TvSeriesLoadResponse(
        name = fixTitle(name),
        url = fixUrl(url),
        apiName = this.name,
        type = type,
        episodes = episodes
    ).apply { initializer() }
}

suspend fun MainAPI.newAnimeLoadResponse(
    name: String,
    url: String,
    type: TvType = TvType.Anime,
    comingSoonIfNone: Boolean = false,
    initializer: suspend AnimeLoadResponse.() -> Unit = {}
): AnimeLoadResponse {
    val resp = AnimeLoadResponse(
        name = fixTitle(name),
        url = fixUrl(url),
        apiName = this.name,
        type = type
    ).apply { initializer() }
    if (comingSoonIfNone && resp.episodes.values.all { it.isEmpty() }) {
        resp.comingSoon = true
    }
    return resp
}

suspend fun MainAPI.newLiveStreamLoadResponse(
    name: String,
    url: String,
    dataUrl: String,
    initializer: suspend LiveStreamLoadResponse.() -> Unit = {}
): LiveStreamLoadResponse {
    return LiveStreamLoadResponse(
        name = fixTitle(name),
        url = fixUrl(url),
        apiName = this.name,
        dataUrl = dataUrl
    ).apply { initializer() }
}

fun MainAPI.newEpisode(
    data: Any?,
    initializer: Episode.() -> Unit = {}
): Episode {
    return newEpisode(data, true, initializer)
}

fun MainAPI.newEpisode(
    data: Any?,
    fix: Boolean,
    initializer: Episode.() -> Unit = {}
): Episode {
    val raw = data?.toString() ?: ""
    val fixed = if (fix && (raw.startsWith("http") || raw.startsWith("/"))) fixUrl(raw) else raw
    return Episode(data = fixed).apply(initializer)
}

suspend fun newSubtitleFile(
    lang: String,
    url: String,
    initializer: suspend SubtitleFile.() -> Unit = {}
): SubtitleFile {
    return SubtitleFile(lang = lang, url = url).apply { initializer() }
}

fun Episode.addDate(date: Date?) {
    if (date != null) {
        this.date = date.time
    }
}

fun AnimeLoadResponse.addEpisodes(status: DubStatus, episodes: List<Episode>) {
    val existing = this.episodes[status].orEmpty()
    this.episodes[status] = existing + episodes
}

fun AnimeSearchResponse.addDubStatus(dubStatus: DubStatus, episodes: Int? = null) {
    if (this.dubStatus == null) {
        this.dubStatus = EnumSet.of(dubStatus)
    } else {
        this.dubStatus?.add(dubStatus)
    }
    if (episodes != null) {
        this.episodes[dubStatus] = episodes
    }
}

fun AnimeSearchResponse.addDubStatus(isDub: Boolean, episodes: Int? = null) {
    addDubStatus(if (isDub) DubStatus.Dubbed else DubStatus.Subbed, episodes)
}

fun AnimeSearchResponse.addDubStatus(
    isDub: Boolean,
    isSub: Boolean,
    dubEpisodes: Int? = null,
    subEpisodes: Int? = null
) {
    if (isDub) addDubStatus(DubStatus.Dubbed, dubEpisodes)
    if (isSub) addDubStatus(DubStatus.Subbed, subEpisodes)
}

fun SearchResponse.addQuality(qualityString: String?) {
    this.quality = getQualityFromString(qualityString)
}

private val TITLE_HDCAM_RE = Regex(
    "(?:\\b(?:hd[\\s._-]*cam(?:rip)?|cam[\\s._-]*hd|hq[\\s._-]*cam)\\b)",
    RegexOption.IGNORE_CASE
)
private val TITLE_HDTS_RE = Regex(
    "(?:\\b(?:hd[\\s._-]*ts|hd[\\s._-]*tc|hdts|hdtc)\\b)",
    RegexOption.IGNORE_CASE
)
private val TITLE_CAMRIP_RE = Regex(
    "(?:\\bcam[\\s._-]*rip\\b)",
    RegexOption.IGNORE_CASE
)
private val TITLE_TS_RE = Regex(
    "(?:\\btelesync\\b|\\btsync\\b|[\\[\\(]\\s*ts\\s*[\\]\\)])",
    RegexOption.IGNORE_CASE
)
private val TITLE_TC_RE = Regex(
    "(?:\\btelecine\\b|[\\[\\(]\\s*tc\\s*[\\]\\)])",
    RegexOption.IGNORE_CASE
)
private val TITLE_WP_RE = Regex(
    "(?:\\bworkprint\\b|[\\[\\(]\\s*wp\\s*[\\]\\)])",
    RegexOption.IGNORE_CASE
)
private val TITLE_CAM_RE = Regex(
    "(?:\\b(?:predvd(?:rip)?|pdvd(?:rip)?|hdcam|camhd)\\b|[\\[\\(]\\s*cam\\s*[\\]\\)]|\\b(?:2160p|1080p|720p|480p)\\s+cam\\b|\\bcam\\s+(?:2160p|1080p|720p|480p)\\b)",
    RegexOption.IGNORE_CASE
)
private val TITLE_4K_RE = Regex(
    "(?:\\b(?:4k|2160p)\\b)",
    RegexOption.IGNORE_CASE
)
private val TITLE_UHD_RE = Regex(
    "(?:\\buhd\\b)",
    RegexOption.IGNORE_CASE
)
private val TITLE_BLURAY_RE = Regex(
    "(?:\\b(?:blu[\\s._-]*ray|bd[\\s._-]*rip|br[\\s._-]*rip|remux)\\b)",
    RegexOption.IGNORE_CASE
)
private val TITLE_WEBDL_RE = Regex(
    "(?:\\bweb[\\s._-]*dl\\b)",
    RegexOption.IGNORE_CASE
)
private val TITLE_WEBRIP_RE = Regex(
    "(?:\\bweb[\\s._-]*rip\\b)",
    RegexOption.IGNORE_CASE
)
private val TITLE_HDR_RE = Regex(
    "(?:\\bhdr(?:10\\+|10|\\+|dv)?\\b)(?!ip)",
    RegexOption.IGNORE_CASE
)
private val TITLE_FHD_RE = Regex(
    "(?:\\b(?:1080p|fhd)\\b)",
    RegexOption.IGNORE_CASE
)
private val TITLE_HD_RE = Regex(
    "(?:\\b(?:720p|hd[\\s._-]*rip|hdtv)\\b|[\\[\\(]\\s*hd\\s*[\\]\\)])",
    RegexOption.IGNORE_CASE
)
private val TITLE_WEB_BRACKET_RE = Regex(
    "(?:[\\[\\(]\\s*web\\s*[\\]\\)]|\\b(?:2160p|1080p|720p|480p)\\s+web\\b|\\bweb\\s+(?:2160p|1080p|720p|480p)\\b)",
    RegexOption.IGNORE_CASE
)
private val TITLE_DVDRIP_RE = Regex(
    "(?:\\bdvd[\\s._-]*rip\\b)",
    RegexOption.IGNORE_CASE
)
private val TITLE_DVD_RE = Regex(
    "(?:[\\[\\(]\\s*dvd\\s*[\\]\\)])",
    RegexOption.IGNORE_CASE
)
private val TITLE_HQ_RE = Regex(
    "(?:[\\[\\(]\\s*hq\\s*[\\]\\)])",
    RegexOption.IGNORE_CASE
)
private val TITLE_SD_RE = Regex(
    "(?:\\b(?:480p|360p|sdtv)\\b|[\\[\\(]\\s*sd\\s*[\\]\\)])",
    RegexOption.IGNORE_CASE
)

fun getQualityFromString(qualityString: String?): SearchQuality? {
    if (qualityString.isNullOrBlank()) return null
    val raw = qualityString.trim()
    val norm = raw.uppercase().replace(" ", "").replace("-", "").replace("_", "").replace(".", "")
    return when {
        // Check cam / theatrical tiers first so e.g. "1080p HDCam" maps to HdCam, not FHD
        "HDCAM" in norm || "CAMHD" in norm || "HDCAMRIP" in norm || "HQCAM" in norm -> SearchQuality.HdCam
        "HDTS" in norm || "HDTC" in norm -> SearchQuality.HDTS
        "CAMRIP" in norm -> SearchQuality.CamRip
        "TELESYNC" in norm || "TSYNC" in norm || Regex("\\bTS\\b", RegexOption.IGNORE_CASE).containsMatchIn(raw) -> SearchQuality.TSync
        "TELECINE" in norm || Regex("\\bTC\\b", RegexOption.IGNORE_CASE).containsMatchIn(raw) -> SearchQuality.TeleCine
        "WORKPRINT" in norm || Regex("\\bWP\\b", RegexOption.IGNORE_CASE).containsMatchIn(raw) -> SearchQuality.WorkPrint
        "PREDVD" in norm || "PDVDRIP" in norm || Regex("\\bCAM\\b", RegexOption.IGNORE_CASE).containsMatchIn(raw) -> SearchQuality.Cam
        // High / Ultra tiers
        "4K" in norm || "2160" in norm -> SearchQuality.FourK
        "UHD" in norm -> SearchQuality.UHD
        "BLURAY" in norm || "BLUERAY" in norm || "BDRIP" in norm || "BRRIP" in norm || "REMUX" in norm -> SearchQuality.BlueRay
        "WEBDL" in norm -> SearchQuality.WebDL
        "WEBRIP" in norm -> SearchQuality.WebRip
        // Match HDR / HDR10 / HDR10+ / HDRDV but NOT HDRip
        Regex("\\bHDR(?:10\\+|10|\\+|DV)?\\b", RegexOption.IGNORE_CASE).containsMatchIn(raw) -> SearchQuality.HDR
        "1080" in norm || "FHD" in norm -> SearchQuality.FHD
        "720" in norm || "HDRIP" in norm || "HDTV" in norm || norm == "HD" || Regex("\\bHD\\b", RegexOption.IGNORE_CASE).containsMatchIn(raw) -> SearchQuality.HD
        Regex("\\bWEB\\b", RegexOption.IGNORE_CASE).containsMatchIn(raw) -> SearchQuality.WebRip
        "DVDRIP" in norm -> SearchQuality.DvdRip
        Regex("\\bDVD\\b", RegexOption.IGNORE_CASE).containsMatchIn(raw) -> SearchQuality.DVD
        Regex("\\bHQ\\b", RegexOption.IGNORE_CASE).containsMatchIn(raw) -> SearchQuality.HQ
        "480" in norm || "360" in norm || "SDTV" in norm || Regex("\\bSD\\b", RegexOption.IGNORE_CASE).containsMatchIn(raw) -> SearchQuality.SD
        else -> null
    }
}

/**
 * Strictly extracts a release quality badge from a title when a provider omits
 * `SearchResponse.quality`. Uses word-boundary / bracket patterns so normal English
 * titles ("Spider-Man: Web of Shadows", "Camp Rock", "Camera Obscura") return null.
 */
fun inferQualityFromTitle(title: String?): SearchQuality? {
    if (title.isNullOrBlank()) return null
    return when {
        TITLE_HDCAM_RE.containsMatchIn(title) -> SearchQuality.HdCam
        TITLE_HDTS_RE.containsMatchIn(title) -> SearchQuality.HDTS
        TITLE_CAMRIP_RE.containsMatchIn(title) -> SearchQuality.CamRip
        TITLE_TS_RE.containsMatchIn(title) -> SearchQuality.TSync
        TITLE_TC_RE.containsMatchIn(title) -> SearchQuality.TeleCine
        TITLE_WP_RE.containsMatchIn(title) -> SearchQuality.WorkPrint
        TITLE_CAM_RE.containsMatchIn(title) -> SearchQuality.Cam
        TITLE_4K_RE.containsMatchIn(title) -> SearchQuality.FourK
        TITLE_UHD_RE.containsMatchIn(title) -> SearchQuality.UHD
        TITLE_BLURAY_RE.containsMatchIn(title) -> SearchQuality.BlueRay
        TITLE_WEBDL_RE.containsMatchIn(title) -> SearchQuality.WebDL
        TITLE_WEBRIP_RE.containsMatchIn(title) -> SearchQuality.WebRip
        TITLE_HDR_RE.containsMatchIn(title) -> SearchQuality.HDR
        TITLE_FHD_RE.containsMatchIn(title) -> SearchQuality.FHD
        TITLE_HD_RE.containsMatchIn(title) -> SearchQuality.HD
        TITLE_WEB_BRACKET_RE.containsMatchIn(title) -> SearchQuality.WebRip
        TITLE_DVDRIP_RE.containsMatchIn(title) -> SearchQuality.DvdRip
        TITLE_DVD_RE.containsMatchIn(title) -> SearchQuality.DVD
        TITLE_HQ_RE.containsMatchIn(title) -> SearchQuality.HQ
        TITLE_SD_RE.containsMatchIn(title) -> SearchQuality.SD
        else -> null
    }
}

private val URL_TOKEN_SEP_RE = Regex("[^a-zA-Z0-9]+")

/**
 * Extracts release quality tags from URL path/slug segments (common on HDHub4u, VegaMovies,
 * MoviesMod, etc. when `SearchResponse.quality` is omitted). Cam/theatrical tags always
 * win over resolution tokens.
 */
fun inferQualityFromUrl(url: String?): SearchQuality? {
    if (url.isNullOrBlank()) return null
    val pathOnly = try {
        val parsed = java.net.URI(url)
        (parsed.rawPath ?: "").lowercase()
    } catch (_: Throwable) {
        url.substringAfter("://").substringAfter('/', "").substringBefore('?').substringBefore('#').lowercase()
    }
    if (pathOnly.isBlank()) return null
    val padded = " " + pathOnly.replace(URL_TOKEN_SEP_RE, " ").trim() + " "
    return when {
        padded.contains(" hdcam ") || padded.contains(" camhd ") || padded.contains(" hd cam ") ||
            padded.contains(" cam hd ") || padded.contains(" hdcamrip ") || padded.contains(" hqcam ") -> SearchQuality.HdCam
        padded.contains(" hdts ") || padded.contains(" hdtc ") || padded.contains(" hd ts ") -> SearchQuality.HDTS
        padded.contains(" camrip ") || padded.contains(" cam rip ") -> SearchQuality.CamRip
        padded.contains(" telesync ") || padded.contains(" tsync ") -> SearchQuality.TSync
        padded.contains(" telecine ") -> SearchQuality.TeleCine
        padded.contains(" workprint ") -> SearchQuality.WorkPrint
        padded.contains(" predvd ") || padded.contains(" predvdrip ") || padded.contains(" pdvdrip ") ||
            padded.contains(" pdvd ") -> SearchQuality.Cam
        padded.contains(" ds4k ") || padded.contains(" 4k ") || padded.contains(" 2160p ") -> SearchQuality.FourK
        padded.contains(" uhd ") -> SearchQuality.UHD
        padded.contains(" bluray ") || padded.contains(" blueray ") || padded.contains(" bdrip ") ||
            padded.contains(" brrip ") || padded.contains(" remux ") -> SearchQuality.BlueRay
        padded.contains(" web dl ") || padded.contains(" webdl ") -> SearchQuality.WebDL
        padded.contains(" webrip ") || padded.contains(" web rip ") -> SearchQuality.WebRip
        padded.contains(" hdr10 ") || padded.contains(" hdr10plus ") -> SearchQuality.HDR
        padded.contains(" 1080p ") || padded.contains(" fhd ") -> SearchQuality.FHD
        padded.contains(" 720p ") || padded.contains(" hdrip ") || padded.contains(" hdtv ") -> SearchQuality.HD
        padded.contains(" web ") -> SearchQuality.WebRip
        padded.contains(" dvdrip ") -> SearchQuality.DvdRip
        padded.contains(" 480p ") || padded.contains(" 360p ") || padded.contains(" sdtv ") -> SearchQuality.SD
        else -> null
    }
}

fun getDurationFromString(input: String?): Int? {
    if (input.isNullOrBlank()) return null
    val s = input.lowercase().trim()
    val hm = Regex("(\\d+)\\s*h(?:ours?|rs?)?\\s*(\\d+)?\\s*m?").find(s)
    if (hm != null) {
        val h = hm.groupValues[1].toIntOrNull() ?: 0
        val m = hm.groupValues[2].toIntOrNull() ?: 0
        return h * 60 + m
    }
    val mins = Regex("(\\d+)\\s*(?:min|minutes|m)\\b").find(s)?.groupValues?.getOrNull(1)?.toIntOrNull()
    if (mins != null) return mins
    return s.toIntOrNull()
}

fun base64Decode(string: String): String {
    return String(Base64.decode(string, Base64.DEFAULT), StandardCharsets.UTF_8)
}

fun base64DecodeArray(string: String): ByteArray {
    return Base64.decode(string, Base64.DEFAULT)
}

fun base64Encode(array: ByteArray): String {
    return Base64.encodeToString(array, Base64.NO_WRAP)
}

fun base64Encode(string: String): String {
    return Base64.encodeToString(string.toByteArray(StandardCharsets.UTF_8), Base64.NO_WRAP)
}

fun logError(throwable: Throwable) {
    com.lagradost.cloudstream3.mvvm.logError(throwable)
}

fun <T> safeApiCall(apiCall: () -> T): T? {
    return try {
        apiCall()
    } catch (t: Throwable) {
        logError(t)
        null
    }
}

suspend fun <T> suspendSafeApiCall(apiCall: suspend () -> T): T? {
    return try {
        apiCall()
    } catch (t: Throwable) {
        logError(t)
        null
    }
}

inline fun <reified T> parseJson(text: String): T = AppUtils.parseJson(text)

inline fun <reified T> tryParseJson(text: String?): T? = AppUtils.tryParseJson(text)

fun getQualityFromPost(quality: String?): Int = getQualityFromName(quality)
