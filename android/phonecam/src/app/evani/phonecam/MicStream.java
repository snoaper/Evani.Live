/*
 * Evani.App phone camera server: the phone's microphone (android/phonecam/README.md).
 * Our own code. Raw 48 kHz stereo 32-bit float samples (what the PC's stream reads as f32le)
 * over a local socket that adb forwards to the PC. No header: the PC knows the format.
 */
package app.evani.phonecam;

import android.annotation.SuppressLint;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.os.Build;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Map;

final class MicStream {

    static final int RATE = 48000;
    static final int CHANNELS = 2;

    private final Map<String, String> a;
    private volatile boolean stopped;

    MicStream(Map<String, String> args) {
        a = args;
    }

    @SuppressLint("MissingPermission")
    void run() throws Exception {
        String name = a.get("socket");
        if (name == null || !name.matches("[A-Za-z0-9_]{1,60}")) throw new IllegalArgumentException("socket=<name> is needed");
        AudioFormat fmt = new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_FLOAT).setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_IN_STEREO).build();
        int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_STEREO, AudioFormat.ENCODING_PCM_FLOAT);
        AudioRecord.Builder b = new AudioRecord.Builder().setAudioSource(MediaRecorder.AudioSource.CAMCORDER).setAudioFormat(fmt).setBufferSizeInBytes(Math.max(min, RATE * CHANNELS * 4 / 10));
        if (Build.VERSION.SDK_INT >= 31) b.setContext(Workarounds.context());
        AudioRecord rec = b.build();
        if (rec.getState() != AudioRecord.STATE_INITIALIZED) throw new IOException("The phone's microphone didn't start.");
        LocalServerSocket server = new LocalServerSocket(name);
        System.out.println("EVANI_READY " + name);
        System.out.flush();
        LocalSocket client;
        try {
            client = server.accept();
        } finally {
            server.close();
        }
        final InputStream in = client.getInputStream();
        Thread watch = new Thread(() -> {
            try {
                while (in.read() >= 0) {
                    // nothing comes from the PC; the end means it went away
                }
            } catch (IOException ignored) {
                // gone
            }
            stopped = true;
        });
        watch.setDaemon(true);
        watch.start();
        OutputStream out = client.getOutputStream();
        float[] samples = new float[RATE * CHANNELS / 50]; // 20 ms
        ByteBuffer bytes = ByteBuffer.allocate(samples.length * 4).order(ByteOrder.LITTLE_ENDIAN);
        rec.startRecording();
        System.out.println("EVANI_STREAMING mic " + RATE + "x" + CHANNELS);
        System.out.flush();
        try {
            while (!stopped) {
                int n = rec.read(samples, 0, samples.length, AudioRecord.READ_BLOCKING);
                if (n <= 0) {
                    if (n < 0) throw new IOException("The phone's microphone stopped (" + n + ").");
                    continue;
                }
                bytes.clear();
                bytes.asFloatBuffer().put(samples, 0, n);
                out.write(bytes.array(), 0, n * 4);
            }
        } finally {
            rec.stop();
            rec.release();
            try {
                client.close();
            } catch (IOException ignored) {
                // closing
            }
        }
    }
}
