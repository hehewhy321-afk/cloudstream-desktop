package android.webkit;

import android.content.Context;
import android.view.View;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import org.mozilla.javascript.ScriptableObject;

import java.lang.reflect.Method;
import java.util.Collections;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Headless desktop shim for android.webkit.WebView.
 *
 * Ensures .cs3 plugins that probe WebView (e.g. AniChan, AnimeWorldIndia, Anidap) never crash
 * with NoClassDefFoundError and never hang indefinitely waiting on onPageFinished/JS callbacks.
 */
public class WebView extends View {
    private static final ExecutorService IO_EXEC = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "android-webview-shim");
        t.setDaemon(true);
        return t;
    });

    private static final OkHttpClient HTTP = new OkHttpClient.Builder()
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(6, TimeUnit.SECONDS)
            .followRedirects(true)
            .build();

    private static final Pattern BRIDGE_CALL_RE = Pattern.compile(
            "([A-Za-z_][A-Za-z0-9_]*)\\s*\\.\\s*([A-Za-z_][A-Za-z0-9_]*)\\s*\\(\\s*(?:[\"']([^\"']+)[\"']|([A-Za-z_][A-Za-z0-9_]*))"
    );

    private static final Pattern JS_STR_VAR_RE = Pattern.compile(
            "(?:const|let|var)\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*=\\s*[\"']([^\"']+)[\"']"
    );

    private final WebSettings settings = new WebSettings();
    private final Map<String, Object> jsInterfaces = new ConcurrentHashMap<>();
    private volatile WebViewClient webViewClient = new WebViewClient();
    private volatile WebChromeClient webChromeClient = new WebChromeClient();
    private volatile String currentUrl = "";
    private volatile String title = "";

    public WebView(Context context) {
        super(context);
    }

    public WebSettings getSettings() {
        return settings;
    }

    public void setWebViewClient(WebViewClient client) {
        this.webViewClient = client != null ? client : new WebViewClient();
    }

    public WebViewClient getWebViewClient() {
        return webViewClient;
    }

    public void setWebChromeClient(WebChromeClient client) {
        this.webChromeClient = client != null ? client : new WebChromeClient();
    }

    public void addJavascriptInterface(Object obj, String name) {
        if (obj != null && name != null && !name.isBlank()) {
            jsInterfaces.put(name, obj);
        }
    }

    public void removeJavascriptInterface(String name) {
        if (name != null) jsInterfaces.remove(name);
    }

    public String getUrl() {
        return currentUrl;
    }

    public String getTitle() {
        return title;
    }

    public void loadUrl(String url) {
        loadUrl(url, Collections.emptyMap());
    }

    public void loadUrl(String url, Map<String, String> additionalHttpHeaders) {
        if (url == null || url.isBlank()) return;
        this.currentUrl = url;
        IO_EXEC.execute(() -> {
            WebViewClient client = this.webViewClient;
            try {
                client.onPageStarted(this, url, null);
                Request.Builder rb = new Request.Builder()
                        .url(url)
                        .header("User-Agent", settings.getUserAgentString());
                if (additionalHttpHeaders != null) {
                    for (Map.Entry<String, String> e : additionalHttpHeaders.entrySet()) {
                        if (e.getKey() != null && e.getValue() != null) {
                            rb.header(e.getKey(), e.getValue());
                        }
                    }
                }
                String existingCookie = CookieManager.getInstance().getCookie(url);
                if (existingCookie != null && !existingCookie.isBlank()) {
                    rb.header("Cookie", existingCookie);
                }
                try (Response resp = HTTP.newCall(rb.build()).execute()) {
                    for (String sc : resp.headers("Set-Cookie")) {
                        CookieManager.getInstance().setCookie(url, sc);
                    }
                }
            } catch (Throwable ignored) {
                // Always finish page lifecycle so coroutine waiters never deadlock
            } finally {
                try {
                    client.onPageFinished(this, url);
                } catch (Throwable ignored) {
                }
            }
        });
    }

    public void loadDataWithBaseURL(String baseUrl, String data, String mimeType, String encoding, String historyUrl) {
        this.currentUrl = baseUrl != null ? baseUrl : "";
        IO_EXEC.execute(() -> {
            try {
                webViewClient.onPageStarted(this, currentUrl, null);
                webViewClient.onPageFinished(this, currentUrl);
            } catch (Throwable ignored) {
            }
        });
    }

    public void evaluateJavascript(String script, ValueCallback<String> resultCallback) {
        IO_EXEC.execute(() -> {
            String value = "null";
            boolean executed = false;
            if (script != null && !script.isBlank()) {
                org.mozilla.javascript.Context rhino = null;
                try {
                    rhino = org.mozilla.javascript.Context.enter();
                    rhino.setOptimizationLevel(-1);
                    rhino.setLanguageVersion(org.mozilla.javascript.Context.VERSION_ES6);
                    ScriptableObject scope = rhino.initStandardObjects();
                    ScriptableObject.putProperty(scope, "__csWebViewCrypto",
                            org.mozilla.javascript.Context.javaToJS(WebViewCrypto.INSTANCE, scope));
                    rhino.evaluateString(scope, WebViewCrypto.POLYFILL_JS, "webview-crypto-polyfill", 1, null);
                    for (Map.Entry<String, Object> e : jsInterfaces.entrySet()) {
                        ScriptableObject.putProperty(scope, e.getKey(),
                                org.mozilla.javascript.Context.javaToJS(e.getValue(), scope));
                    }
                    Object res = rhino.evaluateString(scope, script, "webview-shim", 1, null);
                    value = res == null ? "null" : org.mozilla.javascript.Context.toString(res);
                    executed = true;
                } catch (Throwable ignored) {
                    executed = false;
                } finally {
                    if (rhino != null) {
                        try {
                            org.mozilla.javascript.Context.exit();
                        } catch (Throwable ignored) {
                        }
                    }
                }
            }

            if (resultCallback != null) {
                try {
                    resultCallback.onReceiveValue(value);
                } catch (Throwable ignored) {
                }
            }

            // If modern async/fetch JS couldn't run in Rhino, fail fast on any bound @JavascriptInterface
            // callback so plugins like AniChanWebView resolve immediately instead of timing out for 20-60s.
            if (!executed && script != null && !jsInterfaces.isEmpty()) {
                notifyBridgesFastFail(script);
            }
        });
    }

    private void notifyBridgesFastFail(String script) {
        Map<String, String> vars = new ConcurrentHashMap<>();
        Matcher vm = JS_STR_VAR_RE.matcher(script);
        while (vm.find()) {
            vars.put(vm.group(1), vm.group(2));
        }

        Matcher m = BRIDGE_CALL_RE.matcher(script);
        while (m.find()) {
            String objName = m.group(1);
            String methodName = m.group(2);
            String literalArg = m.group(3);
            String varArg = m.group(4);
            String reqId = literalArg != null ? literalArg : (varArg != null ? vars.getOrDefault(varArg, varArg) : "");
            Object target = jsInterfaces.get(objName);
            if (target == null) continue;
            for (Method method : target.getClass().getMethods()) {
                if (!method.getName().equals(methodName)) continue;
                try {
                    Class<?>[] params = method.getParameterTypes();
                    if (params.length == 2 && params[0] == String.class && params[1] == String.class) {
                        method.setAccessible(true);
                        method.invoke(target, reqId, "{\"servers\":[]}");
                        return;
                    }
                    if (params.length == 1 && params[0] == String.class) {
                        method.setAccessible(true);
                        method.invoke(target, "{\"servers\":[]}");
                        return;
                    }
                } catch (Throwable ignored) {
                }
            }
        }
    }

    public void stopLoading() {}
    public void reload() { if (!currentUrl.isBlank()) loadUrl(currentUrl); }
    public void clearCache(boolean includeDiskFiles) {}
    public void clearHistory() {}
    public void onPause() {}
    public void onResume() {}
    public void destroy() { jsInterfaces.clear(); }
}
