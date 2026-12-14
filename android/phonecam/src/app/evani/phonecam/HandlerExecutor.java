/*
 * Evani.App phone camera server: runs camera callbacks on our camera thread.
 */
package app.evani.phonecam;

import android.os.Handler;

import java.util.concurrent.Executor;

final class HandlerExecutor implements Executor {
    private final Handler handler;

    HandlerExecutor(Handler handler) {
        this.handler = handler;
    }

    @Override
    public void execute(Runnable r) {
        if (!handler.post(r)) throw new IllegalStateException("camera thread gone");
    }
}
