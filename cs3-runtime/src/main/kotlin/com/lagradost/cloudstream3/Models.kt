package com.lagradost.cloudstream3

import com.lagradost.cloudstream3.utils.Qualities
import java.util.EnumSet

enum class TvType {
    Movie,
    AnimeMovie,
    TvSeries,
    Cartoon,
    Anime,
    OVA,
    Torrent,
    Documentary,
    AsianDrama,
    Live,
    NSFW,
    Others,
    Music,
    AudioBook,
    CustomMedia,
    Podcast
}

enum class DubStatus(val id: Int) {
    None(-1),
    Dubbed(0),
    Subbed(1),
    Raw(2);

    companion object {
        fun fromId(id: Int): DubStatus = entries.firstOrNull { it.id == id } ?: None
    }
}

enum class ShowStatus {
    Completed,
    Ongoing,
    Cancelled,
    OnHold
}

enum class VPNStatus {
    None,
    MightBeNeeded,
    Torrent
}

enum class ProviderType {
    DirectProvider,
    MetaProvider
}

enum class SearchQuality(val value: Int? = null) {
    Cam(Qualities.P240.value),
    CamRip(Qualities.P240.value),
    HdCam(Qualities.P360.value),
    TSync(Qualities.P240.value),
    WorkPrint(Qualities.P360.value),
    TeleCine(Qualities.P360.value),
    HQ(Qualities.P480.value),
    HD(Qualities.P720.value),
    HDR(Qualities.P1080.value),
    BlueRay(Qualities.P1080.value),
    BluRay(Qualities.P1080.value),
    DVD(Qualities.P480.value),
    DvdRip(Qualities.P480.value),
    WebRip(Qualities.P720.value),
    HDTS(Qualities.P480.value),
    FHD(Qualities.P1080.value),
    UHD(Qualities.P2160.value),
    SD(Qualities.P360.value),
    FourK(Qualities.P2160.value),
    WebDL(Qualities.P1080.value),
    Telesync(Qualities.P240.value),
    Telecine(Qualities.P360.value),
    SDR(Qualities.P720.value)
}

enum class ActorRole {
    Main,
    Supporting,
    Background
}

data class Actor(
    val name: String,
    val image: String? = null
)

data class ActorData(
    val actor: Actor,
    val role: ActorRole? = null,
    val roleString: String? = null,
    val voiceActor: Actor? = null
)

data class TrailerData(
    val extractorUrl: String,
    val referer: String? = null,
    val raw: Boolean = false,
    val headers: Map<String, String> = emptyMap()
)

data class NextAiring(
    val episode: Int,
    val unixTime: Long,
    val season: Int? = null
)

class ErrorLoadingException(
    message: String? = null,
    cause: Throwable? = null
) : RuntimeException(message, cause)

interface SearchResponse {
    var name: String
    var url: String
    var apiName: String
    var type: TvType?
    var posterUrl: String?
    var posterHeaders: Map<String, String>?
    var id: Int?
    var quality: SearchQuality?
    var score: Score?
}

data class MovieSearchResponse @JvmOverloads constructor(
    override var name: String,
    override var url: String,
    override var apiName: String,
    override var type: TvType? = TvType.Movie,
    override var posterUrl: String? = null,
    var year: Int? = null,
    override var id: Int? = null,
    override var quality: SearchQuality? = null,
    override var posterHeaders: Map<String, String>? = null,
    override var score: Score? = null,
    var otherName: String? = null
) : SearchResponse

data class TvSeriesSearchResponse @JvmOverloads constructor(
    override var name: String,
    override var url: String,
    override var apiName: String,
    override var type: TvType? = TvType.TvSeries,
    override var posterUrl: String? = null,
    var year: Int? = null,
    var episodes: Int? = null,
    override var id: Int? = null,
    override var quality: SearchQuality? = null,
    override var posterHeaders: Map<String, String>? = null,
    override var score: Score? = null,
    var otherName: String? = null
) : SearchResponse

data class AnimeSearchResponse @JvmOverloads constructor(
    override var name: String,
    override var url: String,
    override var apiName: String,
    override var type: TvType? = TvType.Anime,
    override var posterUrl: String? = null,
    var year: Int? = null,
    var dubStatus: EnumSet<DubStatus>? = null,
    var episodes: MutableMap<DubStatus, Int> = mutableMapOf(),
    override var id: Int? = null,
    override var quality: SearchQuality? = null,
    override var posterHeaders: Map<String, String>? = null,
    override var score: Score? = null,
    var otherName: String? = null
) : SearchResponse

data class LiveSearchResponse @JvmOverloads constructor(
    override var name: String,
    override var url: String,
    override var apiName: String,
    override var type: TvType? = TvType.Live,
    override var posterUrl: String? = null,
    override var id: Int? = null,
    override var quality: SearchQuality? = null,
    override var posterHeaders: Map<String, String>? = null,
    var lang: String? = null,
    override var score: Score? = null
) : SearchResponse

