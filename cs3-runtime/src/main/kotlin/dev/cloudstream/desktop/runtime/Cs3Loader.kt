package dev.cloudstream.desktop.runtime

import android.content.Context
import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.googlecode.d2j.Method
import com.googlecode.d2j.dex.Dex2jar
import com.googlecode.d2j.dex.DexExceptionHandler
import com.googlecode.d2j.node.DexMethodNode
import com.googlecode.d2j.reader.DexFileReader
import com.googlecode.d2j.reader.MultiDexFileReader
import com.lagradost.cloudstream3.APIHolder
import com.lagradost.cloudstream3.CloudStreamApp
import com.lagradost.cloudstream3.MainAPI
import com.lagradost.cloudstream3.plugins.BasePlugin
import com.lagradost.cloudstream3.plugins.CloudstreamPlugin
import com.lagradost.cloudstream3.plugins.Plugin
import com.lagradost.cloudstream3.utils.ExtractorApi
import java.io.File
import java.net.URLClassLoader
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.zip.ZipFile

data class Cs3Manifest(
    val name: String? = null,
    val pluginClassName: String? = null,
    val version: Int? = null,
    val requiresResources: Boolean? = null
)

data class StoredPluginSettings(
    val domainOverrides: MutableMap<String, String> = mutableMapOf(),
    val entries: MutableMap<String, String> = mutableMapOf()
)

