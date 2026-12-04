package in.vinxa.live;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import android.os.Handler;
import android.os.Looper;
import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "VinxaScreenShare")
public class VinxaScreenSharePlugin extends Plugin {
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    @PluginMethod
    public void startCapture(PluginCall call) {
        MediaProjectionManager mgr = (MediaProjectionManager) getContext().getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (mgr == null) {
            call.reject("MediaProjection is not available on this device");
            return;
        }
        try {
            Intent intent = mgr.createScreenCaptureIntent();
            startActivityForResult(call, intent, "handleCaptureResult");
        } catch (Exception ex) {
            call.reject("Unable to launch screen share prompt: " + ex.getMessage());
        }
    }

    @ActivityCallback
    private void handleCaptureResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("Screen share permission cancelled");
            return;
        }

        final PluginCall pendingCall = call;
        final boolean[] resolved = {false};

        ScreenShareService.setListener(new ScreenShareService.FrameListener() {
            @Override
            public void onStarted() {
                mainHandler.post(() -> {
                    if (!resolved[0]) {
                        resolved[0] = true;
                        JSObject ret = new JSObject();
                        ret.put("started", true);
                        pendingCall.resolve(ret);
                    }
                });
            }

            @Override
            public void onFrame(String dataUrl, int width, int height) {
                mainHandler.post(() -> {
                    JSObject payload = new JSObject();
                    payload.put("dataUrl", dataUrl);
                    payload.put("width", width);
                    payload.put("height", height);
                    notifyListeners("frame", payload);
                });
            }

            @Override
            public void onError(String message) {
                mainHandler.post(() -> {
                    if (!resolved[0]) {
                        resolved[0] = true;
                        pendingCall.reject(message != null ? message : "Screen share failed");
                    }
                });
            }

            @Override
            public void onStopped() {
                mainHandler.post(() -> {
                    if (!resolved[0]) {
                        resolved[0] = true;
                        pendingCall.reject("Screen capture stopped before starting");
                    }
                    notifyListeners("stopped", new JSObject());
                });
            }
        });

        try {
            Intent serviceIntent = new Intent(getContext(), ScreenShareService.class);
            serviceIntent.setAction(ScreenShareService.ACTION_START);
            serviceIntent.putExtra(ScreenShareService.EXTRA_RESULT_CODE, result.getResultCode());
            serviceIntent.putExtra(ScreenShareService.EXTRA_RESULT_DATA, result.getData());
            ContextCompat.startForegroundService(getContext(), serviceIntent);
        } catch (Exception ex) {
            ScreenShareService.setListener(null);
            if (!resolved[0]) {
                resolved[0] = true;
                pendingCall.reject("Unable to start screen share service: " + ex.getMessage());
            }
        }
    }

    @PluginMethod
    public void stopCapture(PluginCall call) {
        ScreenShareService.setListener(null);
        try {
            getContext().stopService(new Intent(getContext(), ScreenShareService.class));
        } catch (Exception ignored) {
        }
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        ScreenShareService.setListener(null);
        try {
            getContext().stopService(new Intent(getContext(), ScreenShareService.class));
        } catch (Exception ignored) {
        }
        super.handleOnDestroy();
    }
}
