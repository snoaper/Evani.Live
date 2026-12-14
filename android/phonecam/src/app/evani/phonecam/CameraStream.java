/*
 * Evani.App phone camera server: the camera stream (android/phonecam/README.md).
 *
 * The pipeline follows scrcpy's camera mode (CameraCapture.java and SurfaceEncoder.java),
 * https://github.com/Genymobile/scrcpy
 * Copyright (C) 2018 Genymobile
 * Copyright (C) 2018-2026 Romain Vimont
 * Licensed under the Apache License, Version 2.0 (android/phonecam/LICENSE-scrcpy).
 * Adapted: the encoder settings (real-time priority, low latency, limited colour range,
 * repeat the last frame) and the Camera2 session with TEMPLATE_RECORD and a fixed frame
 * rate are scrcpy's; the socket protocol, the controls and the rest are Evani.App's own.
 *
 * The phone does the work: Camera2 renders straight into the hardware encoder's input
 * surface, and only the compressed packets leave the phone, over a local socket that
 * adb forwards to the PC through the USB cable.
 *
 * Phone to PC: "EVCM", version 1, codec (0 H.264, 1 H.265), width, height, fps (u32 each);
 * then each packet: u64 (pts in µs | bit 63 config | bit 62 key frame), u32 length, data.
 * PC to phone: one JSON object per line: {"zoom":2.0} {"ev":1} {"af":"auto"|"continuous"|"locked"}
 * {"torch":true} {"stab":true} {"awb":1} {"keyframe":true} {"stop":true}.
 */
package app.evani.phonecam;

import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CameraMetadata;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.OutputConfiguration;
import android.hardware.camera2.params.SessionConfiguration;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Range;
import android.view.Surface;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.util.Collections;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

final class CameraStream {

    private final Map<String, String> a;
    private final String cameraId;
    private final String physicalId;
    private final int width;
    private final int height;
    private final int fps;
    private final boolean hevc;
    private final int bitrate;

    private volatile boolean stopped;
    private HandlerThread thread;
    private Handler handler;
    private CameraDevice camera;
    private CameraCaptureSession session;
    private CaptureRequest.Builder request;
    private MediaCodec codec;
    private Surface surface;
    private CameraCharacteristics chars;

    CameraStream(Map<String, String> args) {
        a = args;
        cameraId = args.get("camera") == null ? "0" : args.get("camera");
        String p = args.get("physical");
        physicalId = p == null || p.isEmpty() ? null : p;
        width = Main.num(args, "width", 1920);
        height = Main.num(args, "height", 1080);
        fps = Main.num(args, "fps", 30);
        hevc = "h265".equals(args.get("codec"));
        bitrate = Main.num(args, "kbps", 10000) * 1000;
    }

    void run() throws Exception {
        String name = a.get("socket");
        if (name == null || !name.matches("[A-Za-z0-9_]{1,60}")) throw new IllegalArgumentException("socket=<name> is needed");
        LocalServerSocket server = new LocalServerSocket(name);
        System.out.println("EVANI_READY " + name);
        System.out.flush();
        LocalSocket client;
        try {
            client = server.accept();
        } finally {
            server.close();
        }
        OutputStream out = client.getOutputStream();
        thread = new HandlerThread("camera");
        thread.start();
        handler = new Handler(thread.getLooper());
        try {
            startEncoder();
            openCamera();
            startSession();
            writeHeader(out);
            Thread controls = new Thread(() -> readControls(client));
            controls.setDaemon(true);
            controls.start();
            System.out.println("EVANI_STREAMING " + width + "x" + height + "@" + fps);
            System.out.flush();
            drain(out);
        } finally {
            stopped = true;
            close();
            try {
                client.close();
            } catch (IOException ignored) {
                // closing
            }
        }
    }

