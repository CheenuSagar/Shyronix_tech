package in.vinxa.live;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.WindowManager;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;

public class ScreenShareService extends Service {
    public static final String ACTION_START = "in.vinxa.live.action.START_SCREEN_SHARE";
    public static final String ACTION_STOP = "in.vinxa.live.action.STOP_SCREEN_SHARE";
    public static final String EXTRA_RESULT_CODE = "resultCode";
    public static final String EXTRA_RESULT_DATA = "resultData";

    private static final String CHANNEL_ID = "vinxa_screen_share";
    private static final int NOTIF_ID = 1042;
    private static final long MIN_FRAME_INTERVAL_MS = 90L;

    public interface FrameListener {
        void onStarted();
        void onFrame(String dataUrl, int width, int height);
        void onStopped();
    }

    private static volatile FrameListener frameListener;

    public static void setListener(@Nullable FrameListener listener) {
        frameListener = listener;
    }

    private MediaProjection mediaProjection;
    private MediaProjection.Callback projectionCallback;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;
    private HandlerThread captureThread;
    private Handler captureHandler;
    private long lastFrameSentAt = 0L;
    private int captureWidth = 540;
    private int captureHeight = 960;
    private volatile boolean stopping = false;

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        if (intent == null || ACTION_STOP.equals(intent.getAction())) {
            stopCaptureInternal();
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_START.equals(intent.getAction())) {
            ensureNotificationChannel();
            Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setContentTitle("VINXA LIVE")
                .setContentText("Sharing your screen in live meeting")
                .setSmallIcon(getApplicationInfo().icon)
                .setOngoing(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build();

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
            } else {
                startForeground(NOTIF_ID, notification);
            }

            int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0);
            Intent resultData = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                ? intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent.class)
                : intent.getParcelableExtra(EXTRA_RESULT_DATA);

            if (resultData == null) {
                stopCaptureInternal();
                stopSelf();
                return START_NOT_STICKY;
            }

            startCaptureInternal(resultCode, resultData);
        }

        return START_NOT_STICKY;
    }

    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null && manager.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "VINXA Screen Share",
                    NotificationManager.IMPORTANCE_LOW
                );
                manager.createNotificationChannel(channel);
            }
        }
    }

    private void startCaptureInternal(int resultCode, Intent resultData) {
        stopCaptureInternal();
        stopping = false;

        MediaProjectionManager mgr = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (mgr == null) {
            stopSelf();
            return;
        }

        mediaProjection = mgr.getMediaProjection(resultCode, resultData);
        if (mediaProjection == null) {
            stopSelf();
            return;
        }

        DisplayMetrics metrics = getResources().getDisplayMetrics();
        WindowManager wm = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
        if (wm != null && wm.getDefaultDisplay() != null) {
            wm.getDefaultDisplay().getRealMetrics(metrics);
        }

        int srcW = Math.max(2, metrics.widthPixels);
        int srcH = Math.max(2, metrics.heightPixels);
        double scale = Math.min(1.0, 720.0 / Math.max(srcW, srcH));
        captureWidth = Math.max(2, ((int) (srcW * scale)) & ~1);
        captureHeight = Math.max(2, ((int) (srcH * scale)) & ~1);
        int densityDpi = Math.max(120, metrics.densityDpi);

        captureThread = new HandlerThread("VinxaScreenCapture");
        captureThread.start();
        captureHandler = new Handler(captureThread.getLooper());

        projectionCallback = new MediaProjection.Callback() {
            @Override
            public void onStop() {
                if (!stopping) {
                    stopCaptureInternal();
                    stopSelf();
                }
            }
        };
        mediaProjection.registerCallback(projectionCallback, captureHandler);

        imageReader = ImageReader.newInstance(captureWidth, captureHeight, PixelFormat.RGBA_8888, 2);
        imageReader.setOnImageAvailableListener(reader -> {
            if (stopping) return;
            long now = System.currentTimeMillis();
            Image image = null;
            try {
                image = reader.acquireLatestImage();
                if (image == null) return;
                if (now - lastFrameSentAt < MIN_FRAME_INTERVAL_MS) {
                    return;
                }
                lastFrameSentAt = now;

                Image.Plane[] planes = image.getPlanes();
                if (planes.length == 0) return;

                ByteBuffer buffer = planes[0].getBuffer();
                int pixelStride = planes[0].getPixelStride();
                int rowStride = planes[0].getRowStride();
                int rowPadding = rowStride - pixelStride * captureWidth;

                int bitmapWidth = captureWidth + Math.max(0, rowPadding / Math.max(1, pixelStride));
                Bitmap raw = Bitmap.createBitmap(bitmapWidth, captureHeight, Bitmap.Config.ARGB_8888);
                raw.copyPixelsFromBuffer(buffer);
                Bitmap cropped = rowPadding > 0
                    ? Bitmap.createBitmap(raw, 0, 0, captureWidth, captureHeight)
                    : raw;

                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                cropped.compress(Bitmap.CompressFormat.JPEG, 60, baos);
                if (cropped != raw) {
                    cropped.recycle();
                }
                raw.recycle();

                String b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
                FrameListener listener = frameListener;
                if (listener != null) {
                    listener.onFrame("data:image/jpeg;base64," + b64, captureWidth, captureHeight);
                }
            } catch (Throwable ignored) {
                // Ignore transient buffer errors while rotating or closing
            } finally {
                if (image != null) {
                    image.close();
                }
            }
        }, captureHandler);

        virtualDisplay = mediaProjection.createVirtualDisplay(
            "VINXA-ScreenShare",
            captureWidth,
            captureHeight,
            densityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            imageReader.getSurface(),
            null,
            captureHandler
        );

        FrameListener listener = frameListener;
        if (listener != null) {
            listener.onStarted();
        }
    }

    private void stopCaptureInternal() {
        stopping = true;
        if (virtualDisplay != null) {
            virtualDisplay.release();
            virtualDisplay = null;
        }
        if (imageReader != null) {
            imageReader.setOnImageAvailableListener(null, null);
            imageReader.close();
            imageReader = null;
        }
        if (mediaProjection != null) {
            if (projectionCallback != null) {
                try {
                    mediaProjection.unregisterCallback(projectionCallback);
                } catch (Throwable ignored) {
                }
                projectionCallback = null;
            }
            try {
                mediaProjection.stop();
            } catch (Throwable ignored) {
            }
            mediaProjection = null;
        }
        if (captureThread != null) {
            captureThread.quitSafely();
            captureThread = null;
            captureHandler = null;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        FrameListener listener = frameListener;
        if (listener != null) {
            listener.onStopped();
        }
    }

    @Override
    public void onDestroy() {
        stopCaptureInternal();
        super.onDestroy();
    }
}
