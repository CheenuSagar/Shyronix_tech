package in.vinxa.live;

import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final int LIGHT_BG = Color.parseColor("#F4F7FB");

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(VinxaNativePlugin.class);
        registerPlugin(VinxaScreenSharePlugin.class);
        super.onCreate(savedInstanceState);

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(LIGHT_BG);
        getWindow().setNavigationBarColor(LIGHT_BG);
        getWindow().getDecorView().setBackgroundColor(LIGHT_BG);

        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(
            getWindow(),
            getWindow().getDecorView()
        );
        if (controller != null) {
            controller.setAppearanceLightStatusBars(true);
            controller.setAppearanceLightNavigationBars(true);
        }

        View content = findViewById(android.R.id.content);
        if (content != null) {
            content.setBackgroundColor(LIGHT_BG);
        }

        View target = (bridge != null && bridge.getWebView() != null) ? bridge.getWebView() : content;
        if (target != null) {
            ViewCompat.setOnApplyWindowInsetsListener(target, (view, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                int bottomInset = Math.max(bars.bottom, ime.bottom);

                ViewGroup.LayoutParams lp = view.getLayoutParams();
                if (lp instanceof ViewGroup.MarginLayoutParams) {
                    ViewGroup.MarginLayoutParams mlp = (ViewGroup.MarginLayoutParams) lp;
                    if (mlp.leftMargin != bars.left || mlp.topMargin != bars.top
                        || mlp.rightMargin != bars.right || mlp.bottomMargin != bottomInset) {
                        mlp.leftMargin = bars.left;
                        mlp.topMargin = bars.top;
                        mlp.rightMargin = bars.right;
                        mlp.bottomMargin = bottomInset;
                        view.setLayoutParams(mlp);
                    }
                } else {
                    view.setPadding(bars.left, bars.top, bars.right, bottomInset);
                }
                return WindowInsetsCompat.CONSUMED;
            });
            target.post(() -> ViewCompat.requestApplyInsets(target));
        }
    }

    @Override
    public void onAttachedToWindow() {
        super.onAttachedToWindow();
        ViewCompat.requestApplyInsets(getWindow().getDecorView());
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            ViewCompat.requestApplyInsets(getWindow().getDecorView());
        }
    }
}
