package android.webkit;

import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;

/**
 * JVM-backed WebCrypto (crypto.subtle + crypto.getRandomValues) and TextEncoder/TextDecoder
 * polyfill for headless Rhino execution inside android.webkit.WebView.
 */
public final class WebViewCrypto {
    public static final WebViewCrypto INSTANCE = new WebViewCrypto();
    private static final SecureRandom RNG = new SecureRandom();

    private WebViewCrypto() {}

    public String randomBytesB64(int length) {
        if (length <= 0) return "";
        byte[] buf = new byte[Math.min(length, 65536)];
        RNG.nextBytes(buf);
        return Base64.getEncoder().encodeToString(buf);
    }

    public String utf8EncodeB64(String text) {
        if (text == null) return "";
        return Base64.getEncoder().encodeToString(text.getBytes(StandardCharsets.UTF_8));
    }

    public String utf8DecodeB64(String b64) {
        if (b64 == null || b64.isEmpty()) return "";
        return new String(Base64.getDecoder().decode(b64), StandardCharsets.UTF_8);
    }

    public String digestB64(String algorithm, String dataB64) throws Exception {
        String jca = mapDigestAlg(algorithm);
        byte[] data = decodeB64(dataB64);
        byte[] out = MessageDigest.getInstance(jca).digest(data);
        return Base64.getEncoder().encodeToString(out);
    }

    public String hmacSignB64(String hashAlg, String keyB64, String dataB64) throws Exception {
        String jca = mapHmacAlg(hashAlg);
        Mac mac = Mac.getInstance(jca);
        mac.init(new SecretKeySpec(decodeB64(keyB64), jca));
        byte[] sig = mac.doFinal(decodeB64(dataB64));
        return Base64.getEncoder().encodeToString(sig);
    }

    public boolean hmacVerifyB64(String hashAlg, String keyB64, String sigB64, String dataB64) throws Exception {
        String jca = mapHmacAlg(hashAlg);
        Mac mac = Mac.getInstance(jca);
        mac.init(new SecretKeySpec(decodeB64(keyB64), jca));
        byte[] expected = mac.doFinal(decodeB64(dataB64));
        byte[] actual = decodeB64(sigB64);
        return MessageDigest.isEqual(expected, actual);
    }

    public String aesCryptB64(
            String mode,
            boolean encrypt,
            String keyB64,
            String ivB64,
            String aadB64,
            int tagLengthBits,
            String dataB64
    ) throws Exception {
        SecretKeySpec keySpec = new SecretKeySpec(decodeB64(keyB64), "AES");
        byte[] iv = decodeB64(ivB64);
        byte[] input = decodeB64(dataB64);
        int opMode = encrypt ? Cipher.ENCRYPT_MODE : Cipher.DECRYPT_MODE;

        Cipher cipher;
        if ("AES-GCM".equalsIgnoreCase(mode)) {
            cipher = Cipher.getInstance("AES/GCM/NoPadding");
            int bits = tagLengthBits > 0 ? tagLengthBits : 128;
            cipher.init(opMode, keySpec, new GCMParameterSpec(bits, iv));
            if (aadB64 != null && !aadB64.isEmpty()) {
                cipher.updateAAD(decodeB64(aadB64));
            }
        } else {
            cipher = Cipher.getInstance("AES/CBC/PKCS5Padding");
            cipher.init(opMode, keySpec, new IvParameterSpec(iv));
        }
        return Base64.getEncoder().encodeToString(cipher.doFinal(input));
    }

    private static byte[] decodeB64(String b64) {
        return (b64 == null || b64.isEmpty()) ? new byte[0] : Base64.getDecoder().decode(b64);
    }

    private static String mapDigestAlg(String alg) {
        String u = alg == null ? "SHA-256" : alg.toUpperCase();
        if (u.contains("512")) return "SHA-512";
        if (u.contains("384")) return "SHA-384";
        if (u.contains("1") && !u.contains("256")) return "SHA-1";
        return "SHA-256";
    }

    private static String mapHmacAlg(String hashAlg) {
        return switch (mapDigestAlg(hashAlg)) {
            case "SHA-512" -> "HmacSHA512";
            case "SHA-384" -> "HmacSHA384";
            case "SHA-1" -> "HmacSHA1";
            default -> "HmacSHA256";
        };
    }

