package in.vinxa.live;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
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
import android.view.Display;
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
    private static final long MIN_FRAME_INTERVAL_MS = 140L;

    public interface FrameListener {
        void onStarted();
        void onFrame(String dataUrl, int width, int height);
        void onError(String message);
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
            stopCaptureInternal(true);
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_START.equals(intent.getAction())) {
            try {
                ensureNotificationChannel();
                Intent launchIntent = new Intent(this, MainActivity.class);
                launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                PendingIntent pendingIntent = PendingIntent.getActivity(
                    this,
                    1,
                    launchIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                );

                Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
                    .setContentTitle("VINXA LIVE")
                    .setContentText("Sharing your screen in live meeting")
                    .setSmallIcon(R.drawable.ic_stat_vinxa)
                    .setOngoing(true)
                    .setContentIntent(pendingIntent)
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
                    notifyError("Missing screen share authorization data.");
                    stopCaptureInternal(true);
                    stopSelf();
                    return START_NOT_STICKY;
                }

                startCaptureInternal(resultCode, resultData);
            } catch (Throwable t) {
                notifyError("Unable to start screen share: " + t.getMessage());
                stopCaptureInternal(true);
                stopSelf();
            }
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
        // Clean up any previous projection resources WITHOUT stopping foreground state!
        releaseProjectionResources();
        stopping = false;

        MediaProjectionManager mgr = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (mgr == null) {
            notifyError("MediaProjection service unavailable.");
            stopCaptureInternal(true);
            stopSelf();
            return;
        }

        mediaProjection = mgr.getMediaProjection(resultCode, resultData);
        if (mediaProjection == null) {
            notifyError("Screen capture permission was rejected by the system.");
            stopCaptureInternal(true);
            stopSelf();
            return;
        }

        DisplayMetrics metrics = new DisplayMetrics();
        DisplayManager dm = (DisplayManager) getSystemService(Context.DISPLAY_SERVICE);
        Display display = dm != null ? dm.getDisplay(Display.DEFAULT_DISPLAY) : null;
        if (display != null) {
            display.getRealMetrics(metrics);
        } else {
            metrics.setTo(getResources().getDisplayMetrics());
        }

        int srcW = Math.max(2, metrics.widthPixels);
        int srcH = Math.max(2, metrics.heightPixels);
        double scale = Math.min(1.0, 540.0 / Math.max(srcW, srcH));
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
                    stopCaptureInternal(true);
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
            Bitmap frameBitmap = null;
            try {
                image = reader.acquireLatestImage();
                if (image == null) return;
                if (now - lastFrameSentAt < MIN_FRAME_INTERVAL_MS) {
                    return;
                }
                lastFrameSentAt = now;

                Image.Plane[] planes = image.getPlanes();
                if (planes == null || planes.length == 0) return;

                ByteBuffer buffer = planes[0].getBuffer();
                if (buffer == null) return;

                int pixelStride = Math.max(1, planes[0].getPixelStride());
                int rowStride = planes[0].getRowStride();
                int tightRowBytes = captureWidth * pixelStride;

                frameBitmap = Bitmap.createBitmap(captureWidth, captureHeight, Bitmap.Config.ARGB_8888);
                if (rowStride == tightRowBytes && buffer.remaining() >= tightRowBytes * captureHeight) {
                    frameBitmap.copyPixelsFromBuffer(buffer);
                } else {
                    byte[] rowBuf = new byte[tightRowBytes];
                    ByteBuffer tightBuf = ByteBuffer.allocate(tightRowBytes * captureHeight);
                    int capacity = buffer.limit();
                    for (int row = 0; row < captureHeight; row++) {
                        int rowOffset = row * rowStride;
                        if (rowOffset + tightRowBytes > capacity) {
                            break;
                        }
                        buffer.position(rowOffset);
                        buffer.get(rowBuf, 0, tightRowBytes);
                        tightBuf.put(rowBuf);
                    }
                    tightBuf.rewind();
                    frameBitmap.copyPixelsFromBuffer(tightBuf);
                }

                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                frameBitmap.compress(Bitmap.CompressFormat.JPEG, 55, baos);

                String b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
                FrameListener listener = frameListener;
                if (listener != null && !stopping) {
                    listener.onFrame("data:image/jpeg;base64," + b64, captureWidth, captureHeight);
                }
            } catch (Throwable ignored) {
                // Ignore transient buffer errors while rotating or closing
            } finally {
                if (frameBitmap != null && !frameBitmap.isRecycled()) {
                    frameBitmap.recycle();
                }
                if (image != null) {
                    try {
                        image.close();
                    } catch (Throwable ignored) {
                    }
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

    private void notifyError(String message) {
        FrameListener listener = frameListener;
        if (listener != null) {
            listener.onError(message);
        }
    }

    private void releaseProjectionResources() {
        if (virtualDisplay != null) {
            try {
                virtualDisplay.release();
            } catch (Throwable ignored) {
            }
            virtualDisplay = null;
        }
        if (imageReader != null) {
            try {
                imageReader.setOnImageAvailableListener(null, null);
                imageReader.close();
            } catch (Throwable ignored) {
            }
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
            try {
                captureThread.quitSafely();
            } catch (Throwable ignored) {
            }
            captureThread = null;
            captureHandler = null;
        }
    }

    private void stopCaptureInternal(boolean notifyStopped) {
        stopping = true;
        releaseProjectionResources();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        if (notifyStopped) {
            FrameListener listener = frameListener;
            if (listener != null) {
                listener.onStopped();
            }
        }
    }

    @Override
    public void onDestroy() {
        stopCaptureInternal(false);
        super.onDestroy();
    }
}
