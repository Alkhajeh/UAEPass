package ae.uaepass.reactnative;

import com.facebook.react.BaseReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.module.model.ReactModuleInfo;
import com.facebook.react.module.model.ReactModuleInfoProvider;
import java.util.HashMap;
import java.util.Map;

public class UaePassPackage extends BaseReactPackage {
    @Override public NativeModule getModule(String name, ReactApplicationContext context) {
        switch (name) {
            case UaePassMobile.NAME: return new UaePassMobile(context);
            case UaePassHandoffAndroid.NAME: return new UaePassHandoffAndroid(context);
            default: return null;
        }
    }

    @Override public ReactModuleInfoProvider getReactModuleInfoProvider() {
        return () -> {
            Map<String, ReactModuleInfo> modules = new HashMap<>();
            modules.put(UaePassMobile.NAME, new ReactModuleInfo(UaePassMobile.NAME,
                    UaePassMobile.class.getName(), false, false, false, true));
            modules.put(UaePassHandoffAndroid.NAME, new ReactModuleInfo(UaePassHandoffAndroid.NAME,
                    UaePassHandoffAndroid.class.getName(), false, false, false, true));
            return modules;
        };
    }
}
