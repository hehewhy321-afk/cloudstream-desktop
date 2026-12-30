package com.lagradost.cloudstream3.extractors

import com.lagradost.cloudstream3.SubtitleFile
import com.lagradost.cloudstream3.utils.ExtractorApi
import com.lagradost.cloudstream3.utils.ExtractorLink
import com.lagradost.cloudstream3.utils.GDFlixExtractor
import com.lagradost.cloudstream3.utils.GoFileExtractor
import com.lagradost.cloudstream3.utils.HubCloudExtractor
import com.lagradost.cloudstream3.utils.PackedJsVideoExtractor
import com.lagradost.cloudstream3.utils.PixelDrainExtractor

/**
 * Shared base for CloudStream core extractor classes (`Filesim`, `VidStack`, `StreamWishExtractor`, etc.)
 * that `.cs3` plugins frequently subclass with custom `mainUrl` / `name` domains.
 */
open class BasePackedExtractor(
    override var name: String,
    override var mainUrl: String,
    override var requiresReferer: Boolean = true
) : ExtractorApi() {
    override suspend fun getUrl(
        url: String,
        referer: String?,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit
    ) {
        PackedJsVideoExtractor(name, mainUrl).getUrl(url, referer, subtitleCallback, callback)
    }
}

open class Filesim : BasePackedExtractor("Filesim", "https://filesim.in", false)
open class VidStack : BasePackedExtractor("VidStack", "https://vidstack.io", true)
open class StreamWishExtractor : BasePackedExtractor("StreamWish", "https://streamwish.to", true)
open class VidhideExtractor : BasePackedExtractor("VidHide", "https://vidhidevip.com", true)
open class FileMoon : BasePackedExtractor("FileMoon", "https://filemoon.sx", true)
open class FileMoonIn : BasePackedExtractor("FileMoon", "https://filemoon.in", true)
open class FileMoonSx : BasePackedExtractor("FileMoon", "https://filemoon.sx", true)
open class LuluStream : BasePackedExtractor("LuluStream", "https://lulustream.com", true)
open class DoodLaExtractor : BasePackedExtractor("DoodStream", "https://dood.to", true)
open class MixDrop : BasePackedExtractor("MixDrop", "https://mixdrop.ag", true)
open class StreamTape : BasePackedExtractor("StreamTape", "https://streamtape.com", false)
open class Voe : BasePackedExtractor("Voe", "https://voe.sx", true)
open class Mp4Upload : BasePackedExtractor("Mp4Upload", "https://mp4upload.com", true)
open class Upstream : BasePackedExtractor("Upstream", "https://upstream.to", true)
open class Uqload : BasePackedExtractor("Uqload", "https://uqload.to", true)
open class Streamlare : BasePackedExtractor("Streamlare", "https://streamlare.com", true)
open class Sendvid : BasePackedExtractor("Sendvid", "https://sendvid.com", false)
open class Vidoza : BasePackedExtractor("Vidoza", "https://vidoza.net", false)
open class YourUpload : BasePackedExtractor("YourUpload", "https://www.yourupload.com", true)
open class OkRu : BasePackedExtractor("OkRu", "https://ok.ru", false)
open class SibNet : BasePackedExtractor("SibNet", "https://video.sibnet.ru", true)
open class Rabbitstream : BasePackedExtractor("Rabbitstream", "https://rabbitstream.net", true)
open class Megacloud : BasePackedExtractor("Megacloud", "https://megacloud.tv", true)
open class Vidplay : BasePackedExtractor("Vidplay", "https://vidplay.site", true)
open class Mcloud : BasePackedExtractor("Mcloud", "https://mcloud.to", true)
open class Chillx : BasePackedExtractor("Chillx", "https://chillx.top", true)
open class VidSrcExtractor : BasePackedExtractor("VidSrc", "https://vidsrc.net", true)
open class StreamSB : BasePackedExtractor("StreamSB", "https://streamsb.net", true)
open class DoodStream : BasePackedExtractor("DoodStream", "https://dood.to", true)

open class PixelDrain : ExtractorApi() {
    override var name: String = "PixelDrain"
    override var mainUrl: String = "https://pixeldrain.com"
    override var requiresReferer: Boolean = false
    override suspend fun getUrl(url: String, referer: String?, subtitleCallback: (SubtitleFile) -> Unit, callback: (ExtractorLink) -> Unit) {
        PixelDrainExtractor().getUrl(url, referer, subtitleCallback, callback)
    }
}

open class GoFile : ExtractorApi() {
    override var name: String = "GoFile"
    override var mainUrl: String = "https://gofile.io"
    override var requiresReferer: Boolean = false
    override suspend fun getUrl(url: String, referer: String?, subtitleCallback: (SubtitleFile) -> Unit, callback: (ExtractorLink) -> Unit) {
        GoFileExtractor().getUrl(url, referer, subtitleCallback, callback)
    }
}

open class HubCloud : ExtractorApi() {
    override var name: String = "HubCloud"
    override var mainUrl: String = "https://hubcloud.dad"
    override var requiresReferer: Boolean = false
    override suspend fun getUrl(url: String, referer: String?, subtitleCallback: (SubtitleFile) -> Unit, callback: (ExtractorLink) -> Unit) {
        HubCloudExtractor().getUrl(url, referer, subtitleCallback, callback)
    }
}

open class GDFlix : ExtractorApi() {
    override var name: String = "GDFlix"
    override var mainUrl: String = "https://gdflix.dad"
    override var requiresReferer: Boolean = false
    override suspend fun getUrl(url: String, referer: String?, subtitleCallback: (SubtitleFile) -> Unit, callback: (ExtractorLink) -> Unit) {
        GDFlixExtractor().getUrl(url, referer, subtitleCallback, callback)
    }
}