    public static final String POLYFILL_JS = """
            (function(global) {
              var __B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
              function __u8ToB64(u8) {
                var out = "", len = u8.length;
                for (var i = 0; i < len; i += 3) {
                  var a = u8[i] & 255;
                  var b = (i + 1 < len) ? (u8[i + 1] & 255) : 0;
                  var c = (i + 2 < len) ? (u8[i + 2] & 255) : 0;
                  out += __B64[a >> 2] + __B64[((a & 3) << 4) | (b >> 4)]
                       + (i + 1 < len ? __B64[((b & 15) << 2) | (c >> 6)] : "=")
                       + (i + 2 < len ? __B64[c & 63] : "=");
                }
                return out;
              }
              function __b64ToU8(b64) {
                var clean = String(b64 || "").replace(/[^A-Za-z0-9+/=]/g, "");
                var len = clean.length;
                var pad = clean.endsWith("==") ? 2 : (clean.endsWith("=") ? 1 : 0);
                var bytesLen = (len * 3 / 4) - pad;
                var u8 = new Uint8Array(bytesLen > 0 ? bytesLen : 0);
                var p = 0;
                for (var i = 0; i < len; i += 4) {
                  var e1 = __B64.indexOf(clean[i]);
                  var e2 = __B64.indexOf(clean[i + 1]);
                  var e3 = __B64.indexOf(clean[i + 2]);
                  var e4 = __B64.indexOf(clean[i + 3]);
                  if (p < u8.length) u8[p++] = (e1 << 2) | (e2 >> 4);
                  if (e3 >= 0 && e3 !== 64 && p < u8.length) u8[p++] = ((e2 & 15) << 4) | (e3 >> 2);
                  if (e4 >= 0 && e4 !== 64 && p < u8.length) u8[p++] = ((e3 & 3) << 6) | e4;
                }
                return u8;
              }
              function __toB64(data) {
                if (data == null) return "";
                if (data instanceof ArrayBuffer) return __u8ToB64(new Uint8Array(data));
                if (ArrayBuffer.isView(data)) return __u8ToB64(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
                return __u8ToB64(new Uint8Array(data));
              }
              if (typeof global.btoa !== "function") {
                global.btoa = function(s) {
                  var u8 = new Uint8Array(s.length);
                  for (var i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i) & 255;
                  return __u8ToB64(u8);
                };
              }
              if (typeof global.atob !== "function") {
                global.atob = function(b64) {
                  var u8 = __b64ToU8(b64);
                  var s = "";
                  for (var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
                  return s;
                };
              }
              if (typeof global.TextEncoder !== "function") {
                global.TextEncoder = function() {};
                global.TextEncoder.prototype.encode = function(str) {
                  return __b64ToU8(String(__csWebViewCrypto.utf8EncodeB64(String(str || ""))));
                };
              }
              if (typeof global.TextDecoder !== "function") {
                global.TextDecoder = function() {};
                global.TextDecoder.prototype.decode = function(buf) {
                  return String(__csWebViewCrypto.utf8DecodeB64(__toB64(buf)));
                };
              }
              function __resolveP(val) {
                if (typeof global.Promise === "function") return global.Promise.resolve(val);
                return {
                  then: function(fn) {
                    try { return __resolveP(fn ? fn(val) : val); }
                    catch (e) { return __rejectP(e); }
                  },
                  catch: function() { return this; }
                };
              }
              function __rejectP(err) {
                if (typeof global.Promise === "function") return global.Promise.reject(err);
                return {
                  then: function(_, onErr) {
                    if (onErr) return __resolveP(onErr(err));
                    return this;
                  },
                  catch: function(onErr) { return onErr ? __resolveP(onErr(err)) : this; }
                };
              }
              function __algName(alg) {
                return typeof alg === "string" ? alg : (alg && alg.name ? String(alg.name) : "SHA-256");
              }
              function __hashName(alg) {
                if (alg && alg.hash) return __algName(alg.hash);
                return __algName(alg);
              }
              global.crypto = global.crypto || {};
              global.crypto.getRandomValues = function(arr) {
                var u8 = __b64ToU8(String(__csWebViewCrypto.randomBytesB64(arr.length || 0)));
                for (var i = 0; i < arr.length && i < u8.length; i++) arr[i] = u8[i];
                return arr;
              };
              global.crypto.subtle = {
                digest: function(alg, data) {
                  try {
                    var b64 = String(__csWebViewCrypto.digestB64(__algName(alg), __toB64(data)));
                    return __resolveP(__b64ToU8(b64).buffer);
                  } catch (e) { return __rejectP(e); }
                },
                importKey: function(format, keyData, alg, extractable, usages) {
                  return __resolveP({
                    type: "secret",
                    extractable: !!extractable,
                    algorithm: typeof alg === "string" ? { name: alg } : alg,
                    usages: usages || [],
                    __keyB64: __toB64(keyData)
                  });
                },
                sign: function(alg, key, data) {
                  try {
                    var hash = __hashName(key.algorithm || alg);
                    var b64 = String(__csWebViewCrypto.hmacSignB64(hash, key.__keyB64, __toB64(data)));
                    return __resolveP(__b64ToU8(b64).buffer);
                  } catch (e) { return __rejectP(e); }
                },
                verify: function(alg, key, sig, data) {
                  try {
                    var hash = __hashName(key.algorithm || alg);
                    var ok = Boolean(__csWebViewCrypto.hmacVerifyB64(hash, key.__keyB64, __toB64(sig), __toB64(data)));
                    return __resolveP(ok);
                  } catch (e) { return __rejectP(e); }
                },
                encrypt: function(alg, key, data) {
                  try {
                    var mode = __algName(alg);
                    var ivB64 = __toB64(alg && alg.iv);
                    var aadB64 = (alg && alg.additionalData) ? __toB64(alg.additionalData) : "";
                    var tagBits = (alg && alg.tagLength) ? Number(alg.tagLength) : 128;
                    var b64 = String(__csWebViewCrypto.aesCryptB64(mode, true, key.__keyB64, ivB64, aadB64, tagBits, __toB64(data)));
                    return __resolveP(__b64ToU8(b64).buffer);
                  } catch (e) { return __rejectP(e); }
                },
                decrypt: function(alg, key, data) {
                  try {
                    var mode = __algName(alg);
                    var ivB64 = __toB64(alg && alg.iv);
                    var aadB64 = (alg && alg.additionalData) ? __toB64(alg.additionalData) : "";
                    var tagBits = (alg && alg.tagLength) ? Number(alg.tagLength) : 128;
                    var b64 = String(__csWebViewCrypto.aesCryptB64(mode, false, key.__keyB64, ivB64, aadB64, tagBits, __toB64(data)));
                    return __resolveP(__b64ToU8(b64).buffer);
                  } catch (e) { return __rejectP(e); }
                }
              };
            })(this);
            """;
}
