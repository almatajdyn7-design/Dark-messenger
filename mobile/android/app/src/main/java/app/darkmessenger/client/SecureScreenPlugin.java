package app.darkmessenger.client;

import android.view.Window;
import android.view.WindowManager;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Blocks screenshots and screen recording, and hides the window in the recent-apps list,
 * while a secret chat is open (FLAG_SECURE). The web client calls enable() on opening
 * a secret chat and disable() when it is closed.
 */
@CapacitorPlugin(name = "SecureScreen")
public class SecureScreenPlugin extends Plugin {

    private void set(final boolean on, final PluginCall call) {
        getActivity().runOnUiThread(() -> {
            Window w = getActivity().getWindow();
            if (on) w.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            else w.clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            call.resolve();
        });
    }

    @PluginMethod
    public void enable(PluginCall call) { set(true, call); }

    @PluginMethod
    public void disable(PluginCall call) { set(false, call); }
}