    private void startEncoder() throws IOException {
        String mime = hevc ? MediaFormat.MIMETYPE_VIDEO_HEVC : MediaFormat.MIMETYPE_VIDEO_AVC;
        MediaFormat f = new MediaFormat();
        f.setString(MediaFormat.KEY_MIME, mime);
        f.setInteger(MediaFormat.KEY_WIDTH, width);
        f.setInteger(MediaFormat.KEY_HEIGHT, height);
        f.setInteger(MediaFormat.KEY_BIT_RATE, bitrate);
        f.setInteger(MediaFormat.KEY_FRAME_RATE, fps);
        f.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
        f.setInteger(MediaFormat.KEY_COLOR_RANGE, MediaFormat.COLOR_RANGE_LIMITED);
        f.setInteger(MediaFormat.KEY_COLOR_STANDARD, MediaFormat.COLOR_STANDARD_BT709);
        f.setInteger(MediaFormat.KEY_COLOR_TRANSFER, MediaFormat.COLOR_TRANSFER_SDR_VIDEO);
        f.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2); // the stream wants a key frame every 2 s
        f.setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 100_000);
        f.setInteger(MediaFormat.KEY_PRIORITY, 0);
        f.setInteger(MediaFormat.KEY_LATENCY, 1);
        f.setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR);
        f.setFloat("max-fps-to-encoder", fps);
        codec = MediaCodec.createEncoderByType(mime);
        codec.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
        surface = codec.createInputSurface();
        codec.start();
    }

    private void openCamera() throws Exception {
        CameraManager cm = Workarounds.cameraManager();
        chars = cm.getCameraCharacteristics(cameraId);
        final AtomicReference<CameraDevice> dev = new AtomicReference<>();
        final AtomicReference<String> err = new AtomicReference<>();
        final CountDownLatch done = new CountDownLatch(1);
        cm.openCamera(cameraId, new CameraDevice.StateCallback() {
            @Override
            public void onOpened(CameraDevice c) {
                dev.set(c);
                done.countDown();
            }

            @Override
            public void onDisconnected(CameraDevice c) {
                err.set("The camera was taken by another app.");
                c.close();
                stopped = true;
                done.countDown();
            }

            @Override
            public void onError(CameraDevice c, int error) {
                err.set(error == ERROR_CAMERA_DISABLED ? "The phone's camera is turned off in its privacy settings." : error == ERROR_CAMERA_IN_USE || error == ERROR_MAX_CAMERAS_IN_USE ? "Another app on the phone is using the camera." : "The camera stopped (error " + error + ").");
                c.close();
                stopped = true;
                done.countDown();
            }
        }, handler);
        if (!done.await(8, TimeUnit.SECONDS) || dev.get() == null) throw new IOException(err.get() == null ? "The camera didn't open." : err.get());
        camera = dev.get();
    }

    private void startSession() throws Exception {
        OutputConfiguration out = new OutputConfiguration(surface);
        if (physicalId != null) out.setPhysicalCameraId(physicalId);
        final CountDownLatch done = new CountDownLatch(1);
        final AtomicReference<CameraCaptureSession> s = new AtomicReference<>();
        SessionConfiguration sc = new SessionConfiguration(SessionConfiguration.SESSION_REGULAR, Collections.singletonList(out), new HandlerExecutor(handler),
                new CameraCaptureSession.StateCallback() {
                    @Override
                    public void onConfigured(CameraCaptureSession session) {
                        s.set(session);
                        done.countDown();
                    }

                    @Override
                    public void onConfigureFailed(CameraCaptureSession session) {
                        done.countDown();
                    }
                });
        camera.createCaptureSession(sc);
        if (!done.await(8, TimeUnit.SECONDS) || s.get() == null) throw new IOException("The camera refused " + width + "x" + height + " at " + fps + " fps.");
        session = s.get();
        request = camera.createCaptureRequest(CameraDevice.TEMPLATE_RECORD);
        request.addTarget(surface);
        request.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, new Range<>(fps, fps));
        request.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_VIDEO);
        if (a.containsKey("zoom")) setZoom(Double.parseDouble(a.get("zoom")));
        if ("1".equals(a.get("stab"))) setStab(true);
        if (a.containsKey("ev")) request.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, Integer.parseInt(a.get("ev")));
        if ("1".equals(a.get("torch"))) request.set(CaptureRequest.FLASH_MODE, CameraMetadata.FLASH_MODE_TORCH);
        apply();
    }

    private void apply() throws Exception {
        if (session != null && request != null) session.setRepeatingRequest(request.build(), null, handler);
    }

    private void setZoom(double z) {
        Range<Float> r = chars.get(CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE);
        if (r == null) return;
        float v = (float) Math.max(r.getLower(), Math.min(r.getUpper(), z));
        request.set(CaptureRequest.CONTROL_ZOOM_RATIO, v);
    }

    private void setStab(boolean on) {
        int[] modes = chars.get(CameraCharacteristics.CONTROL_AVAILABLE_VIDEO_STABILIZATION_MODES);
        boolean has = false;
        if (modes != null) for (int m : modes) if (m == CameraMetadata.CONTROL_VIDEO_STABILIZATION_MODE_ON) has = true;
        if (has) request.set(CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE, on ? CameraMetadata.CONTROL_VIDEO_STABILIZATION_MODE_ON : CameraMetadata.CONTROL_VIDEO_STABILIZATION_MODE_OFF);
        int[] ois = chars.get(CameraCharacteristics.LENS_INFO_AVAILABLE_OPTICAL_STABILIZATION);
        boolean hasOis = false;
        if (ois != null) for (int m : ois) if (m == CameraMetadata.LENS_OPTICAL_STABILIZATION_MODE_ON) hasOis = true;
        if (hasOis) request.set(CaptureRequest.LENS_OPTICAL_STABILIZATION_MODE, on ? CameraMetadata.LENS_OPTICAL_STABILIZATION_MODE_ON : CameraMetadata.LENS_OPTICAL_STABILIZATION_MODE_OFF);
    }

    private void readControls(LocalSocket client) {
        try {
            BufferedReader in = new BufferedReader(new InputStreamReader(client.getInputStream(), "UTF-8"));
            String line;
            while (!stopped && (line = in.readLine()) != null) {
                if (line.length() > 2000) continue;
                final JSONObject o;
                try {
                    o = new JSONObject(line);
                } catch (Exception e) {
                    continue;
                }
                if (o.optBoolean("stop")) {
                    stopped = true;
                    break;
                }
                handler.post(() -> control(o));
            }
        } catch (IOException ignored) {
            // the PC went away
        }
        stopped = true;
    }

    private void control(JSONObject o) {
        try {
            if (o.has("zoom")) setZoom(o.getDouble("zoom"));
            if (o.has("ev")) request.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, o.getInt("ev"));
            if (o.has("torch")) request.set(CaptureRequest.FLASH_MODE, o.getBoolean("torch") ? CameraMetadata.FLASH_MODE_TORCH : CameraMetadata.FLASH_MODE_OFF);
            if (o.has("stab")) setStab(o.getBoolean("stab"));
            if (o.has("awb")) request.set(CaptureRequest.CONTROL_AWB_MODE, o.getInt("awb"));
            if (o.has("af")) {
                String af = o.getString("af");
                if ("locked".equals(af)) {
                    request.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_AUTO);
                    request.set(CaptureRequest.CONTROL_AF_TRIGGER, CameraMetadata.CONTROL_AF_TRIGGER_START);
                    session.capture(request.build(), null, handler);
                    request.set(CaptureRequest.CONTROL_AF_TRIGGER, CameraMetadata.CONTROL_AF_TRIGGER_IDLE);
                } else {
                    request.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_VIDEO);
                }
            }
            if (o.optBoolean("keyframe")) {
                Bundle b = new Bundle();
                b.putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0);
                codec.setParameters(b);
            }
            apply();
        } catch (Throwable t) {
            System.out.println("EVANI_WARN " + t.getMessage());
            System.out.flush();
        }
    }

    private void writeHeader(OutputStream out) throws IOException {
        ByteBuffer b = ByteBuffer.allocate(4 + 4 + 12);
        b.put(new byte[]{'E', 'V', 'C', 'M'});
        b.put((byte) 1);
        b.put((byte) (hevc ? 1 : 0));
        b.put((byte) 0);
        b.put((byte) 0);
        b.putInt(width);
        b.putInt(height);
        b.putInt(fps);
        out.write(b.array());
        out.flush();
    }

    private void drain(OutputStream out) throws IOException {
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        ByteBuffer head = ByteBuffer.allocate(12);
        byte[] chunk = new byte[256 * 1024];
        while (!stopped) {
            int i = codec.dequeueOutputBuffer(info, 100_000);
            if (i < 0) continue;
            try {
                if (info.size > 0) {
                    ByteBuffer data = codec.getOutputBuffer(i);
                    data.position(info.offset);
                    data.limit(info.offset + info.size);
                    long pts = (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0 ? 0 : Math.max(0, info.presentationTimeUs);
                    if ((info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) pts |= 1L << 63;
                    if ((info.flags & MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0) pts |= 1L << 62;
                    head.clear();
                    head.putLong(pts);
                    head.putInt(info.size);
                    out.write(head.array());
                    if (chunk.length < info.size) chunk = new byte[info.size];
                    data.get(chunk, 0, info.size);
                    out.write(chunk, 0, info.size);
                    out.flush();
                }
            } finally {
                codec.releaseOutputBuffer(i, false);
            }
            if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break;
        }
    }

    private void close() {
        try {
            if (session != null) session.close();
        } catch (Throwable ignored) {
            // closing
        }
        try {
            if (camera != null) camera.close();
        } catch (Throwable ignored) {
            // closing
        }
        try {
            if (codec != null) {
                codec.stop();
                codec.release();
            }
        } catch (Throwable ignored) {
            // closing
        }
        if (surface != null) surface.release();
        if (thread != null) thread.quitSafely();
    }
}
