package com.lagradost.cloudstream3.extractors

import com.lagradost.cloudstream3.SubtitleFile
import com.lagradost.cloudstream3.utils.ExtractorApi
import com.lagradost.cloudstream3.utils.ExtractorLink
import com.lagradost.cloudstream3.utils.PackedJsVideoExtractor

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
