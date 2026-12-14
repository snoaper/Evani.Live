/*
 * Evani.App phone camera server (android/phonecam/README.md).
 *
 * Adapted from scrcpy's server (Workarounds.java and FakeContext.java),
 * https://github.com/Genymobile/scrcpy
 * Copyright (C) 2018 Genymobile
 * Copyright (C) 2018-2026 Romain Vimont
 * Licensed under the Apache License, Version 2.0 (android/phonecam/LICENSE-scrcpy).
 * Changes: only the parts a camera needs (no content resolver, clipboard or audio
 * playback workarounds), merged into one file, renamed.
 */
package app.evani.phonecam;

import android.app.Application;
import android.app.Instrumentation;
import android.content.AttributionSource;
import android.content.Context;
import android.content.ContextWrapper;
import android.content.pm.ApplicationInfo;
import android.hardware.camera2.CameraManager;
import android.os.Build;
import android.os.Looper;
import android.os.Process;

import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.Method;

final class Workarounds {

    static final String PACKAGE_NAME = "com.android.shell";

    private static Class<?> activityThreadClass;
    private static Object activityThread;
    private static FakeContext context;
    private static CameraManager cameraManager;

    private Workarounds() {
    }

    /** Runs once, on the main thread, before anything touches a system service. */
    static void apply() throws Exception {
        if (Looper.getMainLooper() == null) {
            Looper.prepareMainLooper();
        }
        activityThreadClass = Class.forName("android.app.ActivityThread");
        Constructor<?> ctor = activityThreadClass.getDeclaredConstructor();
        ctor.setAccessible(true);
        activityThread = ctor.newInstance();
        Field current = activityThreadClass.getDeclaredField("sCurrentActivityThread");
        current.setAccessible(true);
        current.set(null, activityThread);
        Field system = activityThreadClass.getDeclaredField("mSystemThread");
        system.setAccessible(true);
        system.setBoolean(activityThread, true);

        if (Build.VERSION.SDK_INT >= 31) {
            // Some Samsung builds read the configuration through ActivityThread.
            try {
                Class<?> ccClass = Class.forName("android.app.ConfigurationController");
                Class<?> internal = Class.forName("android.app.ActivityThreadInternal");
                Constructor<?> cc = ccClass.getDeclaredConstructor(internal);
                cc.setAccessible(true);
                Object controller = cc.newInstance(activityThread);
                Field f = activityThreadClass.getDeclaredField("mConfigurationController");
                f.setAccessible(true);
                f.set(activityThread, controller);
            } catch (Throwable ignored) {
                // a workaround: failing is not an error
            }
        }
        try {
            Class<?> bindClass = Class.forName("android.app.ActivityThread$AppBindData");
            Constructor<?> bc = bindClass.getDeclaredConstructor();
            bc.setAccessible(true);
            Object bind = bc.newInstance();
            ApplicationInfo info = new ApplicationInfo();
            info.packageName = PACKAGE_NAME;
            Field appInfo = bindClass.getDeclaredField("appInfo");
            appInfo.setAccessible(true);
            appInfo.set(bind, info);
            Field bound = activityThreadClass.getDeclaredField("mBoundApplication");
            bound.setAccessible(true);
            bound.set(activityThread, bind);
        } catch (Throwable ignored) {
            // a workaround: failing is not an error
        }
        context = new FakeContext(systemContext());
        try {
            Application app = Instrumentation.newApplication(Application.class, context);
            Field f = activityThreadClass.getDeclaredField("mInitialApplication");
            f.setAccessible(true);
            f.set(activityThread, app);
        } catch (Throwable ignored) {
            // a workaround: failing is not an error
        }
    }

    private static Context systemContext() throws Exception {
        Method m = activityThreadClass.getDeclaredMethod("getSystemContext");
        return (Context) m.invoke(activityThread);
    }

    static Context context() {
        return context;
    }

    static CameraManager cameraManager() throws Exception {
        if (cameraManager == null) {
            Constructor<CameraManager> ctor = CameraManager.class.getDeclaredConstructor(Context.class);
            ctor.setAccessible(true);
            cameraManager = ctor.newInstance(context);
        }
        return cameraManager;
    }

    /** A context that says it is the shell (the user adb runs as). */
    static final class FakeContext extends ContextWrapper {
        FakeContext(Context base) {
            super(base);
        }

        @Override
        public String getPackageName() {
            return PACKAGE_NAME;
        }

        @Override
        public String getOpPackageName() {
            return PACKAGE_NAME;
        }

        @Override
        public AttributionSource getAttributionSource() {
            AttributionSource.Builder b = new AttributionSource.Builder(Process.SHELL_UID);
            b.setPackageName(PACKAGE_NAME);
            return b.build();
        }

        @SuppressWarnings("unused")
        public int getDeviceId() {
            return 0;
        }

        @Override
        public Context getApplicationContext() {
            return this;
        }

        @Override
        public Context createPackageContext(String packageName, int flags) {
            return this;
        }

        // CameraManager asks the activity manager about our tasks (its rotation override);
        // that service must carry this context, not the system one ("package=android").
        @Override
        public Object getSystemService(String name) {
            Object service = super.getSystemService(name);
            if (service != null && Context.ACTIVITY_SERVICE.equals(name)) {
                try {
                    Field f = service.getClass().getDeclaredField("mContext");
                    f.setAccessible(true);
                    f.set(service, this);
                } catch (ReflectiveOperationException ignored) {
                    // a workaround: failing is not an error
                }
            }
            return service;
        }
    }
}