data class TorrentSearchResponse @JvmOverloads constructor(
    override var name: String,
    override var url: String,
    override var apiName: String,
    override var type: TvType? = TvType.Torrent,
    override var posterUrl: String? = null,
    override var id: Int? = null,
    override var quality: SearchQuality? = null,
    override var posterHeaders: Map<String, String>? = null,
    override var score: Score? = null,
    var otherName: String? = null
) : SearchResponse

data class SearchResponseList @JvmOverloads constructor(
    val items: List<SearchResponse>,
    val hasNext: Boolean = false
) : List<SearchResponse> by items

data class HomePageList @JvmOverloads constructor(
    val name: String,
    val list: List<SearchResponse>,
    val isHorizontalImages: Boolean = false
)

data class HomePageResponse @JvmOverloads constructor(
    val items: List<HomePageList>,
    val hasNext: Boolean = false
)

data class MainPageRequest @JvmOverloads constructor(
    val name: String,
    val data: String,
    val horizontalImages: Boolean = false
)

data class MainPageData @JvmOverloads constructor(
    val name: String,
    val data: String,
    val horizontalImages: Boolean = false
)

data class Episode @JvmOverloads constructor(
    var data: String,
    var name: String? = null,
    var season: Int? = null,
    var episode: Int? = null,
    var posterUrl: String? = null,
    var rating: Int? = null,
    var description: String? = null,
    var date: Long? = null,
    var runTime: Int? = null,
    var dataMap: Map<String, Any>? = null,
    var score: Score? = null
) {
    fun addDate(dateString: String?, format: String = "yyyy-MM-dd") {
        if (dateString.isNullOrBlank()) return
        try {
            val sdf = java.text.SimpleDateFormat(format, java.util.Locale.US)
            date = sdf.parse(dateString.trim())?.time
        } catch (_: Throwable) {
        }
    }
}

interface LoadResponse {
    var name: String
    var url: String
    var apiName: String
    var type: TvType
    var posterUrl: String?
    var year: Int?
    var plot: String?
    var rating: Int?
    var score: Score?
    var tags: List<String>?
    var duration: Int?
    var trailers: MutableList<TrailerData>
    var recommendations: List<SearchResponse>?
    var actors: List<ActorData>?
    var comingSoon: Boolean
    var syncData: MutableMap<String, String>
    var posterHeaders: Map<String, String>?
    var backgroundPosterUrl: String?
    var contentRating: String?
    var uniqueUrl: String
    var logoUrl: String?

    companion object {
        @JvmStatic
        suspend fun LoadResponse.addTrailer(url: String?, referer: String? = null, raw: Boolean = false) {
            if (!url.isNullOrBlank()) {
                trailers.add(TrailerData(url, referer, raw))
            }
        }

        @JvmStatic
        suspend fun LoadResponse.addTrailers(urls: List<String>?) {
            urls?.forEach { addTrailer(it) }
        }

        @JvmStatic
        fun LoadResponse.addActors(names: List<String>?) {
            if (names.isNullOrEmpty()) return
            actors = (actors ?: emptyList()) + names.map { ActorData(Actor(it)) }
        }

        @JvmStatic
        @JvmName("addActorsData")
        fun LoadResponse.addActors(data: List<ActorData>?) {
            if (data.isNullOrEmpty()) return
            actors = (actors ?: emptyList()) + data
        }

        @JvmStatic
        @JvmName("addActorsPairs")
        fun LoadResponse.addActors(pairs: List<Pair<Actor, ActorRole?>>?) {
            if (pairs.isNullOrEmpty()) return
            actors = (actors ?: emptyList()) + pairs.map { (actor, role) -> ActorData(actor, role) }
        }

        @JvmStatic
        fun LoadResponse.addActorsOnly(names: List<String>?) = addActors(names)

        @JvmStatic
        fun LoadResponse.addRating(text: String?) {
            if (text.isNullOrBlank()) return
            val v = text.trim().replace(",", ".").toDoubleOrNull() ?: return
            score = if (v > 10.0) Score.from100(v) else Score.from10(v)
            rating = if (v > 10.0) (v * 100).toInt() else (v * 1000).toInt()
        }

        @JvmStatic
        fun LoadResponse.addDuration(input: String?) {
            val mins = getDurationFromString(input)
            if (mins != null) duration = mins
        }

        @JvmStatic
        fun LoadResponse.addImdbId(id: String?) {
            if (!id.isNullOrBlank()) syncData["imdb"] = id
        }

        @JvmStatic
        fun LoadResponse.addTMDbId(id: String?) {
            if (!id.isNullOrBlank()) syncData["tmdb"] = id
        }

        @JvmStatic
        fun LoadResponse.addAniListId(id: Int?) {
            if (id != null) syncData["anilist"] = id.toString()
        }

        @JvmStatic
        fun LoadResponse.addMalId(id: Int?) {
            if (id != null) syncData["myanimelist"] = id.toString()
        }

        @JvmStatic
        fun isMovie(type: TvType?): Boolean {
            return type == TvType.Movie || type == TvType.AnimeMovie || type == TvType.Torrent
        }
    }
}

