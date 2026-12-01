package ae.uaepass.reactnative;

import android.app.ActivityManager;
import android.app.Application;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Process;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebView;

import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.UIManager;
import com.facebook.react.bridge.UiThreadUtil;
import com.facebook.react.uimanager.UIManagerHelper;

import java.io.DataInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/** Owns private PDF files until the corresponding React Native review unmounts. */
final class ReviewDownloads {
    private static final int MAX_PDF_BYTES = 32 * 1024 * 1024;
    private static final byte[] PDF_HEADER = {'%', 'P', 'D', 'F', '-'};
    private static final OkHttpClient HTTP = new OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .callTimeout(20, TimeUnit.SECONDS)
            .build();

    private static File processCache;
    private final ReactApplicationContext context;
    // Only the UI thread accesses the review map and each entry's completed file.
    private final Map<String, Review> reviews = new HashMap<>();

    private static final class Review {
        final Call call;
        final Promise promise;
        File file;

        Review(Call call, Promise promise) {
            this.call = call;
            this.promise = promise;
        }
    }

    ReviewDownloads(ReactApplicationContext context) {
        this.context = context;
        try {
            cache(context);
        } catch (IOException | SecurityException ignored) {
            // Auth can still run. A download retries cache initialization and reports its own failure.
        }
    }

    private static String processName(Context context) throws IOException {
        if (Build.VERSION.SDK_INT >= 28) return Application.getProcessName();
        ActivityManager manager = context.getSystemService(ActivityManager.class);
        List<ActivityManager.RunningAppProcessInfo> processes =
                manager == null ? null : manager.getRunningAppProcesses();
        if (processes != null) {
            for (ActivityManager.RunningAppProcessInfo process : processes) {
                if (process.pid == Process.myPid()) return process.processName;
            }
        }
        throw new IOException("Cannot identify the document cache");
    }

    // Each named Android process has its own directory. Prune it once per process lifetime,
    // before handing out any files, even if the host creates several React Native instances.
    private static synchronized File cache(Context context) throws IOException {
        if (processCache != null && processCache.isDirectory()) return processCache;
        File parent = new File(context.getCacheDir(), "uaepass-review");
        File dir = new File(parent, "process-" + Uri.encode(processName(context)));
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("Document cache unavailable");
        File[] stale = dir.listFiles((unused, name) -> name.startsWith("document-") && name.endsWith(".pdf"));
        if (stale == null) throw new IOException("Document cache unavailable");
        for (File file : stale) {
            if (!file.delete()) throw new IOException("Could not clear document cache");
        }
        processCache = dir;
        return dir;
    }

    private static WebView approvalBrowser(View view) {
        if (view instanceof WebView) return (WebView) view;
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) {
                WebView browser = approvalBrowser(group.getChildAt(i));
                if (browser != null) return browser;
            }
        }
        return null;
    }

    void start(String id, String document, String approval, int containerTag, Promise promise) {
        if (reviews.containsKey(id)) {
            reject(promise);
            return;
        }

        try {
            UIManager ui = UIManagerHelper.getUIManagerForReactTag(context, containerTag);
            WebView browser = ui == null ? null : approvalBrowser(ui.resolveView(containerTag));
            if (browser == null) {
                reject(promise);
                return;
            }
            Request.Builder request = new Request.Builder().url(document)
                    .header("Referer", approval)
                    .header("User-Agent", browser.getSettings().getUserAgentString())
                    .header("Accept", "application/pdf");
            String cookies = CookieManager.getInstance().getCookie(document);
            if (cookies != null) request.header("Cookie", cookies);
            Review review = new Review(HTTP.newCall(request.build()), promise);
            reviews.put(id, review);
            review.call.enqueue(new Callback() {
                @Override public void onFailure(Call call, IOException error) {
                    UiThreadUtil.runOnUiThread(() -> fail(id, review));
                }

                @Override public void onResponse(Call call, Response response) {
                    try (Response result = response) {
                        File file = save(result);
                        UiThreadUtil.runOnUiThread(() -> finish(id, review, file));
                    } catch (IOException | RuntimeException error) {
                        UiThreadUtil.runOnUiThread(() -> fail(id, review));
                    }
                }
            });
        } catch (RuntimeException error) {
            reviews.remove(id);
            reject(promise);
        }
    }

    private File save(Response response) throws IOException {
        ResponseBody body = response.body();
        MediaType type = body == null ? null : body.contentType();
        if (response.code() != 200 || type == null || !"application".equalsIgnoreCase(type.type()) ||
                !"pdf".equalsIgnoreCase(type.subtype()) || body.contentLength() > MAX_PDF_BYTES) {
            throw new IOException("Invalid PDF response");
        }

        File file = File.createTempFile("document-", ".pdf", cache(context));
        try (DataInputStream input = new DataInputStream(body.byteStream());
             OutputStream output = new FileOutputStream(file)) {
            byte[] header = new byte[PDF_HEADER.length];
            input.readFully(header);
            if (!Arrays.equals(header, PDF_HEADER)) throw new IOException("Invalid PDF header");
            output.write(header);
            byte[] buffer = new byte[16384];
            int total = header.length;
            int read;
            while ((read = input.read(buffer)) != -1) {
                if (read > MAX_PDF_BYTES - total) throw new IOException("PDF too large");
                output.write(buffer, 0, read);
                total += read;
            }
        } catch (IOException | RuntimeException error) {
            file.delete();
            throw error;
        }
        return file;
    }

    private void finish(String id, Review review, File file) {
        if (reviews.get(id) != review) {
            file.delete();
            return;
        }
        review.file = file;
        review.promise.resolve(Uri.fromFile(file).toString());
    }

    private void fail(String id, Review review) {
        if (reviews.get(id) != review) return;
        reviews.remove(id);
        reject(review.promise);
    }

    private static void reject(Promise promise) {
        promise.reject("review_failed", "The document could not be opened.");
    }

    void release(String id) {
        Review review = reviews.remove(id);
        if (review == null) return;
        if (review.file != null) {
            review.file.delete();
        } else {
            review.call.cancel();
            reject(review.promise);
        }
    }

    void releaseAll() {
        for (String id : new ArrayList<>(reviews.keySet())) release(id);
    }
}
