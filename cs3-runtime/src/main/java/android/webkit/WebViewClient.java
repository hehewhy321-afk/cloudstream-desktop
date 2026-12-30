package android.webkit;

import android.net.Uri;

public class WebViewClient {
    public void onPageStarted(WebView view, String url, Object favicon) {
    }

    public void onPageFinished(WebView view, String url) {
    }

    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        return null;
    }

    public WebResourceResponse shouldInterceptRequest(WebView view, String url) {
        return null;
    }

    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        return false;
    }

    public boolean shouldOverrideUrlLoading(WebView view, String url) {
        return false;
    }

    public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
    }

    public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
    }

    public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
    }

    public void onReceivedSslError(WebView view, SslErrorHandler handler, Object error) {
        if (handler != null) handler.proceed();
    }

    public boolean onRenderProcessGone(WebView view, Object detail) {
        return true;
    }
}
