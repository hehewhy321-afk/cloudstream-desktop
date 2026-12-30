package dev.cloudstream.desktop.runtime

import org.objectweb.asm.ClassReader
import org.objectweb.asm.ClassVisitor
import org.objectweb.asm.MethodVisitor
import org.objectweb.asm.Opcodes
import java.nio.file.Path
import java.util.concurrent.ConcurrentHashMap
import java.util.zip.ZipFile

/**
 * Lightweight ASM bytecode preflight scanner for translated `.cs3` JARs.
 *
 * Scans references to CloudStream/Android/Gson shim packages (`com/lagradost/`, `android/`,
 * `androidx/`, `com/google/gson/`) and logs any missing classes or methods to `stderr` so
 * unshimmed APIs are surfaced in Diagnostics before a runtime `NoClassDefFoundError` occurs.
 */
object CompatibilityScanner {
    private val SHIM_PREFIXES = listOf(
        "com/lagradost/",
        "android/",
        "androidx/",
        "com/google/gson/"
    )

    private val methodCache = ConcurrentHashMap<Class<*>, Set<String>>()

    fun scanJar(pluginId: String, jarPath: Path, classLoader: ClassLoader, maxWarnings: Int = 15): List<String> {
        val pluginClasses = HashSet<String>()
        val referencedClasses = LinkedHashSet<String>()
        val referencedMethods = LinkedHashSet<Pair<String, String>>()

        try {
            ZipFile(jarPath.toFile()).use { zip ->
                val entries = zip.entries()
                while (entries.hasMoreElements()) {
                    val entry = entries.nextElement()
                    if (entry.isDirectory || !entry.name.endsWith(".class")) continue
                    val internalName = entry.name.removeSuffix(".class")
                    pluginClasses.add(internalName)

                    val bytes = zip.getInputStream(entry).use { it.readBytes() }
                    val reader = ClassReader(bytes)
                    reader.accept(object : ClassVisitor(Opcodes.ASM9) {
                        override fun visit(
                            version: Int,
                            access: Int,
                            name: String?,
                            signature: String?,
                            superName: String?,
                            interfaces: Array<out String>?
                        ) {
                            if (superName != null && isTrackedShim(superName)) {
                                referencedClasses.add(superName)
                            }
                            interfaces?.forEach { iface ->
                                if (isTrackedShim(iface)) referencedClasses.add(iface)
                            }
                        }

                        override fun visitMethod(
                            access: Int,
                            name: String?,
                            descriptor: String?,
                            signature: String?,
                            exceptions: Array<out String>?
                        ): MethodVisitor {
                            return object : MethodVisitor(Opcodes.ASM9) {
                                override fun visitMethodInsn(
                                    opcode: Int,
                                    owner: String?,
                                    mName: String?,
                                    mDesc: String?,
                                    isInterface: Boolean
                                ) {
                                    if (owner != null && !owner.startsWith("[") && isTrackedShim(owner)) {
                                        referencedClasses.add(owner)
                                        if (mName != null && mName != "<init>" && mName != "<clinit>") {
                                            referencedMethods.add(owner to mName)
                                        }
                                    }
                                }

                                override fun visitFieldInsn(
                                    opcode: Int,
                                    owner: String?,
                                    fName: String?,
                                    fDesc: String?
                                ) {
                                    if (owner != null && !owner.startsWith("[") && isTrackedShim(owner)) {
                                        referencedClasses.add(owner)
                                    }
                                }

                                override fun visitTypeInsn(opcode: Int, type: String?) {
                                    if (type != null && !type.startsWith("[") && isTrackedShim(type)) {
                                        referencedClasses.add(type)
                                    }
                                }
                            }
                        }
                    }, ClassReader.SKIP_DEBUG or ClassReader.SKIP_FRAMES)
                }
            }
        } catch (t: Throwable) {
            System.err.println("[Cs3Compatibility] Failed scanning '$pluginId': ${t.message}")
            return emptyList()
        }

        val warnings = ArrayList<String>()
        val resolvedClasses = HashMap<String, Class<*>?>()

        for (internalName in referencedClasses) {
            if (internalName in pluginClasses) continue
            val binaryName = internalName.replace('/', '.')
            val cls = try {
                Class.forName(binaryName, false, classLoader)
            } catch (_: Throwable) {
                null
            }
            resolvedClasses[internalName] = cls
            if (cls == null) {
                warnings.add("Missing class: $binaryName")
                if (warnings.size >= maxWarnings) break
            }
        }

        if (warnings.size < maxWarnings) {
            for ((owner, methodName) in referencedMethods) {
                if (owner in pluginClasses) continue
                val cls = resolvedClasses[owner] ?: continue
                if (!hasMethodNamed(cls, methodName)) {
                    warnings.add("Missing method: ${owner.replace('/', '.')}.$methodName")
                    if (warnings.size >= maxWarnings) break
                }
            }
        }

        if (warnings.isNotEmpty()) {
            System.err.println("[Cs3Compatibility] Plugin '$pluginId' compatibility warnings (${warnings.size}): ${warnings.joinToString("; ")}")
        }
        return warnings
    }

    private fun isTrackedShim(internalName: String): Boolean {
        return SHIM_PREFIXES.any { internalName.startsWith(it) }
    }

    private fun hasMethodNamed(cls: Class<*>, methodName: String): Boolean {
        val names = methodCache.computeIfAbsent(cls) { target ->
            val set = HashSet<String>()
            var cur: Class<*>? = target
            while (cur != null) {
                try {
                    cur.declaredMethods.forEach { set.add(it.name) }
                } catch (_: Throwable) {
                }
                cur.interfaces.forEach { iface ->
                    try {
                        iface.methods.forEach { set.add(it.name) }
                    } catch (_: Throwable) {
                    }
                }
                cur = cur.superclass
            }
            try {
                target.methods.forEach { set.add(it.name) }
            } catch (_: Throwable) {
            }
            set
        }
        return methodName in names
    }
}
