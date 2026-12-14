package com.ut.xiaobing;

import android.accessibilityservice.AccessibilityService;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.accessibility.AccessibilityEvent;

/**
 * 小冰第一步 · 无障碍保活服务（可选）。
 *
 * 唯一用途：把本应用的进程优先级抬到「无障碍服务」级别，让系统在后台清理时
 * 不轻易杀掉 TradeWatchService 的成交轮询；顺带看心跳，盯盘线程若被回收就重新拉起。
 *
 * 明确不做的事：不读取窗口内容（canRetrieveWindowContent=false）、
 * 不抓取文字、不模拟点击、不上传任何数据。
 */
public class KeepAliveService extends AccessibilityService {

    private static final long BEAT_TIMEOUT_MS = 4 * 60 * 1000L;
    private static final long TICK_MS = 60 * 1000L;

    private Handler handler;

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        ensureWatch();

        handler = new Handler(Looper.getMainLooper());
        handler.postDelayed(new Runnable() {
            @Override public void run() {
                long beat = 0;
                try {
                    beat = getSharedPreferences(TradeWatchService.PREF, Context.MODE_PRIVATE)
                            .getLong("beat", 0);
                } catch (Exception ignored) {
                }
                if (System.currentTimeMillis() - beat > BEAT_TIMEOUT_MS) ensureWatch();
                if (handler != null) handler.postDelayed(this, TICK_MS);
            }
        }, TICK_MS);
    }

    private void ensureWatch() {
        try {
            Intent i = new Intent(this, TradeWatchService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(i);
            } else {
                startService(i);
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        // 刻意留空：不读取屏幕任何内容
    }

    @Override
    public void onInterrupt() {
    }

    @Override
    public void onDestroy() {
        handler = null;
        super.onDestroy();
    }
}
