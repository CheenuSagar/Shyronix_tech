package in.vinxa.live;

import android.Manifest;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.util.Base64;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileOutputStream;
import java.util.ArrayList;

@CapacitorPlugin(
    name = "VinxaNative",
    permissions = {
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "audio")
    }
)
public class VinxaNativePlugin extends Plugin {
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private SpeechRecognizer speechRecognizer;
    private volatile boolean isCapturing = false;
    private String activeLanguage = "en-IN";
    private String lastPartialText = "";
    private int consecutiveBusyErrors = 0;

    @PluginMethod
    public void isAvailable(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("available", true);
        ret.put("speechAvailable", SpeechRecognizer.isRecognitionAvailable(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void startSpeechCapture(PluginCall call) {
        String lang = call.getString("language", "en-IN");
        if (lang != null && !lang.isEmpty()) {
            activeLanguage = lang;
        }

        if (getPermissionState("audio") != PermissionState.GRANTED) {
            requestPermissionForAlias("audio", call, "audioPermissionCallback");
            return;
        }
        beginCapture(call);
    }

    @PermissionCallback
    private void audioPermissionCallback(PluginCall call) {
        if (getPermissionState("audio") == PermissionState.GRANTED) {
            beginCapture(call);
        } else {
            call.reject("Microphone permission is required for live recording and transcription.");
        }
    }

    private void beginCapture(PluginCall call) {
        if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
            call.reject("On-device/system speech recognition is unavailable on this device.");
            return;
        }

        isCapturing = true;
        lastPartialText = "";

        Intent serviceIntent = new Intent(getContext(), VinxaRecordingService.class);
        ContextCompat.startForegroundService(getContext(), serviceIntent);

        mainHandler.post(() -> {
            startRecognizerCycle();
            JSObject ret = new JSObject();
            ret.put("started", true);
            ret.put("language", activeLanguage);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void stopSpeechCapture(PluginCall call) {
        isCapturing = false;
        mainHandler.post(() -> {
            if (lastPartialText != null && !lastPartialText.trim().isEmpty()) {
                emitFinal(lastPartialText.trim());
            }
            lastPartialText = "";
            destroyRecognizer();
            Intent serviceIntent = new Intent(getContext(), VinxaRecordingService.class);
            getContext().stopService(serviceIntent);
            JSObject ret = new JSObject();
            ret.put("stopped", true);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void shareContent(PluginCall call) {
        String title = call.getString("title", "VINXA LIVE Meeting Notes");
        String text = call.getString("text", "");
        String url = call.getString("url", "");
        String fileBase64 = call.getString("fileBase64", null);
        String fileName = call.getString("fileName", "meeting-notes.pdf");
        String mimeType = call.getString("mimeType", "application/pdf");

        StringBuilder fullText = new StringBuilder();
        if (text != null && !text.isEmpty()) {
            fullText.append(text);
        }
        if (url != null && !url.isEmpty()) {
            if (fullText.length() > 0) fullText.append("\n\n");
            fullText.append(url);
        }

        try {
            Intent shareIntent = new Intent(Intent.ACTION_SEND);
            shareIntent.putExtra(Intent.EXTRA_SUBJECT, title);

            if (fileBase64 != null && !fileBase64.isEmpty()) {
                byte[] bytes = Base64.decode(fileBase64, Base64.DEFAULT);
                File shareDir = new File(getContext().getCacheDir(), "shared");
                if (!shareDir.exists()) {
                    shareDir.mkdirs();
                }
                File outFile = new File(shareDir, fileName);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(bytes);
                }
                Uri contentUri = FileProvider.getUriForFile(
                    getContext(),
                    getContext().getPackageName() + ".fileprovider",
                    outFile
                );
                shareIntent.setType(mimeType);
                shareIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
                if (fullText.length() > 0) {
                    shareIntent.putExtra(Intent.EXTRA_TEXT, fullText.toString());
                }
                shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } else {
                shareIntent.setType("text/plain");
                shareIntent.putExtra(Intent.EXTRA_TEXT, fullText.toString());
            }

            Intent chooser = Intent.createChooser(shareIntent, title);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(chooser);

            JSObject ret = new JSObject();
            ret.put("shared", true);
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject("Share failed: " + ex.getMessage(), ex);
        }
    }

    private void startRecognizerCycle() {
        if (!isCapturing) return;
        destroyRecognizer();

        speechRecognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
        speechRecognizer.setRecognitionListener(new RecognitionListener() {
            @Override
            public void onReadyForSpeech(Bundle params) {
                consecutiveBusyErrors = 0;
                emitStatus("listening", "Listening on phone microphone");
            }

            @Override
            public void onBeginningOfSpeech() {}

            @Override
            public void onRmsChanged(float rmsdB) {
                int level = Math.max(0, Math.min(100, Math.round((rmsdB + 2f) * 8.5f)));
                JSObject ev = new JSObject();
                ev.put("level", level);
                notifyListeners("speechRms", ev);
            }

            @Override
            public void onBufferReceived(byte[] buffer) {}

            @Override
            public void onEndOfSpeech() {}

            @Override
            public void onError(int error) {
                if (!isCapturing) return;
                if (lastPartialText != null && !lastPartialText.trim().isEmpty()
                    && (error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT || error == SpeechRecognizer.ERROR_NO_MATCH)) {
                    emitFinal(lastPartialText.trim());
                }
                lastPartialText = "";

                boolean isBusy = (error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY || error == SpeechRecognizer.ERROR_AUDIO);
                if (isBusy) {
                    consecutiveBusyErrors += 1;
                    if (consecutiveBusyErrors >= 3) {
                        isCapturing = false;
                        emitStatus("mic_busy", "Microphone busy — tap quick note below to add transcript lines.");
                        return;
                    }
                } else {
                    consecutiveBusyErrors = 0;
                }

                long delayMs = isBusy ? 500L : 150L;
                mainHandler.postDelayed(() -> startRecognizerCycle(), delayMs);
            }

            @Override
            public void onResults(Bundle results) {
                consecutiveBusyErrors = 0;
                ArrayList<String> matches = results != null
                    ? results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    : null;
                String finalText = (matches != null && !matches.isEmpty()) ? matches.get(0) : lastPartialText;
                lastPartialText = "";
                if (finalText != null && !finalText.trim().isEmpty()) {
                    emitFinal(finalText.trim());
                }
                if (isCapturing) {
                    mainHandler.postDelayed(() -> startRecognizerCycle(), 120L);
                }
            }

            @Override
            public void onPartialResults(Bundle partialResults) {
                consecutiveBusyErrors = 0;
                ArrayList<String> matches = partialResults != null
                    ? partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    : null;
                if (matches != null && !matches.isEmpty()) {
                    String partial = matches.get(0);
                    if (partial != null && !partial.trim().isEmpty()) {
                        lastPartialText = partial.trim();
                        JSObject ev = new JSObject();
                        ev.put("text", lastPartialText);
                        ev.put("language", activeLanguage);
                        notifyListeners("speechPartial", ev);
                    }
                }
            }

            @Override
            public void onEvent(int eventType, Bundle params) {}
        });

        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, activeLanguage);
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
        intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
        speechRecognizer.startListening(intent);
    }

    private void emitFinal(String text) {
        JSObject ev = new JSObject();
        ev.put("text", text);
        ev.put("language", activeLanguage);
        notifyListeners("speechFinal", ev);
    }

    private void emitStatus(String state, String message) {
        JSObject ev = new JSObject();
        ev.put("state", state);
        ev.put("message", message);
        notifyListeners("speechStatus", ev);
    }

    private void destroyRecognizer() {
        if (speechRecognizer != null) {
            try {
                speechRecognizer.cancel();
                speechRecognizer.destroy();
            } catch (Exception ignored) {
            }
            speechRecognizer = null;
        }
    }

    @Override
    protected void handleOnDestroy() {
        isCapturing = false;
        destroyRecognizer();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getContext().stopService(new Intent(getContext(), VinxaRecordingService.class));
        }
        super.handleOnDestroy();
    }
}