class Cs3Loader(
    private val dataDir: Path,
    private val cacheDir: Path
) {
    data class LoadedPlugin(
        val id: String,
        val pluginName: String,
        val sourcePath: Path,
        val classLoader: URLClassLoader,
        val instance: Any,
        val providers: List<MainAPI>,
        val extractors: List<ExtractorApi>,
        val defaultMainUrls: Map<String, String>
    )

    private val mapper = jacksonObjectMapper()
        .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)

    private val loadedPlugins = ConcurrentHashMap<String, LoadedPlugin>()

    init {
        Files.createDirectories(dataDir)
        Files.createDirectories(cacheDir)
        if (CloudStreamApp.context == null) {
            CloudStreamApp.context = Context(
                dataDir.resolve("app_files").toFile(),
                cacheDir.resolve("app_cache").toFile(),
                null,
                Cs3Loader::class.java.classLoader,
                "dev.cloudstream.desktop"
            )
        }
    }

    @Synchronized
    fun loadPlugin(id: String, pluginPath: Path): LoadPluginResultDto {
        val absPath = pluginPath.toAbsolutePath().normalize()
        require(Files.isRegularFile(absPath)) { "Plugin file does not exist: $absPath" }

        if (loadedPlugins.containsKey(id)) {
            unloadPlugin(id)
        }

        val safeId = id.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        val pluginFilesDir = dataDir.resolve("plugins").resolve(safeId)
        val pluginCacheDir = cacheDir.resolve("plugins").resolve(safeId)
        val assetsDir = pluginCacheDir.resolve("assets")
        Files.createDirectories(pluginFilesDir)
        Files.createDirectories(pluginCacheDir)

        val fileFingerprint = "${Files.size(absPath)}-${Files.getLastModifiedTime(absPath).toMillis()}"
        val fpFile = pluginCacheDir.resolve(".fingerprint")

        var manifest: Cs3Manifest? = null
        var cachedPluginClassName: String? = null
        var cachedPluginName: String? = null
        var cachedJarFastPath: Path? = null

        if (Files.isRegularFile(fpFile)) {
            try {
                val lines = Files.readAllLines(fpFile, Charsets.UTF_8)
                if (lines.size >= 4 && lines[0] == fileFingerprint && lines[1].isNotBlank() && lines[2].isNotBlank()) {
                    val candidateJar = cacheDir.resolve("${lines[1]}-v2.jar")
                    if (Files.isRegularFile(candidateJar) && Files.size(candidateJar) > 0L) {
                        cachedJarFastPath = candidateJar
                        cachedPluginClassName = lines[2]
                        cachedPluginName = lines[3].takeIf { it.isNotBlank() }
                    }
                }
            } catch (_: Throwable) {
                cachedJarFastPath = null
            }
        }

        val jarForClassLoader: Path
        val computedShaForFp: String?

        if (cachedJarFastPath != null) {
            jarForClassLoader = cachedJarFastPath
            computedShaForFp = null
        } else {
            val dexEntries = mutableListOf<Pair<String, ByteArray>>()
            var hasClassFiles = false

            ZipFile(absPath.toFile()).use { zip ->
                val entries = zip.entries()
                while (entries.hasMoreElements()) {
                    val entry = entries.nextElement()
                    if (entry.isDirectory) continue
                    val name = entry.name
                    when {
                        name == "manifest.json" -> {
                            val json = zip.getInputStream(entry).bufferedReader(Charsets.UTF_8).readText()
                            manifest = mapper.readValue(json, Cs3Manifest::class.java)
                        }
                        name.matches(Regex("^classes\\d*\\.dex$")) -> {
                            val bytes = zip.getInputStream(entry).readBytes()
                            dexEntries.add(name to bytes)
                        }
                        name.endsWith(".class") -> {
                            hasClassFiles = true
                        }
                        name.startsWith("assets/") -> {
                            val rel = name.removePrefix("assets/")
                            if (rel.isNotEmpty() && !rel.contains("..")) {
                                val outFile = assetsDir.resolve(rel)
                                Files.createDirectories(outFile.parent)
                                zip.getInputStream(entry).use { input ->
                                    Files.copy(input, outFile, StandardCopyOption.REPLACE_EXISTING)
                                }
                            }
                        }
                    }
                }
            }

            when {
                dexEntries.isNotEmpty() -> {
                    dexEntries.sortWith(compareBy({ dexOrder(it.first) }, { it.first }))
                    val sha = computeSha256(absPath)
                    val cachedJar = cacheDir.resolve("$sha-v2.jar")
                    if (!Files.isRegularFile(cachedJar) || Files.size(cachedJar) == 0L) {
                        translateDexToJar(dexEntries.map { it.second }, cachedJar)
                    }
                    jarForClassLoader = cachedJar
                    computedShaForFp = sha
                }
                hasClassFiles -> {
                    jarForClassLoader = absPath
                    computedShaForFp = null
                }
                else -> throw IllegalArgumentException(
                    "Plugin '$id' ($absPath) contains neither classes.dex nor .class entries"
                )
            }
        }

        val classLoader = URLClassLoader(
            arrayOf(jarForClassLoader.toUri().toURL()),
            Cs3Loader::class.java.classLoader
        )

        CompatibilityScanner.scanJar(id, jarForClassLoader, classLoader)

        var initialized = false
        try {
            val pluginClassName = cachedPluginClassName
                ?: manifest?.pluginClassName?.takeIf { it.isNotBlank() }
                ?: discoverPluginClassName(jarForClassLoader, classLoader)
                ?: throw IllegalStateException("No pluginClassName in manifest.json and no @CloudstreamPlugin / Plugin class found in $absPath")

            val pluginClass = Class.forName(pluginClassName, true, classLoader)
            val ctor = pluginClass.getDeclaredConstructor()
            ctor.isAccessible = true
            val instance = ctor.newInstance()

            val pluginContext = Context(
                pluginFilesDir.toFile(),
                pluginCacheDir.toFile(),
                if (Files.isDirectory(assetsDir)) assetsDir.toFile() else null,
                classLoader,
                "com.lagradost.cloudstream3.plugin.$safeId"
            )

            APIHolder.currentPluginScope.set(id)
            try {
                if (instance is BasePlugin) {
                    instance.__filename = id
                }
                invokePluginLoad(pluginClass, instance, pluginContext)
            } finally {
                APIHolder.currentPluginScope.remove()
            }

            val providers = APIHolder.getProvidersForPlugin(id)
            val extractors = APIHolder.getExtractorsForPlugin(id)
            val defaultMainUrls = providers.associate { it.name to it.mainUrl }
            applyStoredPluginSettings(id, providers)

            val pluginName = cachedPluginName
                ?: manifest?.name?.takeIf { it.isNotBlank() }
                ?: providers.firstOrNull()?.name
                ?: id

            if (computedShaForFp != null) {
                try {
                    val tmpFp = pluginCacheDir.resolve(".fingerprint.tmp")
                    val content = listOf(fileFingerprint, computedShaForFp, pluginClassName, pluginName)
                        .joinToString("\n")
                    Files.writeString(tmpFp, content, Charsets.UTF_8)
                    try {
                        Files.move(tmpFp, fpFile, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
                    } catch (_: Throwable) {
                        Files.move(tmpFp, fpFile, StandardCopyOption.REPLACE_EXISTING)
                    }
                } catch (_: Throwable) {
                }
            }

            loadedPlugins[id] = LoadedPlugin(
                id = id,
                pluginName = pluginName,
                sourcePath = absPath,
                classLoader = classLoader,
                instance = instance,
                providers = providers,
                extractors = extractors,
                defaultMainUrls = defaultMainUrls
            )
            initialized = true

            return LoadPluginResultDto(
                pluginName = pluginName,
                providers = providers.map { it.toProviderInfo(id) },
                extractors = extractors.map { it.name.ifBlank { it::class.java.simpleName } }
            )
        } finally {
            if (!initialized) {
                APIHolder.unregisterPlugin(id)
                try {
                    classLoader.close()
                } catch (_: Throwable) {
                }
            }
        }
    }

    @Synchronized
    fun unloadPlugin(id: String): Boolean {
        val loaded = loadedPlugins.remove(id) ?: run {
            APIHolder.unregisterPlugin(id)
            return false
        }
        try {
            if (loaded.instance is BasePlugin) {
                loaded.instance.beforeUnload()
            }
        } catch (t: Throwable) {
            System.err.println("[Cs3Loader] Error in beforeUnload for '$id': ${t.message}")
        }
        APIHolder.unregisterPlugin(id)
        try {
            loaded.classLoader.close()
        } catch (t: Throwable) {
            System.err.println("[Cs3Loader] Error closing classloader for '$id': ${t.message}")
        }
        return true
    }

    @Synchronized
    fun unloadAll() {
        for (id in loadedPlugins.keys.toList()) {
            unloadPlugin(id)
        }
    }

    fun loadedCount(): Int = loadedPlugins.size

    fun listProviders(): List<ProviderInfoDto> {
        return APIHolder.allProviders.map { api ->
            api.toProviderInfo(api.sourcePlugin ?: "unknown")
        }
    }

    private fun pluginSettingsFile(pluginId: String): Path {
        val safeId = pluginId.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        val dir = dataDir.resolve("plugin_settings")
        Files.createDirectories(dir)
        return dir.resolve("$safeId.json")
    }

    private fun readStoredPluginSettings(pluginId: String): StoredPluginSettings {
        val file = pluginSettingsFile(pluginId)
        if (!Files.isRegularFile(file)) return StoredPluginSettings()
        return try {
            mapper.readValue(file.toFile(), StoredPluginSettings::class.java)
        } catch (_: Throwable) {
            StoredPluginSettings()
        }
    }

    private fun writeStoredPluginSettings(pluginId: String, settings: StoredPluginSettings) {
        val file = pluginSettingsFile(pluginId)
        mapper.writerWithDefaultPrettyPrinter().writeValue(file.toFile(), settings)
    }

    private fun applyStoredPluginSettings(pluginId: String, providers: List<MainAPI>) {
        val stored = readStoredPluginSettings(pluginId)
        for (api in providers) {
            val overrideUrl = stored.domainOverrides[api.name]?.trim()
            if (!overrideUrl.isNullOrEmpty()) {
                api.mainUrl = overrideUrl
            }
        }
        if (stored.entries.isNotEmpty()) {
            val prefs = CloudStreamApp.context?.getSharedPreferences(
                CloudStreamApp.PREF_NAME,
                Context.MODE_PRIVATE
            )
            val editor = prefs?.edit()
            for ((k, v) in stored.entries) {
                if (k.isNotBlank()) {
                    CloudStreamApp.setKey(k, v)
                    editor?.putString(k, v)
                }
            }
            editor?.apply()
        }
    }

    @Synchronized
    fun getPluginSettings(pluginId: String): PluginSettingsDto {
        val loaded = loadedPlugins[pluginId]
        val stored = readStoredPluginSettings(pluginId)
        val hasCustomSettings = (loaded?.instance as? BasePlugin)?.openSettings != null
        val providers = loaded?.providers?.map { api ->
            PluginProviderDomainDto(
                name = api.name,
                mainUrl = api.mainUrl,
                defaultMainUrl = loaded.defaultMainUrls[api.name] ?: api.mainUrl,
                lang = api.lang
            )
        } ?: emptyList()

        val entries = stored.entries.entries
            .sortedBy { it.key }
            .map { (k, v) -> PluginSettingEntryDto(key = k, value = v) }

        return PluginSettingsDto(
            pluginId = pluginId,
            hasCustomSettings = hasCustomSettings,
            providers = providers,
            entries = entries
        )
    }

    @Synchronized
    fun savePluginSettings(
        pluginId: String,
        domainOverrides: Map<String, String>,
        entries: Map<String, String>
    ): PluginSettingsDto {
        val loaded = loadedPlugins[pluginId]
        val normalizedDomains = mutableMapOf<String, String>()
        for ((apiName, rawUrl) in domainOverrides) {
            val trimmed = rawUrl.trim()
            if (trimmed.isNotEmpty()) {
                normalizedDomains[apiName] = trimmed
            }
        }
        val normalizedEntries = mutableMapOf<String, String>()
        for ((k, v) in entries) {
            val cleanKey = k.trim()
            if (cleanKey.isNotEmpty()) {
                normalizedEntries[cleanKey] = v
            }
        }

        val updated = StoredPluginSettings(
            domainOverrides = normalizedDomains,
            entries = normalizedEntries
        )
        writeStoredPluginSettings(pluginId, updated)

        if (loaded != null) {
            for (api in loaded.providers) {
                val nextUrl = normalizedDomains[api.name]
                api.mainUrl = nextUrl ?: (loaded.defaultMainUrls[api.name] ?: api.mainUrl)
            }
            applyStoredPluginSettings(pluginId, loaded.providers)
        }

        return getPluginSettings(pluginId)
    }

    private fun invokePluginLoad(pluginClass: Class<*>, instance: Any, context: Context) {
        val overridesLoadWithCtx = try {
            val m = pluginClass.getMethod("load", Context::class.java)
            m.declaringClass != BasePlugin::class.java && m.declaringClass != Plugin::class.java
        } catch (_: NoSuchMethodException) {
            false
        }
        val overridesLoadNoArg = try {
            val m = pluginClass.getMethod("load")
            m.declaringClass != BasePlugin::class.java && m.declaringClass != Plugin::class.java
        } catch (_: NoSuchMethodException) {
            false
        }

        when {
            overridesLoadWithCtx -> pluginClass.getMethod("load", Context::class.java).invoke(instance, context)
            overridesLoadNoArg -> pluginClass.getMethod("load").invoke(instance)
            instance is BasePlugin -> instance.load(context)
            else -> {
                val mCtx = pluginClass.methods.firstOrNull {
                    it.name == "load" && it.parameterCount == 1 && Context::class.java.isAssignableFrom(it.parameterTypes[0])
                }
                if (mCtx != null) {
                    mCtx.invoke(instance, context)
                } else {
                    pluginClass.methods.firstOrNull { it.name == "load" && it.parameterCount == 0 }?.invoke(instance)
                }
            }
        }
    }

    private fun discoverPluginClassName(jarPath: Path, classLoader: URLClassLoader): String? {
        val candidates = mutableListOf<String>()
        ZipFile(jarPath.toFile()).use { zip ->
            val entries = zip.entries()
            while (entries.hasMoreElements()) {
                val entry = entries.nextElement()
                if (!entry.isDirectory && entry.name.endsWith(".class") && !entry.name.contains('$')) {
                    candidates.add(entry.name.removeSuffix(".class").replace('/', '.'))
                }
            }
        }
        for (clsName in candidates) {
            try {
                val cls = Class.forName(clsName, false, classLoader)
                if (cls.isAnnotationPresent(CloudstreamPlugin::class.java) ||
                    Plugin::class.java.isAssignableFrom(cls) ||
                    BasePlugin::class.java.isAssignableFrom(cls)
                ) {
                    return clsName
                }
            } catch (_: Throwable) {
            }
        }
        return null
    }

    private fun translateDexToJar(dexByteArrays: List<ByteArray>, outputJar: Path) {
        val readers = dexByteArrays.map { DexFileReader(it) }
        val reader = if (readers.size == 1) readers[0] else MultiDexFileReader(readers)
        val tmpJar = outputJar.resolveSibling("${outputJar.fileName}.tmp-${System.nanoTime()}")

        val handler = object : DexExceptionHandler {
            override fun handleFileException(e: Exception) {
                System.err.println("[Dex2jar] File translation warning: ${e.message}")
            }

            override fun handleMethodTranslateException(
                method: Method,
                methodNode: DexMethodNode,
                mv: org.objectweb.asm.MethodVisitor,
                e: Exception
            ) {
                System.err.println("[Dex2jar] Method translation warning in $method: ${e.message}")
            }
        }

        try {
            Dex2jar.from(reader)
                .reUseReg(false)
                .topoLogicalSort()
                .computeFrames(true)
                .dontSanitizeNames(true)
                .withExceptionHandler(handler)
                .to(tmpJar)
            Files.move(tmpJar, outputJar, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        } catch (_: java.nio.file.AtomicMoveNotSupportedException) {
            Files.move(tmpJar, outputJar, StandardCopyOption.REPLACE_EXISTING)
        } finally {
            Files.deleteIfExists(tmpJar)
        }
    }

    private fun dexOrder(name: String): Int {
        if (name == "classes.dex") return 1
        return name.removePrefix("classes").removeSuffix(".dex").toIntOrNull() ?: Int.MAX_VALUE
    }

    private fun computeSha256(path: Path): String {
        val digest = MessageDigest.getInstance("SHA-256")
        Files.newInputStream(path).use { input ->
            val buf = ByteArray(8192)
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                digest.update(buf, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }
}
