package android.webkit;

import java.net.URI;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

public class CookieManager {
    private static final CookieManager INSTANCE = new CookieManager();
    private final Map<String, Map<String, String>> store = new ConcurrentHashMap<>();
    private volatile boolean acceptCookie = true;

    public static CookieManager getInstance() {
        return INSTANCE;
    }

    public void setAcceptCookie(boolean accept) {
        this.acceptCookie = accept;
    }

    public boolean acceptCookie() {
        return acceptCookie;
    }

    public void setAcceptThirdPartyCookies(WebView webview, boolean accept) {
    }

    public boolean acceptThirdPartyCookies(WebView webview) {
        return true;
    }

    public String getCookie(String url) {
        String host = hostOf(url);
        if (host == null) return "";
        Map<String, String> cookies = store.get(host);
        if (cookies == null || cookies.isEmpty()) return "";
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> e : cookies.entrySet()) {
            if (sb.length() > 0) sb.append("; ");
            sb.append(e.getKey()).append("=").append(e.getValue());
        }
        return sb.toString();
    }

    public void setCookie(String url, String value) {
        if (value == null || value.isBlank()) return;
        String host = hostOf(url);
        if (host == null) return;
        String pair = value.split(";", 2)[0].trim();
        int eq = pair.indexOf('=');
        if (eq <= 0) return;
        store.computeIfAbsent(host, k -> new ConcurrentHashMap<>())
                .put(pair.substring(0, eq).trim(), pair.substring(eq + 1).trim());
    }

    public void setCookie(String url, String value, ValueCallback<Boolean> callback) {
        setCookie(url, value);
        if (callback != null) callback.onReceiveValue(Boolean.TRUE);
    }

    public void removeAllCookies(ValueCallback<Boolean> callback) {
        store.clear();
        if (callback != null) callback.onReceiveValue(Boolean.TRUE);
    }

    public void removeSessionCookies(ValueCallback<Boolean> callback) {
        if (callback != null) callback.onReceiveValue(Boolean.TRUE);
    }

    public void flush() {
    }

    private static String hostOf(String url) {
        if (url == null || url.isBlank()) return null;
        try {
            URI u = new URI(url.trim());
            String h = u.getHost();
            return h != null ? h.toLowerCase() : null;
        } catch (Throwable t) {
            return null;
        }
    }
}