data class MovieLoadResponse @JvmOverloads constructor(
    override var name: String,
    override var url: String,
    override var apiName: String,
    override var type: TvType = TvType.Movie,
    var dataUrl: String,
    override var posterUrl: String? = null,
    override var year: Int? = null,
    override var plot: String? = null,
    override var rating: Int? = null,
    override var tags: List<String>? = null,
    override var duration: Int? = null,
    override var trailers: MutableList<TrailerData> = mutableListOf(),
    override var recommendations: List<SearchResponse>? = null,
    override var actors: List<ActorData>? = null,
    override var comingSoon: Boolean = false,
    override var syncData: MutableMap<String, String> = mutableMapOf(),
    override var posterHeaders: Map<String, String>? = null,
    override var backgroundPosterUrl: String? = null,
    override var contentRating: String? = null,
    override var uniqueUrl: String = url,
    override var score: Score? = null,
    override var logoUrl: String? = null
) : LoadResponse

data class TvSeriesLoadResponse @JvmOverloads constructor(
    override var name: String,
    override var url: String,
    override var apiName: String,
    override var type: TvType = TvType.TvSeries,
    var episodes: List<Episode> = emptyList(),
    override var posterUrl: String? = null,
    override var year: Int? = null,
    override var plot: String? = null,
    var showStatus: ShowStatus? = null,
    override var rating: Int? = null,
    override var tags: List<String>? = null,
    override var duration: Int? = null,
    override var trailers: MutableList<TrailerData> = mutableListOf(),
    override var recommendations: List<SearchResponse>? = null,
    override var actors: List<ActorData>? = null,
    override var comingSoon: Boolean = false,
    override var syncData: MutableMap<String, String> = mutableMapOf(),
    override var posterHeaders: Map<String, String>? = null,
    override var backgroundPosterUrl: String? = null,
    override var contentRating: String? = null,
    override var uniqueUrl: String = url,
    var nextAiring: NextAiring? = null,
    override var score: Score? = null,
    override var logoUrl: String? = null
) : LoadResponse

data class AnimeLoadResponse @JvmOverloads constructor(
    var engName: String? = null,
    var japName: String? = null,
    override var name: String,
    override var url: String,
    override var apiName: String,
    override var type: TvType = TvType.Anime,
    override var posterUrl: String? = null,
    override var year: Int? = null,
    var episodes: MutableMap<DubStatus, List<Episode>> = mutableMapOf(),
    var showStatus: ShowStatus? = null,
    override var plot: String? = null,
    override var tags: List<String>? = null,
    var synonyms: List<String>? = null,
    var malId: Int? = null,
    var aniListId: Int? = null,
    override var rating: Int? = null,
    override var duration: Int? = null,
    override var trailers: MutableList<TrailerData> = mutableListOf(),
    override var recommendations: List<SearchResponse>? = null,
    override var actors: List<ActorData>? = null,
    override var comingSoon: Boolean = false,
    override var syncData: MutableMap<String, String> = mutableMapOf(),
    override var posterHeaders: Map<String, String>? = null,
    override var backgroundPosterUrl: String? = null,
    override var contentRating: String? = null,
    override var uniqueUrl: String = url,
    var nextAiring: NextAiring? = null,
    override var score: Score? = null,
    override var logoUrl: String? = null
) : LoadResponse

data class LiveStreamLoadResponse @JvmOverloads constructor(
    override var name: String,
    override var url: String,
    override var apiName: String,
    var dataUrl: String,
    override var posterUrl: String? = null,
    override var year: Int? = null,
    override var plot: String? = null,
    override var type: TvType = TvType.Live,
    override var rating: Int? = null,
    override var tags: List<String>? = null,
    override var duration: Int? = null,
    override var trailers: MutableList<TrailerData> = mutableListOf(),
    override var recommendations: List<SearchResponse>? = null,
    override var actors: List<ActorData>? = null,
    override var comingSoon: Boolean = false,
    override var syncData: MutableMap<String, String> = mutableMapOf(),
    override var posterHeaders: Map<String, String>? = null,
    override var backgroundPosterUrl: String? = null,
    override var contentRating: String? = null,
    override var uniqueUrl: String = url,
    override var score: Score? = null,
    override var logoUrl: String? = null
) : LoadResponse

data class TorrentLoadResponse @JvmOverloads constructor(
    override var name: String,
    override var url: String,
    override var apiName: String,
    var torrent: String? = null,
    var magnet: String? = null,
    override var posterUrl: String? = null,
    override var year: Int? = null,
    override var plot: String? = null,
    override var type: TvType = TvType.Torrent,
    override var rating: Int? = null,
    override var tags: List<String>? = null,
    override var duration: Int? = null,
    override var trailers: MutableList<TrailerData> = mutableListOf(),
    override var recommendations: List<SearchResponse>? = null,
    override var actors: List<ActorData>? = null,
    override var comingSoon: Boolean = false,
    override var syncData: MutableMap<String, String> = mutableMapOf(),
    override var posterHeaders: Map<String, String>? = null,
    override var backgroundPosterUrl: String? = null,
    override var contentRating: String? = null,
    override var uniqueUrl: String = url,
    override var score: Score? = null,
    override var logoUrl: String? = null
) : LoadResponse
