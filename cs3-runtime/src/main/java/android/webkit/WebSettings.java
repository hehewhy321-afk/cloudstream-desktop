package android.webkit;

import android.content.Context;

public class WebSettings {
    public static final int LOAD_DEFAULT = -1;
    public static final int LOAD_NO_CACHE = 2;
    public static final int MIXED_CONTENT_ALWAYS_ALLOW = 0;
    public static final int MIXED_CONTENT_NEVER_ALLOW = 1;
    public static final int MIXED_CONTENT_COMPATIBILITY_MODE = 2;

    private static final String DEFAULT_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

    private boolean javaScriptEnabled = true;
    private boolean domStorageEnabled = true;
    private boolean databaseEnabled = true;
    private boolean allowFileAccess = false;
    private boolean allowContentAccess = false;
    private boolean loadWithOverviewMode = true;
    private boolean useWideViewPort = true;
    private boolean mediaPlaybackRequiresUserGesture = false;
    private boolean loadsImagesAutomatically = false;
    private boolean blockNetworkImage = true;
    private int cacheMode = LOAD_DEFAULT;
    private int mixedContentMode = MIXED_CONTENT_ALWAYS_ALLOW;
    private String userAgentString = DEFAULT_UA;

    public static String getDefaultUserAgent(Context context) {
        return DEFAULT_UA;
    }

    public boolean getJavaScriptEnabled() { return javaScriptEnabled; }
    public void setJavaScriptEnabled(boolean flag) { this.javaScriptEnabled = flag; }

    public boolean getDomStorageEnabled() { return domStorageEnabled; }
    public void setDomStorageEnabled(boolean flag) { this.domStorageEnabled = flag; }

    public boolean getDatabaseEnabled() { return databaseEnabled; }
    public void setDatabaseEnabled(boolean flag) { this.databaseEnabled = flag; }

    public void setAllowFileAccess(boolean allow) { this.allowFileAccess = allow; }
    public boolean getAllowFileAccess() { return allowFileAccess; }

    public void setAllowContentAccess(boolean allow) { this.allowContentAccess = allow; }
    public boolean getAllowContentAccess() { return allowContentAccess; }

    public void setLoadWithOverviewMode(boolean overview) { this.loadWithOverviewMode = overview; }
    public void setUseWideViewPort(boolean use) { this.useWideViewPort = use; }

    public void setMediaPlaybackRequiresUserGesture(boolean require) {
        this.mediaPlaybackRequiresUserGesture = require;
    }

    public void setLoadsImagesAutomatically(boolean flag) { this.loadsImagesAutomatically = flag; }
    public void setBlockNetworkImage(boolean flag) { this.blockNetworkImage = flag; }

    public void setCacheMode(int mode) { this.cacheMode = mode; }
    public int getCacheMode() { return cacheMode; }

    public void setMixedContentMode(int mode) { this.mixedContentMode = mode; }
    public int getMixedContentMode() { return mixedContentMode; }

    public String getUserAgentString() { return userAgentString; }
    public void setUserAgentString(String ua) {
        if (ua != null && !ua.isBlank()) this.userAgentString = ua;
    }

    public void setJavaScriptCanOpenWindowsAutomatically(boolean flag) {}
    public void setSupportMultipleWindows(boolean support) {}
    public void setBuiltInZoomControls(boolean enabled) {}
    public void setDisplayZoomControls(boolean enabled) {}
    public void setSupportZoom(boolean support) {}
    public void setSafeBrowsingEnabled(boolean enabled) {}
}
