/*
 * Evani.App phone camera server: the capability probe (android/phonecam/README.md).
 * Our own code. It asks the phone what each camera can really do (the Android Camera2
 * documentation's queries) and, with test=1, opens each camera for a moment at Full HD to
 * count the frames it really delivers, so the PC offers only what works.
 * Prints one line: EVANI_MANIFEST {json}
 */
package app.evani.phonecam;

import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraExtensionCharacteristics;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CameraMetadata;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.DynamicRangeProfiles;
import android.hardware.camera2.params.OutputConfiguration;
import android.hardware.camera2.params.SessionConfiguration;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Range;
import android.util.Size;
import android.util.SizeF;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Collections;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

final class Probe {

    private Probe() {
    }

    static JSONObject run(boolean test) throws Exception {
        CameraManager cm = Workarounds.cameraManager();
        JSONObject out = new JSONObject();
        out.put("version", 1);
        out.put("model", Build.MODEL);
        out.put("maker", Build.MANUFACTURER);
        out.put("android", Build.VERSION.RELEASE);
        out.put("sdk", Build.VERSION.SDK_INT);
        JSONArray cams = new JSONArray();
        HandlerThread thread = new HandlerThread("probe");
        thread.start();
        Handler handler = new Handler(thread.getLooper());
        try {
            for (String id : cm.getCameraIdList()) {
                JSONObject cam;
                try {
                    cam = camera(cm, id);
                } catch (Throwable t) {
                    cam = new JSONObject();
                    cam.put("id", id);
                    cam.put("error", String.valueOf(t.getMessage()));
                    if ("1".equals(System.getenv("EVANI_DEBUG"))) {
                        StringBuilder sb = new StringBuilder();
                        for (StackTraceElement e : t.getStackTrace()) sb.append(e.toString()).append(" | ");
                        cam.put("stack", sb.toString());
                    }
                    cams.put(cam);
                    continue;
                }
                if (test) {
                    JSONObject tested = new JSONObject();
                    int[] rates = {30, 60};
                    for (int fps : rates) {
                        if (!advertises(cam, fps)) continue;
                        tested.put(String.valueOf(fps), measure(cm, id, fps, handler));
                    }
                    cam.put("measured", tested);
                }
                cams.put(cam);
            }
        } finally {
            thread.quitSafely();
        }
        out.put("cameras", cams);
        out.put("encoders", encoders());
        return out;
    }

    private static boolean advertises(JSONObject cam, int fps) throws Exception {
        JSONArray ranges = cam.optJSONArray("aeFpsRanges");
        if (ranges == null) return false;
        for (int i = 0; i < ranges.length(); i++) {
            if (ranges.getJSONArray(i).getInt(1) >= fps) return true;
        }
        return false;
    }

    private static JSONArray ints(int[] a) {
        JSONArray j = new JSONArray();
        if (a != null) for (int v : a) j.put(v);
        return j;
    }

    private static JSONObject camera(CameraManager cm, String id) throws Exception {
        CameraCharacteristics c = cm.getCameraCharacteristics(id);
        JSONObject o = new JSONObject();
        o.put("id", id);
        Integer facing = c.get(CameraCharacteristics.LENS_FACING);
        o.put("facing", facing == null ? "unknown" : facing == CameraMetadata.LENS_FACING_BACK ? "back" : facing == CameraMetadata.LENS_FACING_FRONT ? "front" : "external");
        Integer level = c.get(CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL);
        o.put("level", level == null ? -1 : level);
        int[] caps = c.get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES);
        boolean logical = false;
        if (caps != null) for (int cap : caps) if (cap == CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_LOGICAL_MULTI_CAMERA) logical = true;
        o.put("logical", logical);
        JSONArray phys = new JSONArray();
        if (Build.VERSION.SDK_INT >= 28) {
            Set<String> ids = c.getPhysicalCameraIds();
            for (String p : ids) {
                JSONObject po = new JSONObject();
                po.put("id", p);
                try {
                    lens(cm.getCameraCharacteristics(p), po);
                } catch (Throwable t) {
                    po.put("error", String.valueOf(t.getMessage()));
                }
                phys.put(po);
            }
        }
        o.put("physical", phys);
        lens(c, o);
        Integer orientation = c.get(CameraCharacteristics.SENSOR_ORIENTATION);
        o.put("sensorOrientation", orientation == null ? 0 : orientation);

