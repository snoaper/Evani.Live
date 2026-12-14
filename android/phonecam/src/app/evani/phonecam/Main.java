/*
 * Evani.App phone camera server (android/phonecam/README.md): a small program the PC copies
 * to the phone over USB and runs as the adb shell user (the way scrcpy runs its server), so no
 * app is installed. It ends when the PC disconnects or the USB cable is pulled.
 *
 *   probe [test=1]          print the cameras' real capabilities as one EVANI_MANIFEST line
 *   camera socket=<name> camera=<id> [physical=<id>] width= height= fps= codec=h264|h265 kbps=
 *          [zoom=] [stab=1] [ev=] [torch=1]
 *   mic socket=<name>       the phone's microphone, raw float samples
 */
package app.evani.phonecam;

import java.util.HashMap;
import java.util.Map;

public final class Main {

    private Main() {
    }

    static int num(Map<String, String> a, String key, int fallback) {
        try {
            return a.containsKey(key) ? Integer.parseInt(a.get(key)) : fallback;
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    public static void main(String... args) {
        int code = 0;
        try {
            if (args.length == 0) throw new IllegalArgumentException("probe, camera or mic");
            Map<String, String> a = new HashMap<>();
            for (int i = 1; i < args.length; i++) {
                int eq = args[i].indexOf('=');
                if (eq > 0) a.put(args[i].substring(0, eq), args[i].substring(eq + 1));
            }
            Workarounds.apply();
            if ("probe".equals(args[0])) {
                System.out.println("EVANI_MANIFEST " + Probe.run("1".equals(a.get("test"))).toString());
            } else if ("camera".equals(args[0])) {
                new CameraStream(a).run();
            } else if ("mic".equals(args[0])) {
                new MicStream(a).run();
            } else {
                throw new IllegalArgumentException("Unknown command " + args[0]);
            }
        } catch (Throwable t) {
            String m = t.getMessage();
            System.out.println("EVANI_ERROR " + (m == null ? t.getClass().getSimpleName() : m.replace('\n', ' ')));
            t.printStackTrace();
            code = 1;
        }
        System.out.flush();
        // Camera and codec threads may linger: end the process outright.
        Runtime.getRuntime().halt(code);
    }
}
