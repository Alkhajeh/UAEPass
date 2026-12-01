package ae.uaepass.reactnative;

import android.util.Base64;

import java.security.SecureRandom;

import com.facebook.react.bridge.LifecycleEventListener;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.UiThreadUtil;
import com.facebook.react.module.annotations.ReactModule;

@ReactModule(name = UaePassMobile.NAME)
public final class UaePassMobile extends NativeUaePassMobileSpec implements LifecycleEventListener {
    static final String NAME = "UaePassMobile";
    private static final SecureRandom RANDOM = new SecureRandom();
    private final ReviewDownloads downloads;

    UaePassMobile(ReactApplicationContext context) {
        super(context);
        downloads = new ReviewDownloads(context);
        context.addLifecycleEventListener(this);
    }

    @Override public String getName() {
        return NAME;
    }

    @Override public String randomState() {
        byte[] state = new byte[32];
        RANDOM.nextBytes(state);
        return Base64.encodeToString(state, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
    }

    @Override public void downloadReview(String id, String document, String approval,
                                         double containerTag, Promise promise) {
        UiThreadUtil.runOnUiThread(() ->
                downloads.start(id, document, approval, (int) containerTag, promise));
    }

    @Override public void releaseReview(String id) {
        UiThreadUtil.runOnUiThread(() -> downloads.release(id));
    }

    @Override public void onHostDestroy() {
        downloads.releaseAll();
    }

    @Override public void onHostResume() {}

    @Override public void onHostPause() {}

    @Override public void invalidate() {
        getReactApplicationContext().removeLifecycleEventListener(this);
        UiThreadUtil.runOnUiThread(this::onHostDestroy);
        super.invalidate();
    }
}