        StreamConfigurationMap map = c.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
        JSONArray sizes = new JSONArray();
        if (map != null) {
            Size[] s = map.getOutputSizes(MediaCodec.class);
            if (s != null) for (Size z : s) {
                if (z.getWidth() > 4096 || z.getHeight() > 4096) continue;
                JSONObject so = new JSONObject();
                so.put("w", z.getWidth());
                so.put("h", z.getHeight());
                long minNs = map.getOutputMinFrameDuration(MediaCodec.class, z);
                so.put("maxFps", minNs > 0 ? Math.round(1e9 / minNs) : 0);
                sizes.put(so);
            }
            JSONArray hs = new JSONArray();
            Size[] hsz = map.getHighSpeedVideoSizes();
            if (hsz != null) for (Size z : hsz) {
                JSONObject so = new JSONObject();
                so.put("w", z.getWidth());
                so.put("h", z.getHeight());
                JSONArray rr = new JSONArray();
                for (Range<Integer> r : map.getHighSpeedVideoFpsRangesFor(z)) rr.put(new JSONArray().put(r.getLower()).put(r.getUpper()));
                so.put("fps", rr);
                hs.put(so);
            }
            o.put("highSpeed", hs);
        }
        o.put("videoSizes", sizes);
        JSONArray fr = new JSONArray();
        Range<Integer>[] ranges = c.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES);
        if (ranges != null) for (Range<Integer> r : ranges) fr.put(new JSONArray().put(r.getLower()).put(r.getUpper()));
        o.put("aeFpsRanges", fr);
        if (Build.VERSION.SDK_INT >= 30) {
            Range<Float> zr = c.get(CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE);
            if (zr != null) o.put("zoom", new JSONArray().put((double) zr.getLower()).put((double) zr.getUpper()));
        }
        Float maxDigital = c.get(CameraCharacteristics.SCALER_AVAILABLE_MAX_DIGITAL_ZOOM);
        if (maxDigital != null) o.put("maxDigitalZoom", (double) maxDigital);
        o.put("afModes", ints(c.get(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES)));
        o.put("awbModes", ints(c.get(CameraCharacteristics.CONTROL_AWB_AVAILABLE_MODES)));
        o.put("aeModes", ints(c.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_MODES)));
        o.put("videoStabilization", ints(c.get(CameraCharacteristics.CONTROL_AVAILABLE_VIDEO_STABILIZATION_MODES)));
        o.put("ois", ints(c.get(CameraCharacteristics.LENS_INFO_AVAILABLE_OPTICAL_STABILIZATION)));
        Range<Integer> ae = c.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_RANGE);
        if (ae != null) o.put("evRange", new JSONArray().put(ae.getLower()).put(ae.getUpper()));
        android.util.Rational step = c.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_STEP);
        if (step != null) o.put("evStep", step.doubleValue());
        Range<Integer> iso = c.get(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE);
        if (iso != null) o.put("isoRange", new JSONArray().put(iso.getLower()).put(iso.getUpper()));
        Range<Long> exp = c.get(CameraCharacteristics.SENSOR_INFO_EXPOSURE_TIME_RANGE);
        if (exp != null) o.put("exposureNs", new JSONArray().put(exp.getLower()).put(exp.getUpper()));
        Float minFocus = c.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE);
        o.put("manualFocus", minFocus != null && minFocus > 0);
        Boolean flash = c.get(CameraCharacteristics.FLASH_INFO_AVAILABLE);
        o.put("torch", flash != null && flash);
        if (Build.VERSION.SDK_INT >= 33) {
            JSONArray dr = new JSONArray();
            DynamicRangeProfiles p = c.get(CameraCharacteristics.REQUEST_AVAILABLE_DYNAMIC_RANGE_PROFILES);
            if (p != null) for (Long v : p.getSupportedProfiles()) dr.put(dynamicName(v));
            o.put("dynamicRange", dr);
        }
        if (Build.VERSION.SDK_INT >= 31) {
            JSONArray ex = new JSONArray();
            try {
                CameraExtensionCharacteristics e = cm.getCameraExtensionCharacteristics(id);
                for (Integer v : e.getSupportedExtensions()) ex.put(extensionName(v));
            } catch (Throwable ignored) {
                // no extensions
            }
            o.put("extensions", ex);
        }
        return o;
    }

    // Focal length and the sensor's size, so the PC can name the lens (ultra-wide, wide, telephoto)
    // by its 35 mm equivalent.
    private static void lens(CameraCharacteristics c, JSONObject o) throws Exception {
        float[] focal = c.get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS);
        JSONArray f = new JSONArray();
        if (focal != null) for (float v : focal) f.put((double) v);
        o.put("focalMm", f);
        SizeF sensor = c.get(CameraCharacteristics.SENSOR_INFO_PHYSICAL_SIZE);
        if (sensor != null) o.put("sensorMm", new JSONArray().put((double) sensor.getWidth()).put((double) sensor.getHeight()));
        Rect active = c.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE);
        if (active != null) o.put("activePx", new JSONArray().put(active.width()).put(active.height()));
    }

    private static String dynamicName(long v) {
        if (v == DynamicRangeProfiles.STANDARD) return "SDR";
        if (v == DynamicRangeProfiles.HLG10) return "HLG10";
        if (v == DynamicRangeProfiles.HDR10) return "HDR10";
        if (v == DynamicRangeProfiles.HDR10_PLUS) return "HDR10+";
        return "other:" + v;
    }

    private static String extensionName(int v) {
        switch (v) {
            case CameraExtensionCharacteristics.EXTENSION_AUTOMATIC: return "auto";
            case CameraExtensionCharacteristics.EXTENSION_BOKEH: return "bokeh";
            case CameraExtensionCharacteristics.EXTENSION_HDR: return "hdr";
            case CameraExtensionCharacteristics.EXTENSION_NIGHT: return "night";
            case 1: return "faceRetouch";
            default: return "other:" + v;
        }
    }

    // Opens the camera for a moment at Full HD with a fixed frame rate and counts the frames.
    private static JSONObject measure(CameraManager cm, String id, int fps, Handler handler) throws Exception {
        JSONObject r = new JSONObject();
        final AtomicReference<CameraDevice> dev = new AtomicReference<>();
        final AtomicReference<String> err = new AtomicReference<>();
        final CountDownLatch opened = new CountDownLatch(1);
        cm.openCamera(id, new CameraDevice.StateCallback() {
            @Override
            public void onOpened(CameraDevice camera) {
                dev.set(camera);
                opened.countDown();
            }

            @Override
            public void onDisconnected(CameraDevice camera) {
                err.set("disconnected");
                camera.close();
                opened.countDown();
            }

            @Override
            public void onError(CameraDevice camera, int error) {
                err.set("error " + error);
                camera.close();
                opened.countDown();
            }
        }, handler);
        if (!opened.await(5, TimeUnit.SECONDS) || dev.get() == null) {
            r.put("ok", false);
            r.put("why", err.get() == null ? "timeout opening" : err.get());
            return r;
        }
        CameraDevice camera = dev.get();
        ImageReader reader = ImageReader.newInstance(1920, 1080, ImageFormat.YUV_420_888, 4);
        final AtomicInteger frames = new AtomicInteger();
        final long[] first = {0};
        final long[] last = {0};
        reader.setOnImageAvailableListener(ir -> {
            Image img = ir.acquireLatestImage();
            if (img == null) return;
            long t = img.getTimestamp();
            img.close();
            if (first[0] == 0) first[0] = t;
            last[0] = t;
            frames.incrementAndGet();
        }, handler);
        final CountDownLatch configured = new CountDownLatch(1);
        final AtomicReference<CameraCaptureSession> session = new AtomicReference<>();
        SessionConfiguration sc = new SessionConfiguration(SessionConfiguration.SESSION_REGULAR,
                Collections.singletonList(new OutputConfiguration(reader.getSurface())), new HandlerExecutor(handler),
                new CameraCaptureSession.StateCallback() {
                    @Override
                    public void onConfigured(CameraCaptureSession s) {
                        session.set(s);
                        configured.countDown();
                    }

                    @Override
                    public void onConfigureFailed(CameraCaptureSession s) {
                        err.set("session refused");
                        configured.countDown();
                    }
                });
        try {
            camera.createCaptureSession(sc);
            if (!configured.await(5, TimeUnit.SECONDS) || session.get() == null) {
                r.put("ok", false);
                r.put("why", err.get() == null ? "timeout configuring" : err.get());
                return r;
            }
            CaptureRequest.Builder b = camera.createCaptureRequest(CameraDevice.TEMPLATE_RECORD);
            b.addTarget(reader.getSurface());
            b.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, new Range<>(fps, fps));
            session.get().setRepeatingRequest(b.build(), null, handler);
            Thread.sleep(600); // let auto-exposure settle
            frames.set(0);
            first[0] = 0;
            Thread.sleep(1500);
            session.get().stopRepeating();
            int n = frames.get();
            double secs = (last[0] - first[0]) / 1e9;
            double got = n > 1 && secs > 0 ? (n - 1) / secs : 0;
            r.put("ok", got > 0);
            r.put("fps", Math.round(got * 10) / 10.0);
        } catch (Throwable t) {
            r.put("ok", false);
            r.put("why", String.valueOf(t.getMessage()));
        } finally {
            try {
                if (session.get() != null) session.get().close();
            } catch (Throwable ignored) {
                // closing
            }
            camera.close();
            reader.close();
        }
        return r;
    }

    private static JSONArray encoders() throws Exception {
        JSONArray out = new JSONArray();
        MediaCodecList list = new MediaCodecList(MediaCodecList.REGULAR_CODECS);
        for (MediaCodecInfo info : list.getCodecInfos()) {
            if (!info.isEncoder()) continue;
            for (String type : info.getSupportedTypes()) {
                if (!type.equalsIgnoreCase("video/avc") && !type.equalsIgnoreCase("video/hevc")) continue;
                MediaCodecInfo.VideoCapabilities v = info.getCapabilitiesForType(type).getVideoCapabilities();
                if (v == null) continue;
                JSONObject e = new JSONObject();
                e.put("name", info.getName());
                e.put("codec", type.equalsIgnoreCase("video/avc") ? "h264" : "h265");
                e.put("hardware", Build.VERSION.SDK_INT >= 29 ? info.isHardwareAccelerated() : !info.getName().startsWith("OMX.google") && !info.getName().startsWith("c2.android"));
                e.put("fhd30", v.areSizeAndRateSupported(1920, 1080, 30));
                e.put("fhd60", v.areSizeAndRateSupported(1920, 1080, 60));
                e.put("uhd30", v.areSizeAndRateSupported(3840, 2160, 30));
                Range<Integer> br = v.getBitrateRange();
                e.put("maxKbps", br.getUpper() / 1000);
                out.put(e);
            }
        }
        return out;
    }
}
