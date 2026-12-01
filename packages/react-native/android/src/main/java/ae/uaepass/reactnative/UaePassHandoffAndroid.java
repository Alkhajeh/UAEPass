package ae.uaepass.reactnative;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;

import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.module.annotations.ReactModule;

@ReactModule(name = UaePassHandoffAndroid.NAME)
public final class UaePassHandoffAndroid extends NativeUaePassHandoffAndroidSpec {
    static final String NAME = "UaePassHandoffAndroid";
    private static final String PRODUCTION_PACKAGE = "ae.uaepass.mainapp";
    private static final String STAGING_PACKAGE = "ae.uaepass.mainapp.stg";

    UaePassHandoffAndroid(ReactApplicationContext context) {
        super(context);
    }

    @Override public String getName() {
        return NAME;
    }

    @Override public void isInstalled(boolean staging, Promise promise) {
        String packageName = staging ? STAGING_PACKAGE : PRODUCTION_PACKAGE;
        try {
            PackageManager packages = getReactApplicationContext().getPackageManager();
            promise.resolve(packages.getApplicationInfo(packageName, 0).enabled);
        } catch (PackageManager.NameNotFoundException | SecurityException error) {
            promise.resolve(false);
        }
    }

    @Override public void launch(String raw, Promise promise) {
        Uri url = Uri.parse(raw);
        String scheme = url.getScheme();
        Activity activity = getReactApplicationContext().getCurrentActivity();
        if (activity == null || !("uaepass".equals(scheme) || "uaepassstg".equals(scheme))) {
            promise.resolve(false);
            return;
        }
        String packageName = "uaepassstg".equals(scheme) ? STAGING_PACKAGE : PRODUCTION_PACKAGE;
        try {
            activity.startActivity(new Intent(Intent.ACTION_VIEW, url).setPackage(packageName));
            promise.resolve(true);
        } catch (ActivityNotFoundException | SecurityException error) {
            promise.resolve(false);
        }
    }
}
