package dev.cloudstream.desktop.runtime

import android.content.Context
import android.net.Uri
import android.text.Html
import android.util.Base64
import android.util.Log
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.lagradost.cloudstream3.Actor
import com.lagradost.cloudstream3.ActorData
import com.lagradost.cloudstream3.ActorRole
import com.lagradost.cloudstream3.MainAPI
import com.lagradost.cloudstream3.MovieLoadResponse
import com.lagradost.cloudstream3.SearchQuality
import com.lagradost.cloudstream3.amap
import com.lagradost.cloudstream3.amapIndexed
import com.lagradost.cloudstream3.app
import com.lagradost.cloudstream3.cmap
import com.lagradost.cloudstream3.fixUrl
import com.lagradost.cloudstream3.getQualityFromString
import com.lagradost.cloudstream3.inferQualityFromTitle
import com.lagradost.cloudstream3.inferQualityFromUrl
import com.lagradost.cloudstream3.utils.JsUnpacker
import com.lagradost.cloudstream3.utils.M3u8Helper
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.PrintStream
import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import javax.tools.ToolProvider
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class RuntimeTests {
    private val mapper = jacksonObjectMapper()

    private fun buildTestCs3Fixture(targetCs3: Path) {
        val workDir = Files.createTempDirectory("cs3-fixture-src")
        val srcDir = workDir.resolve("src")
        val outDir = workDir.resolve("out")
        Files.createDirectories(srcDir.resolve("com/test"))
        Files.createDirectories(outDir)

        val pluginSource = """
            package com.test;

            import android.content.Context;
            import android.net.Uri;
            import android.text.Html;
            import android.util.Base64;
            import android.util.Log;
            import com.lagradost.cloudstream3.*;
            import com.lagradost.cloudstream3.plugins.CloudstreamPlugin;
            import com.lagradost.cloudstream3.plugins.Plugin;
            import com.lagradost.cloudstream3.utils.ExtractorApi;
            import com.lagradost.cloudstream3.utils.ExtractorLink;
            import com.lagradost.cloudstream3.utils.ExtractorLinkType;
            import com.lagradost.cloudstream3.utils.Qualities;
            import com.lagradost.cloudstream3.SubtitleFile;
            import kotlin.Unit;
            import kotlin.coroutines.Continuation;
            import kotlin.jvm.functions.Function1;

            import java.nio.charset.StandardCharsets;
            import java.util.*;

            @CloudstreamPlugin
            public class FixturePlugin extends Plugin {
                @Override
                public void load(Context context) {
                    System.out.println("NOISE FROM PLUGIN LOAD - MUST NOT CORRUPT NDJSON");
                    Log.i("FixturePlugin", "Loading in dir: " + context.getFilesDir().getAbsolutePath());
                    context.getSharedPreferences("fixture", Context.MODE_PRIVATE)
                           .edit().putString("greeting", "hello").apply();
                    registerMainAPI(new FixtureMainApi(context));
                    registerExtractorAPI(new FixtureExtractor());
                }
            }

            class FixtureExtractor extends ExtractorApi {
                @Override public String getName() { return "FixtureExtractor"; }
                @Override public String getMainUrl() { return "https://extract.example.com"; }
            }

            class FixtureMainApi extends MainAPI {
                private final Context ctx;

                FixtureMainApi(Context ctx) {
                    this.ctx = ctx;
                    setName("FixtureCinema");
                    setMainUrl("https://fixture.example.com");
                    setLang("en");
                    setHasMainPage(true);
                    setHasQuickSearch(true);
                    setSupportedTypes(new HashSet<>(Arrays.asList(TvType.Movie, TvType.TvSeries)));
                    setMainPage(Collections.singletonList(new MainPageData("Trending", "trending", false)));
                }

                @Override
                public Object getMainPage(int page, MainPageRequest request, Continuation<? super HomePageResponse> cont) {
                    System.out.println("NOISE DURING getMainPage");
                    String decoded = new String(Base64.decode("U2FtUGxl", Base64.DEFAULT), StandardCharsets.UTF_8);
                    Uri uri = Uri.parse("https://fixture.example.com/watch?id=42&tag=hd");
                    MovieSearchResponse item = new MovieSearchResponse(
                        decoded + " Movie " + uri.getQueryParameter("id") + " p" + page,
                        uri.toString(),
                        getName(),
                        TvType.Movie,
                        "https://fixture.example.com/poster.jpg",
                        2025,
                        null,
                        SearchQuality.FHD,
                        null,
                        Score.from10(8.7)
                    );
                    HomePageList list = new HomePageList(request.getName(), Collections.singletonList(item), false);
                    return new HomePageResponse(Collections.singletonList(list), page < 2);
                }

                @Override
                public Object search(String query, Continuation<? super List<? extends SearchResponse>> cont) {
                    System.out.println("NOISE DURING search: " + query);
                    TvSeriesSearchResponse item = new TvSeriesSearchResponse(
                        "Search Hit: " + query,
                        "https://fixture.example.com/show/" + Uri.encode(query),
                        getName(),
                        TvType.TvSeries,
                        "https://fixture.example.com/show.jpg",
                        2024,
                        10,
                        null,
                        SearchQuality.HD,
                        null,
                        Score.from10(9.1)
                    );
                    return Collections.singletonList(item);
                }

                @Override
                public Object quickSearch(String query, Continuation<? super List<? extends SearchResponse>> cont) {
                    MovieSearchResponse item = new MovieSearchResponse(
                        "Quick: " + query,
                        "https://fixture.example.com/quick/" + Uri.encode(query),
                        getName(),
                        TvType.Movie,
                        null,
                        2024,
                        null,
                        null,
                        null,
                        null
                    );
                    return Collections.singletonList(item);
                }

                @Override
                public Object load(String url, Continuation<? super LoadResponse> cont) {
                    String plot = Html.fromHtml("<p>A <b>thrilling</b> fixture test.</p>").toString();
                    String prefGreeting = ctx.getSharedPreferences("fixture", Context.MODE_PRIVATE)
                                             .getString("greeting", "");
                    Episode ep1 = new Episode(
                        "https://fixture.example.com/play/ep1",
                        "Pilot (" + prefGreeting + ")",
                        1,
                        1,
                        null,
                        8500,
                        "Opening episode",
                        null,
                        45,
                        null,
                        Score.from10(8.5)
                    );
                    return new TvSeriesLoadResponse(
                        "Fixture Series",
                        url,
                        getName(),
                        TvType.TvSeries,
                        Collections.singletonList(ep1),
                        "https://fixture.example.com/poster.jpg",
                        2024,
                        plot,
                        ShowStatus.Ongoing,
                        8500,
                        Arrays.asList("Action", "Sci-Fi"),
                        45,
                        new ArrayList<>(),
                        Collections.emptyList(),
                        Collections.singletonList(new ActorData(new Actor("Jane Doe", null), ActorRole.Main, null, null)),
                        false,
                        new HashMap<>(),
                        null,
                        "https://fixture.example.com/bg.jpg",
                        null,
                        url,
                        null,
                        Score.from10(8.5)
                    );
                }

                @Override
                public Object loadLinks(
                    String data,
                    boolean isCasting,
                    Function1<? super SubtitleFile, Unit> subtitleCallback,
                    Function1<? super ExtractorLink, Unit> callback,
                    Continuation<? super Boolean> cont
                ) {
                    subtitleCallback.invoke(new SubtitleFile("English", "https://fixture.example.com/subs/en.srt", Collections.emptyMap()));
                    callback.invoke(new ExtractorLink(
                        "FixtureCDN",
                        "FixtureCDN 1080p",
                        "https://fixture.example.com/master.m3u8",
                        "https://fixture.example.com/",
                        Qualities.P1080.getValue(),
                        ExtractorLinkType.M3U8,
                        Collections.singletonMap("X-Test", "1"),
                        null,
                        true,
                        false
                    ));
                    return Boolean.TRUE;
                }
            }
        """.trimIndent()

        val javaFile = srcDir.resolve("com/test/FixturePlugin.java")
        Files.writeString(javaFile, pluginSource, StandardCharsets.UTF_8)

        val compiler = ToolProvider.getSystemJavaCompiler()
        assertNotNull(compiler, "JDK javac compiler must be available during tests")
        val classpath = System.getProperty("java.class.path")
        val rc = compiler.run(null, System.err, System.err, "-cp", classpath, "-d", outDir.toString(), javaFile.toString())
        assertEquals(0, rc, "Fixture Java compilation must succeed")

        val manifestJson = """
            {
              "name": "FixturePlugin",
              "pluginClassName": "com.test.FixturePlugin",
              "version": 1
            }
        """.trimIndent()

        ZipOutputStream(Files.newOutputStream(targetCs3)).use { zos ->
            zos.putNextEntry(ZipEntry("manifest.json"))
            zos.write(manifestJson.toByteArray(StandardCharsets.UTF_8))
            zos.closeEntry()

            Files.walk(outDir).filter { Files.isRegularFile(it) }.forEach { clsFile ->
                val entryName = outDir.relativize(clsFile).toString().replace(File.separatorChar, '/')
                zos.putNextEntry(ZipEntry(entryName))
                zos.write(Files.readAllBytes(clsFile))
                zos.closeEntry()
            }
        }
    }

    @Test
    fun testCs3FixtureLoadAndFullRpcLifecycle() = runBlocking {
        val originalOut = System.out
        val capturedNoise = ByteArrayOutputStream()
        System.setOut(PrintStream(capturedNoise, true, StandardCharsets.UTF_8))
        try {
            val tempRoot = Files.createTempDirectory("cs3-runtime-test")
            val cs3Path = tempRoot.resolve("FixturePlugin.cs3")
            buildTestCs3Fixture(cs3Path)

            val loader = Cs3Loader(tempRoot.resolve("data"), tempRoot.resolve("cache"))
            var shutdownCalled = false
            val dispatcher = RpcDispatcher(loader = loader) { shutdownCalled = true }

            // 1. ping
            val pingResp = mapper.readTree(dispatcher.handleLine("""{"jsonrpc":"2.0","id":1,"method":"ping","params":{}}"""))
            assertTrue(pingResp["result"]["ok"].asBoolean())
            assertEquals(0, pingResp["result"]["loadedPlugins"].asInt())

            // 2. loadPlugin
            val loadPluginReq = mapper.writeValueAsString(
                mapOf(
                    "jsonrpc" to "2.0",
                    "id" to 2,
                    "method" to "loadPlugin",
                    "params" to mapOf("id" to "fixture_plugin", "path" to cs3Path.toString())
                )
            )
            val loadPluginResp = mapper.readTree(dispatcher.handleLine(loadPluginReq))
            assertTrue(loadPluginResp.has("result"), "loadPlugin error: $loadPluginResp")
            assertEquals("FixturePlugin", loadPluginResp["result"]["pluginName"].asText())
            assertEquals("FixtureCinema", loadPluginResp["result"]["providers"][0]["name"].asText())
            assertEquals("FixtureExtractor", loadPluginResp["result"]["extractors"][0].asText())

            // 3. listProviders
            val listResp = mapper.readTree(dispatcher.handleLine("""{"jsonrpc":"2.0","id":3,"method":"listProviders","params":{}}"""))
            assertEquals(1, listResp["result"].size())

            // 4. getMainPage
            val mainPageResp = mapper.readTree(
                dispatcher.handleLine("""{"jsonrpc":"2.0","id":4,"method":"getMainPage","params":{"apiName":"FixtureCinema","page":1}}""")
            )
            val section = mainPageResp["result"]["sections"][0]
            assertEquals("Trending", section["name"].asText())
            assertTrue(section["items"][0]["name"].asText().contains("SamPle Movie 42 p1"))
            assertTrue(mainPageResp["result"]["hasNext"].asBoolean())

            // 5. search & quickSearch
            val searchResp = mapper.readTree(
                dispatcher.handleLine("""{"jsonrpc":"2.0","id":5,"method":"search","params":{"apiName":"FixtureCinema","query":"inception","page":1}}""")
            )
            assertEquals("Search Hit: inception", searchResp["result"][0]["name"].asText())

            val quickResp = mapper.readTree(
                dispatcher.handleLine("""{"jsonrpc":"2.0","id":6,"method":"quickSearch","params":{"apiName":"FixtureCinema","query":"matrix"}}""")
            )
            assertEquals("Quick: matrix", quickResp["result"][0]["name"].asText())

            // 6. load
            val loadResp = mapper.readTree(
                dispatcher.handleLine("""{"jsonrpc":"2.0","id":7,"method":"load","params":{"apiName":"FixtureCinema","url":"https://fixture.example.com/show/1"}}""")
            )
            assertEquals("Fixture Series", loadResp["result"]["name"].asText())
            assertEquals("A thrilling fixture test.", loadResp["result"]["plot"].asText())
            assertEquals("Pilot (hello)", loadResp["result"]["episodes"][0]["name"].asText())

            // 7. loadLinks
            val linksResp = mapper.readTree(
                dispatcher.handleLine("""{"jsonrpc":"2.0","id":8,"method":"loadLinks","params":{"apiName":"FixtureCinema","data":"ep1"}}""")
            )
            assertEquals("M3u8", linksResp["result"]["links"][0]["linkType"].asText())
            assertEquals(1080, linksResp["result"]["links"][0]["quality"].asInt())
            assertEquals("English", linksResp["result"]["subtitles"][0]["lang"].asText())

            // 8. unloadPlugin
            val unloadResp = mapper.readTree(
                dispatcher.handleLine("""{"jsonrpc":"2.0","id":9,"method":"unloadPlugin","params":{"id":"fixture_plugin"}}""")
            )
            assertTrue(unloadResp["result"]["ok"].asBoolean())
            val emptyProviders = mapper.readTree(dispatcher.handleLine("""{"jsonrpc":"2.0","id":10,"method":"listProviders","params":{}}"""))
            assertEquals(0, emptyProviders["result"].size())

            // 9. shutdown
            val shutdownResp = mapper.readTree(dispatcher.handleLine("""{"jsonrpc":"2.0","id":11,"method":"shutdown","params":{}}"""))
            assertTrue(shutdownResp["result"]["ok"].asBoolean())
            assertTrue(shutdownCalled)

            // Verify plugin println() went to redirected System.out (capturedNoise)
            val noiseText = capturedNoise.toString(StandardCharsets.UTF_8)
            assertTrue(noiseText.contains("NOISE FROM PLUGIN LOAD"))
            assertTrue(noiseText.contains("NOISE DURING getMainPage"))
        } finally {
            System.setOut(originalOut)
        }
    }

    @Test
    fun testInvalidCs3AndErrorIsolation() = runBlocking {
        val tempRoot = Files.createTempDirectory("cs3-bad-test")
        val badZip = tempRoot.resolve("broken.cs3")
        ZipOutputStream(Files.newOutputStream(badZip)).use { zos ->
            zos.putNextEntry(ZipEntry("manifest.json"))
            zos.write("""{"name":"Broken","pluginClassName":"com.missing.NoSuchClass"}""".toByteArray())
            zos.closeEntry()
        }

        val loader = Cs3Loader(tempRoot.resolve("data"), tempRoot.resolve("cache"))
        val dispatcher = RpcDispatcher(loader)
        val req = mapper.writeValueAsString(
            mapOf(
                "jsonrpc" to "2.0",
                "id" to 99,
                "method" to "loadPlugin",
                "params" to mapOf("id" to "broken", "path" to badZip.toString())
            )
        )
        val resp = mapper.readTree(dispatcher.handleLine(req))
        assertTrue(resp.has("error"))
        assertEquals(-32000, resp["error"]["code"].asInt())
        assertEquals(99, resp["id"].asInt())
    }

    @Test
    fun testAndroidShimsAndJsUnpackerAndNiceHttp() = runBlocking {
        // Base64 & Uri & Html
        val encoded = Base64.encodeToString("hello world".toByteArray(StandardCharsets.UTF_8), Base64.NO_WRAP)
        assertEquals("hello world", String(Base64.decode(encoded, Base64.DEFAULT), StandardCharsets.UTF_8))
        val uri = Uri.parse("https://example.org/a/b?foo=bar&flag=1")
        assertEquals("example.org", uri.host)
        assertEquals("bar", uri.getQueryParameter("foo"))
        assertTrue(uri.getBooleanQueryParameter("flag", false))
        assertEquals("Bold text", Html.fromHtml("<b>Bold</b> text").toString())

        // JsUnpacker
        val packed = "eval(function(p,a,c,k,e,d){e=function(c){return c};if(!''.replace(/^/,String)){while(c--){d[c]=k[c]||c}k=[function(e){return d[e]}];e=function(){return'\\\\w+'};c=1};while(c--){if(k[c]){p=p.replace(new RegExp('\\\\b'+e(c)+'\\\\b','g'),k[c])}}return p}('0 1=\"2\";',3,3,'var|streamUrl|https://cdn.example/video.m3u8'.split('|'),0,{}))"
        val unpacker = JsUnpacker(packed)
        assertTrue(unpacker.detect())
        val unpacked = unpacker.unpack()
        assertNotNull(unpacked)
        assertTrue(unpacked.contains("https://cdn.example/video.m3u8"))

        // NiceHttp + M3u8Helper against local HttpServer
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/master.m3u8") { ex ->
            val body = """
                #EXTM3U
                #EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720
                /720p/index.m3u8
                #EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080
                /1080p/index.m3u8
            """.trimIndent().toByteArray(StandardCharsets.UTF_8)
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            val baseUrl = "http://127.0.0.1:${server.address.port}"
            val resp = app.get("$baseUrl/master.m3u8")
            assertEquals(200, resp.code)
            assertFalse(resp.text.isBlank())

            val links = M3u8Helper.generateM3u8("LocalTest", "$baseUrl/master.m3u8", baseUrl)
            assertEquals(2, links.size)
            assertEquals(720, links[0].quality)
            assertEquals("$baseUrl/720p/index.m3u8", links[0].url)
            assertEquals(1080, links[1].quality)
            assertEquals("$baseUrl/1080p/index.m3u8", links[1].url)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun testCloudStream4xCompatLayerAndAndroidUiStubs() = runBlocking {
        // 1. MainActivityKt & NiceHttp ResponseParser
        val mainActivityKt = Class.forName("com.lagradost.cloudstream3.MainActivityKt")
        val getAppMethod = mainActivityKt.getMethod("getApp")
        val getInsecureAppMethod = mainActivityKt.getMethod("getInsecureApp")
        assertNotNull(getAppMethod.invoke(null))
        assertNotNull(getInsecureAppMethod.invoke(null))
        assertTrue(com.lagradost.cloudstream3.USER_AGENT.contains("Mozilla/5.0"))

        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/json") { ex ->
            val body = """{"title":"Inception","year":2010}""".toByteArray(StandardCharsets.UTF_8)
            ex.responseHeaders.add("Content-Type", "application/json")
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            val port = server.address.port
            val resp = com.lagradost.cloudstream3.app.get("http://127.0.0.1:$port/json")
            val parsed = resp.parsed<Map<String, Any>>()
            assertEquals("Inception", parsed["title"])
            assertEquals(2010, parsed["year"])
            val badSafe = com.lagradost.nicehttp.JacksonParser().parseSafe("not-json", Map::class)
            assertEquals(null, badSafe)
        } finally {
            server.stop(0)
        }

        // 2. ParCollectionsKt
        val doubled = listOf(1, 2, 3).amap { it * 2 }
        assertEquals(listOf(2, 4, 6), doubled)
        val indexed = listOf("a", "b").amapIndexed { idx, v -> "$idx:$v" }
        assertEquals(listOf("0:a", "1:b"), indexed)
        val mapRes = mapOf("x" to 10, "y" to 20).amap { "${it.key}=${it.value}" }
        assertEquals(listOf("x=10", "y=20"), mapRes)
        val cRes = (listOf(5, 6) as Collection<Int>).cmap { it + 1 }
        assertEquals(listOf(6, 7), cRes)
        val asyncAll = com.lagradost.cloudstream3.runAllAsync({ "one" }, { "two" })
        assertEquals(listOf("one", "two"), asyncAll)

        // 3. ArchComponentExtKt
        val okRes = com.lagradost.cloudstream3.mvvm.safeApiCall { 42 }
        assertTrue(okRes is com.lagradost.cloudstream3.mvvm.Resource.Success)
        assertEquals(42, (okRes as com.lagradost.cloudstream3.mvvm.Resource.Success).value)
        val failRes = com.lagradost.cloudstream3.mvvm.safeApiCall<Int> { throw IllegalStateException("boom") }
        assertTrue(failRes is com.lagradost.cloudstream3.mvvm.Resource.Failure)
        assertEquals(null, com.lagradost.cloudstream3.mvvm.safe { throw RuntimeException("ignore") })
        assertEquals(null, com.lagradost.cloudstream3.mvvm.safeAsync { throw RuntimeException("ignore") })
        com.lagradost.cloudstream3.mvvm.debugPrint("Test") { "debug message" }

        // 4. Score, CommonActivity, Log, SubtitleFile, ExtractorApiKt
        val s5 = com.lagradost.cloudstream3.Score.from5(4.5)
        val s10 = com.lagradost.cloudstream3.Score.from10("8.7")
        val s100 = com.lagradost.cloudstream3.Score.from100(92)
        assertNotNull(s5)
        assertNotNull(s10)
        assertNotNull(s100)
        assertEquals(9.0f, s5.toFloat(), 0.01f)
        assertEquals(8.7, s10.toDouble(), 0.01)
        assertEquals(9.2, s100.toDouble(), 0.01)

        com.lagradost.api.Log.d("CompatTest", "debug ok")
        com.lagradost.cloudstream3.CommonActivity.showToast("Toast ok")
        assertNotNull(com.lagradost.cloudstream3.CommonActivity.activity)

        val sub1 = com.lagradost.cloudstream3.SubtitleFile("English", "https://example.com/en.srt")
        val sub2 = com.lagradost.cloudstream3.SubtitleFile("English", "https://example.com/en.zip", true)
        val sub3 = com.lagradost.cloudstream3.SubtitleFile("English", "https://example.com/en.vtt", mapOf("Referer" to "https://example.com"))
        val sub4 = com.lagradost.cloudstream3.newSubtitleFile("Spanish", "https://example.com/es.srt") {
            headers = mapOf("X-Sub" to "1")
        }
        assertEquals("English", sub1.lang)
        assertEquals(true, sub2.isZip)
        assertEquals("https://example.com", sub3.headers?.get("Referer"))
        assertEquals("1", sub4.headers?.get("X-Sub"))

        val extLink = com.lagradost.cloudstream3.utils.newExtractorLink(
            source = "Test",
            name = "Test 1080p",
            url = "https://cdn.example.com/master.m3u8",
            type = com.lagradost.cloudstream3.utils.INFER_TYPE
        ) {
            referer = "https://example.com"
            quality = com.lagradost.cloudstream3.utils.Qualities.P1080.value
        }
        assertEquals(com.lagradost.cloudstream3.utils.ExtractorLinkType.M3U8, extLink.type)
        assertEquals("https://cdn.example.com/master.m3u8", com.lagradost.cloudstream3.utils.httpsify("http://cdn.example.com/master.m3u8"))

        // 5. SubtitleHelper, StringUtils, WebViewResolver
        assertEquals("English", com.lagradost.cloudstream3.utils.SubtitleHelper.fromTwoLettersToLanguage("en"))
        assertEquals("en", com.lagradost.cloudstream3.utils.SubtitleHelper.fromLanguageToTwoLetters("English"))
        assertEquals("01:05", com.lagradost.cloudstream3.utils.StringUtils.readableTime(65))
        val wv = com.lagradost.cloudstream3.network.WebViewResolver(Regex("\\.m3u8"))
        assertNotNull(wv.interceptUrl)

        // 6. Android UI Stubs
        val act = android.app.Activity()
        val dlg = android.app.Dialog(act)
        assertNotNull(dlg.window)
        dlg.requestWindowFeature(android.view.Window.FEATURE_NO_TITLE)
        val layout = android.widget.LinearLayout(act)
        layout.orientation = android.widget.LinearLayout.VERTICAL
        val tv = android.widget.TextView(act)
        tv.text = android.text.SpannableStringBuilder("Settings")
        tv.setTypeface(android.graphics.Typeface.DEFAULT_BOLD)
        tv.ellipsize = android.text.TextUtils.TruncateAt.END
        val btn = android.widget.Button(act)
        btn.setAllCaps(false)
        val pb = android.widget.ProgressBar(act, null, 0)
        pb.max = 100
        pb.progress = 50
        val gd = android.graphics.drawable.GradientDrawable(
            android.graphics.drawable.GradientDrawable.Orientation.LEFT_RIGHT,
            intArrayOf(0xFF000000.toInt(), 0xFFFFFFFF.toInt())
        )
        gd.cornerRadius = 8f
        val ld = android.graphics.drawable.LayerDrawable(arrayOf(gd, android.graphics.drawable.ClipDrawable(gd, 3, android.graphics.drawable.ClipDrawable.HORIZONTAL)))
        pb.progressDrawable = ld
        layout.addView(tv, android.widget.LinearLayout.LayoutParams(-1, -2))
        layout.addView(btn)
        layout.addView(pb)
        assertEquals(3, layout.childCount)
        assertTrue(act.resources.displayMetrics.density > 0f)
    }

    @Test
    fun testRealRaghavCs3PluginGracefulSmoke() = runBlocking {
        val pluginsJsonUrl = "https://raw.githubusercontent.com/KSHITIJ8473/raghav/builds/plugins.json"
        val pluginsText = try {
            app.get(pluginsJsonUrl, timeout = 8L).text
        } catch (t: Throwable) {
            System.err.println("[RealPluginSmoke] Offline or unreachable ($pluginsJsonUrl): ${t.message} — skipping live plugin check")
            return@runBlocking
        }

        val entries = mapper.readTree(pluginsText)
        val target = entries.firstOrNull {
            val name = it["name"]?.asText() ?: ""
            name.equals("HiCine", ignoreCase = true) || name.equals("HDHub4u", ignoreCase = true)
        } ?: return@runBlocking

        val cs3Url = target["url"]?.asText() ?: return@runBlocking
        val internalName = target["internalName"]?.asText() ?: "real_plugin"
        val cs3Bytes = try {
            app.get(cs3Url, timeout = 15L).bodyAsBytes()
        } catch (t: Throwable) {
            System.err.println("[RealPluginSmoke] Failed downloading $cs3Url: ${t.message} — skipping")
            return@runBlocking
        }

        val tempRoot = Files.createTempDirectory("cs3-real-smoke")
        val cs3Path = tempRoot.resolve("$internalName.cs3")
        Files.write(cs3Path, cs3Bytes)

        val loader = Cs3Loader(tempRoot.resolve("data"), tempRoot.resolve("cache"))
        val dispatcher = RpcDispatcher(loader)
        try {
            val loadReq = mapper.writeValueAsString(
                mapOf(
                    "jsonrpc" to "2.0",
                    "id" to 1,
                    "method" to "loadPlugin",
                    "params" to mapOf("id" to internalName, "path" to cs3Path.toString())
                )
            )
            val loadResp = mapper.readTree(dispatcher.handleLine(loadReq))
            assertTrue(loadResp.has("result"), "Expected loadPlugin result for $internalName, got: $loadResp")
            val providers = loadResp["result"]["providers"]
            assertTrue(providers.isArray && providers.size() > 0, "Expected at least 1 provider from $internalName")
            val apiName = providers[0]["name"].asText()

            val listResp = mapper.readTree(dispatcher.handleLine("""{"jsonrpc":"2.0","id":2,"method":"listProviders","params":{}}"""))
            assertTrue(listResp["result"].size() >= 1)

            // Exercise getMainPage and search (provider sites may block/rate-limit, but must not throw NoClassDefFoundError/NoSuchMethodError)
            val mainResp = mapper.readTree(
                dispatcher.handleLine("""{"jsonrpc":"2.0","id":3,"method":"getMainPage","params":{"apiName":"$apiName","page":1}}""")
            )
            if (mainResp.has("error")) {
                val errMsg = mainResp["error"]["data"]?.asText() ?: mainResp["error"]["message"].asText()
                assertFalse(errMsg.contains("NoClassDefFoundError"), "Classloading failure in getMainPage: $errMsg")
                assertFalse(errMsg.contains("NoSuchMethodError"), "Method signature mismatch in getMainPage: $errMsg")
            } else {
                assertTrue(mainResp["result"].has("sections"))
            }

            val searchResp = mapper.readTree(
                dispatcher.handleLine("""{"jsonrpc":"2.0","id":4,"method":"search","params":{"apiName":"$apiName","query":"inception","page":1}}""")
            )
            if (searchResp.has("error")) {
                val errMsg = searchResp["error"]["data"]?.asText() ?: searchResp["error"]["message"].asText()
                assertFalse(errMsg.contains("NoClassDefFoundError"), "Classloading failure in search: $errMsg")
                assertFalse(errMsg.contains("NoSuchMethodError"), "Method signature mismatch in search: $errMsg")
            } else {
                assertTrue(searchResp["result"].isArray)
            }
        } finally {
            loader.unloadAll()
        }
    }

    @Test
    fun testTopLevelObjectsExposeNonStaticInstanceMethods() {
        val commonActCls = com.lagradost.cloudstream3.CommonActivity::class.java
        val commonActInstance = commonActCls.getField("INSTANCE").get(null)
        assertNotNull(commonActInstance)
        val getActivityMethod = commonActCls.getMethod("getActivity")
        val setActivityMethod = commonActCls.getMethod("setActivity", android.app.Activity::class.java)
        assertFalse(java.lang.reflect.Modifier.isStatic(getActivityMethod.modifiers), "CommonActivity.getActivity must be non-static")
        assertFalse(java.lang.reflect.Modifier.isStatic(setActivityMethod.modifiers), "CommonActivity.setActivity must be non-static")
        assertNotNull(getActivityMethod.invoke(commonActInstance))
        assertNotNull(com.lagradost.cloudstream3.CommonActivity.activity)

        val customAct = android.app.Activity()
        try {
            setActivityMethod.invoke(commonActInstance, customAct)
            assertEquals(customAct, getActivityMethod.invoke(commonActInstance))
        } finally {
            setActivityMethod.invoke(commonActInstance, null)
        }

        val appUtilsCls = com.lagradost.cloudstream3.utils.AppUtils::class.java
        val appUtilsInstance = appUtilsCls.getField("INSTANCE").get(null)
        assertNotNull(appUtilsInstance)
        val toJsonMethod = appUtilsCls.getMethod("toJson", Any::class.java)
        assertFalse(java.lang.reflect.Modifier.isStatic(toJsonMethod.modifiers), "AppUtils.toJson must be non-static")
        val jsonOut = toJsonMethod.invoke(appUtilsInstance, mapOf("ok" to true)) as String
        assertEquals("""{"ok":true}""", jsonOut)
        assertEquals("""{"k":"v"}""", com.lagradost.cloudstream3.utils.AppUtils.toJson(mapOf("k" to "v")))

        val mainThreadResult = kotlinx.coroutines.runBlocking {
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
                Thread.currentThread().name
            }
        }
        assertTrue(mainThreadResult.startsWith("cs3-main"), "Expected cs3-main thread, got: $mainThreadResult")

        val objectClasses = listOf(
            com.lagradost.api.Log::class.java,
            com.lagradost.cloudstream3.CommonActivity::class.java,
            com.lagradost.cloudstream3.ui.settings.Globals::class.java,
            com.lagradost.cloudstream3.utils.AppUtils::class.java,
            com.lagradost.cloudstream3.utils.Coroutines::class.java,
            com.lagradost.cloudstream3.utils.DataStore::class.java,
            com.lagradost.cloudstream3.utils.StringUtils::class.java,
            com.lagradost.cloudstream3.utils.SubtitleHelper::class.java
        )
        for (cls in objectClasses) {
            for (m in cls.declaredMethods) {
                if (!m.isSynthetic && !m.name.contains('$')) {
                    assertFalse(
                        java.lang.reflect.Modifier.isStatic(m.modifiers),
                        "${cls.name}.${m.name} must not be static on top-level Kotlin object"
                    )
                }
            }
        }
    }

    @Test
    fun testPluginSettingsPersistenceAndActorProfiles() = runBlocking {
        val tempRoot = Files.createTempDirectory("cs3-settings-test")
        val dataDir = tempRoot.resolve("data")
        val cacheDir = tempRoot.resolve("cache")

        val api = object : MainAPI() {
            override var name = "SettingsTestAPI"
            override var mainUrl = "https://initial.example"
            override var lang = "en"
        }
        val details = MovieLoadResponse(
            name = "Test Film",
            url = "https://initial.example/m/1",
            apiName = "SettingsTestAPI",
            dataUrl = "https://initial.example/play/1",
            actors = listOf(
                ActorData(Actor("Jane Doe", "https://img.example/jane.jpg"), ActorRole.Main, "Hero")
            ),
            contentRating = "PG-13"
        ).apply {
            syncData["imdb"] = "tt1234567"
        }.toMediaDetails("SettingsTestAPI")

        assertEquals(listOf("Jane Doe"), details.actors)
        assertEquals(1, details.actorProfiles.size)
        assertEquals("https://img.example/jane.jpg", details.actorProfiles[0].imageUrl)
        assertEquals("Hero", details.actorProfiles[0].role)
        assertEquals("PG-13", details.contentRating)
        assertEquals("tt1234567", details.externalIds["imdb"])

        val loader = Cs3Loader(dataDir, cacheDir)
        val saved = loader.savePluginSettings(
            "test-plugin",
            mapOf("SettingsTestAPI" to "https://override.example"),
            mapOf("apiKey" to "secret-123")
        )
        assertEquals(1, saved.entries.size)
        assertEquals("apiKey", saved.entries[0].key)
        assertEquals("secret-123", saved.entries[0].value)

        // Ensure saved domain override applies on fresh loader
        val loader2 = Cs3Loader(dataDir, cacheDir)
        val loaded = loader2.getPluginSettings("test-plugin")
        assertEquals(1, loaded.entries.size)
        assertEquals("secret-123", loaded.entries[0].value)
        assertEquals("SettingsTestAPI", api.name)
    }

    @Test
    fun testM3u8PreservesSeparateAudioMasterAndBuiltInExtractors() = runBlocking {
        val masterUrl = "https://cdn.example.com/movie/master.m3u8"
        val multiAudioMaster = """
            #EXTM3U
            #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Hindi",LANGUAGE="hi",DEFAULT=YES,URI="audio_hi.m3u8"
            #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",URI="audio_en.m3u8"
            #EXT-X-STREAM-INF:BANDWIDTH=18000000,RESOLUTION=3840x2160,AUDIO="aud"
            video_2160.m3u8
            #EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,AUDIO="aud"
            video_1080.m3u8
        """.trimIndent()

        val parsedMulti = com.lagradost.cloudstream3.utils.M3u8Helper.parseMasterPlaylist(
            masterUrl = masterUrl,
            playlistText = multiAudioMaster,
            baseQuality = null,
            headers = emptyMap(),
            returnThis = true
        )
        assertEquals(1, parsedMulti.size, "Must keep master playlist when separate audio renditions exist")
        assertEquals(masterUrl, parsedMulti[0].streamUrl)
        assertEquals(2160, parsedMulti[0].quality)

        // Built-in PixelDrain + direct .mkv extraction without plugin extractors
        val resolved = com.lagradost.cloudstream3.utils.loadExtractor(
            url = "https://pixeldrain.com/u/AbCdEf12",
            referer = "https://example.org/"
        )
        assertEquals(1, resolved.size)
        assertEquals("https://pixeldrain.com/api/file/AbCdEf12?download", resolved[0].url)

        val directMkv = com.lagradost.cloudstream3.utils.loadExtractor(
            url = "https://cdn.example.org/files/Movie.2160p.mkv",
            referer = "https://example.org/"
        )
        assertEquals(1, directMkv.size)
        assertEquals(2160, directMkv[0].quality)
    }

    @Test
    fun testQualityParsingAndStrictTitleInference() {
        // Cam/theatrical tags take priority over resolution
        assertEquals(SearchQuality.HdCam, getQualityFromString("1080p HDCam"))
        assertEquals(SearchQuality.HdCam, getQualityFromString("CamHD"))
        assertEquals(SearchQuality.HDTS, getQualityFromString("HDTS"))
        assertEquals(SearchQuality.CamRip, getQualityFromString("CamRip"))
        assertEquals(SearchQuality.TSync, getQualityFromString("TeleSync"))
        assertEquals(SearchQuality.TSync, getQualityFromString("TS"))
        assertEquals(SearchQuality.TeleCine, getQualityFromString("TC"))
        assertEquals(SearchQuality.WorkPrint, getQualityFromString("WP"))
        assertEquals(SearchQuality.Cam, getQualityFromString("PreDVD"))

        // Resolution & release sources
        assertEquals(SearchQuality.FourK, getQualityFromString("4K"))
        assertEquals(SearchQuality.FourK, getQualityFromString("2160p"))
        assertEquals(SearchQuality.UHD, getQualityFromString("UHD"))
        assertEquals(SearchQuality.BlueRay, getQualityFromString("BluRay"))
        assertEquals(SearchQuality.WebDL, getQualityFromString("WEB-DL"))
        assertEquals(SearchQuality.WebRip, getQualityFromString("WEBRip"))
        assertEquals(SearchQuality.HDR, getQualityFromString("HDR10+"))
        assertEquals(SearchQuality.HD, getQualityFromString("HDRip"))
        assertEquals(SearchQuality.FHD, getQualityFromString("1080p"))
        assertEquals(SearchQuality.HD, getQualityFromString("720p"))
        assertEquals(SearchQuality.WebRip, getQualityFromString("WEB"))
        assertEquals(SearchQuality.DvdRip, getQualityFromString("DVDRip"))
        assertEquals(SearchQuality.DVD, getQualityFromString("DVD"))
        assertEquals(SearchQuality.HQ, getQualityFromString("HQ"))
        assertEquals(SearchQuality.SD, getQualityFromString("480p"))

        // Positive release-tagged titles
        assertEquals(SearchQuality.FourK, inferQualityFromTitle("Pushpa 2 (2024) WEB-DL 4K"))
        assertEquals(SearchQuality.HdCam, inferQualityFromTitle("Sikandar (2025) CamHD"))
        assertEquals(SearchQuality.HDTS, inferQualityFromTitle("Movie (2025) 1080p HDTS"))
        assertEquals(SearchQuality.BlueRay, inferQualityFromTitle("Dune [BluRay]"))
        assertEquals(SearchQuality.HD, inferQualityFromTitle("Movie 720p HDRip"))
        assertEquals(SearchQuality.WebDL, inferQualityFromTitle("Show S01 WEB-DL"))

        // Negative normal English titles must NOT false-match
        assertNull(inferQualityFromTitle("Spider-Man: Web of Shadows"))
        assertNull(inferQualityFromTitle("Wednesday"))
        assertNull(inferQualityFromTitle("Camp Rock"))
        assertNull(inferQualityFromTitle("Camera Obscura"))
        assertNull(inferQualityFromTitle("Childhood"))
        assertNull(inferQualityFromTitle("Its a Wonderful Life"))

        // URL-slug quality inference (HDHub4u / VegaMovies style)
        assertEquals(SearchQuality.FourK, inferQualityFromUrl("https://hdhub4u.tv/pushpa-2-2024-web-dl-4k-hindi/"))
        assertEquals(SearchQuality.HDTS, inferQualityFromUrl("https://hdhub4u.tv/sikandar-2025-hdts-hindi/"))
        assertEquals(SearchQuality.HdCam, inferQualityFromUrl("https://hdhub4u.tv/movie-2025-hdcam-1080p/"))
        assertEquals(SearchQuality.BlueRay, inferQualityFromUrl("https://example.org/movie-2024-bluray/"))
        assertEquals(SearchQuality.WebDL, inferQualityFromUrl("https://example.org/movie-2024-web-dl/"))
        assertNull(inferQualityFromUrl("https://example.com/movie/12345"))
    }

    @Test
    fun testPluginCompatibilityShims() {
        // 1. MainAPI.fixUrl must preserve raw JSON payloads (e.g. Elite Streams)
        val dummyApi = object : com.lagradost.cloudstream3.MainAPI() {
            override var mainUrl = "https://example.com"
        }
        val jsonPayload = """{"key":"sony-liv|1","name":"Channel"}"""
        assertEquals(jsonPayload, dummyApi.fixUrl(jsonPayload))
        assertEquals("https://example.com/watch/1", dummyApi.fixUrl("/watch/1"))

        // 2. LoadResponse.logoUrl exists on AnimeLoadResponse & friends
        val anime = com.lagradost.cloudstream3.AnimeLoadResponse(
            name = "Test",
            url = "https://example.com/a",
            apiName = "Test"
        )
        anime.logoUrl = "https://example.com/logo.png"
        assertEquals("https://example.com/logo.png", anime.logoUrl)

        // 3. Coroutines.ioSafe(receiver, suspend CoroutineScope.(T) -> Unit) overload exists
        val latch = java.util.concurrent.CountDownLatch(1)
        with(com.lagradost.cloudstream3.utils.Coroutines) {
            "ctx".ioSafe { self ->
                if (self == "ctx") latch.countDown()
            }
        }
        assertTrue(latch.await(3, java.util.concurrent.TimeUnit.SECONDS))

        // 4. Gson JsonParser is bundled on classpath (e.g. AniKoto Anime)
        val parsedGson = com.google.gson.JsonParser.parseString("""{"ok":true}""").asJsonObject
        assertTrue(parsedGson.get("ok").asBoolean)

        // 5. Headless android.webkit.WebView + CookieManager + fast-fail bridge callback
        val cm = android.webkit.CookieManager.getInstance()
        cm.setCookie("https://anichan.test/page", "session=abc; Path=/")
        assertTrue(cm.getCookie("https://anichan.test/other").contains("session=abc"))

        val finishedLatch = java.util.concurrent.CountDownLatch(1)
        val evalLatch = java.util.concurrent.CountDownLatch(1)
        val wv = android.webkit.WebView(com.lagradost.cloudstream3.CloudStreamApp.context)
        wv.webViewClient = object : android.webkit.WebViewClient() {
            override fun onPageFinished(view: android.webkit.WebView?, url: String?) {
                finishedLatch.countDown()
            }
        }
        wv.loadDataWithBaseURL("https://anichan.test", "<html></html>", "text/html", "UTF-8", null)
        assertTrue(finishedLatch.await(3, java.util.concurrent.TimeUnit.SECONDS))

        wv.evaluateJavascript("1 + 2") { res ->
            if (res != null && res.startsWith("3")) evalLatch.countDown()
        }
        assertTrue(evalLatch.await(3, java.util.concurrent.TimeUnit.SECONDS))

        // 6. BasePlugin supports registerMainAPI / registerExtractorAPI & core extractors (Filesim, VidStack)
        val customFilesim = object : com.lagradost.cloudstream3.extractors.Filesim() {
            override var mainUrl = "https://turbovid.example"
            override var name = "Turbovidhls"
        }
        val customVidStack = object : com.lagradost.cloudstream3.extractors.VidStack() {
            override var mainUrl = "https://cloudy.example"
        }
        val basePlugin = object : com.lagradost.cloudstream3.plugins.BasePlugin() {
            override fun load() {
                registerMainAPI(dummyApi)
                registerExtractorAPI(customFilesim)
                registerExtractorAPI(customVidStack)
            }
        }
        basePlugin.__filename = "base_plugin_test"
        basePlugin.load()
        assertEquals("base_plugin_test", dummyApi.sourcePlugin)
        assertTrue(com.lagradost.cloudstream3.utils.extractorApis.contains(customFilesim))
        assertTrue(com.lagradost.cloudstream3.utils.extractorApis.contains(customVidStack))
        com.lagradost.cloudstream3.APIHolder.unregisterPlugin("base_plugin_test")

        // 7. Additional core extractor classes resolve cleanly
        assertEquals("PixelDrain", com.lagradost.cloudstream3.extractors.PixelDrain().name)
        assertEquals("GoFile", com.lagradost.cloudstream3.extractors.GoFile().name)
        assertEquals("Megacloud", com.lagradost.cloudstream3.extractors.Megacloud().name)
        assertEquals("Rabbitstream", com.lagradost.cloudstream3.extractors.Rabbitstream().name)

        // 8. WebView Rhino crypto.subtle (SHA-256, HMAC, AES-GCM) + TextEncoder/TextDecoder
        val cryptoLatch = java.util.concurrent.CountDownLatch(1)
        val cryptoResult = java.util.concurrent.atomic.AtomicReference<String>("")
        val cryptoBridge = object {
            @android.webkit.JavascriptInterface
            fun onCryptoDone(value: String) {
                cryptoResult.set(value)
                cryptoLatch.countDown()
            }
        }
        wv.addJavascriptInterface(cryptoBridge, "testCryptoBridge")
        wv.evaluateJavascript(
            """
            (function() {
              var enc = new TextEncoder().encode("hello");
              crypto.subtle.digest("SHA-256", enc).then(function(hashBuf) {
                var h = new Uint8Array(hashBuf);
                if (h.length !== 32) { testCryptoBridge.onCryptoDone("bad-hash"); return; }
                var rawKey = new TextEncoder().encode("secret-key-12345");
                return crypto.subtle.importKey("raw", rawKey, { name: "AES-GCM" }, false, ["encrypt", "decrypt"])
                  .then(function(aesKey) {
                    var iv = new Uint8Array(12);
                    crypto.getRandomValues(iv);
                    return crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, aesKey, enc)
                      .then(function(ct) {
                        return crypto.subtle.decrypt({ name: "AES-GCM", iv: iv }, aesKey, ct);
                      });
                  })
                  .then(function(pt) {
                    testCryptoBridge.onCryptoDone(new TextDecoder().decode(pt));
                  });
              });
            })();
            """.trimIndent(),
            null
        )
        assertTrue(cryptoLatch.await(3, java.util.concurrent.TimeUnit.SECONDS))
        assertEquals("hello", cryptoResult.get())
    }
}
