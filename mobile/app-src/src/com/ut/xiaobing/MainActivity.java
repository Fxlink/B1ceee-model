package com.ut.xiaobing;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.NetworkInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/**
 * 小冰第一步 · 内网 WebView 套壳。
 *
 * 启动即打开内网工作台 http://192.168.60.98:8765；
 * 同时拉起 TradeWatchService 后台盯盘，交易时段有新成交就推一条通知。
 * 返回键在网页历史里后退，到首页再退出；连不上时给离线提示 + 重试。
 */
public class MainActivity extends Activity {

    public static final String HOME_URL = "http://192.168.60.98:8765";

    private static final int REQ_NOTIF = 9001;
    private static final String PREF_UI = "xiaobing_ui";

    private WebView web;
    private LinearLayout offline;
    private boolean pendingTestAfterGrant = false;
    /** 点通知进来时带的人：xiaobing / zhuangzhu / zqnvwang / lxs */
    private String pendingAccount = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        NotifyHelper.ensureChannels(this);

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        // 手机上看板要"整屏不横滑"：禁用系统字号放大（放大后表格会撑破），
        // 页面自己按窄屏重排，别让系统伴奏把布局挤歪。
        try { s.setTextZoom(100); s.setSupportZoom(false); } catch (Exception ignored) { }
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        web.setBackgroundColor(0xFFF5F6F8);

        web.addJavascriptInterface(new Bridge(), "XB");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                injectPushEntry();
                openPendingAccount();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showOffline();
            }
        });
        web.setWebChromeClient(new WebChromeClient());

        buildOfflinePanel();
        setContentView(web);

        pendingAccount = accountOf(getIntent());
        if (savedInstanceState == null) {
            web.loadUrl(HOME_URL);
        } else {
            web.restoreState(savedInstanceState);
        }

        startWatchService();
        askNotificationPermission(false);
        maybeShowFirstRun();
    }

    /** 通知里带的是哪个人，只认这四个；其它一律当没带 */
    private String accountOf(Intent it) {
        if (it == null) return null;
        String a = it.getStringExtra("account");
        if (a == null) return null;
        a = a.trim();
        if ("xiaobing".equals(a) || "zhuangzhu".equals(a) || "zqnvwang".equals(a) || "lxs".equals(a)) return a;
        return null;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String a = accountOf(intent);
        if (a != null) {
            pendingAccount = a;
            if (web != null) openPendingAccount();
        }
    }

    /** 点通知直达对应账户：切到「小冰实盘」页 + 选中这个人的页签 */
    private void openPendingAccount() {
        if (pendingAccount == null || web == null) return;
        final String a = pendingAccount;
        pendingAccount = null;
        String js = "(function(){try{"
                + "var nv=document.querySelector('.nav-item[data-view=\"papersim\"]');if(nv){nv.click();}"
                + "var b=document.querySelector('.fa-tab[data-fa=\"" + a + "\"]');"
                + "if(b){b.click();}else{try{state.fourTab='" + a + "';renderFourAccounts();}catch(e){}}"
                + "window.scrollTo(0,0);}catch(e){}})()";
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
                web.evaluateJavascript(js, null);
            } else {
                web.loadUrl("javascript:" + js);
            }
        } catch (Exception ignored) {
        }
    }

    /** 侧栏底部插一个「推送设置」入口，随时能回来调 */    private void injectPushEntry() {
        String js = "(function(){"
                + "if(document.getElementById('xbPushEntry'))return;"
                + "var f=document.querySelector('.sidebar-foot')||document.querySelector('.sidebar');"
                + "if(!f)return;"
                + "var d=document.createElement('div');"
                + "d.id='xbPushEntry';"
                + "d.style.cssText='margin-top:8px;font-size:12px;color:#8fb3ff;cursor:pointer';"
                + "d.textContent='\\ud83d\\udd14 推送设置';"
                + "d.onclick=function(){try{window.XB.openPushSettings();}catch(e){}};"
                + "f.appendChild(d);"
                + "})()";
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            web.evaluateJavascript(js, null);
        }
    }

    public class Bridge {
        @JavascriptInterface
        public void openPushSettings() {
            runOnUiThread(new Runnable() {
                @Override public void run() { showPushDialog(); }
            });
        }
    }

    private void buildOfflinePanel() {
        offline = new LinearLayout(this);
        offline.setOrientation(LinearLayout.VERTICAL);
        offline.setGravity(Gravity.CENTER);
        offline.setPadding(48, 48, 48, 48);
        offline.setBackgroundColor(0xFFF5F6F8);

        TextView msg = new TextView(this);
        msg.setTextSize(16);
        msg.setGravity(Gravity.CENTER);
        msg.setText("连不上小冰第一步\n\n请确认手机已连上办公室内网 WiFi\n然后点下面重试");
        offline.addView(msg);

        Button btn = new Button(this);
        btn.setText("重试");
        btn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (online()) {
                    setContentView(web);
                    web.loadUrl(HOME_URL);
                }
            }
        });
        offline.addView(btn);
    }

    private boolean online() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        NetworkInfo ni = (cm == null) ? null : cm.getActiveNetworkInfo();
        return ni != null && ni.isConnected();
    }

    private void showOffline() {
        if (offline.getParent() == null) setContentView(offline);
    }

    // ---------- 盯盘服务 ----------

    private void startWatchService() {
        Intent svc = new Intent(this, TradeWatchService.class);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(svc);
            } else {
                startService(svc);
            }
        } catch (Exception ignored) {
        }
    }

    // ---------- 通知权限 / 保活 ----------

    private boolean hasNotifPermission() {
        if (!notificationsSupported()) return true;
        return checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean notificationsSupported() {
        return Build.VERSION.SDK_INT >= 33;
    }

    private void askNotificationPermission(boolean thenTest) {
        if (!notificationsSupported()) {
            if (thenTest) {
                NotifyHelper.testNotification(this);
            }
            return;
        }
        if (hasNotifPermission()) {
            if (thenTest) {
                NotifyHelper.testNotification(this);
            }
            return;
        }
        pendingTestAfterGrant = thenTest;
        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_NOTIF) {
            boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (pendingTestAfterGrant && granted) {
                NotifyHelper.testNotification(this);
            }
            pendingTestAfterGrant = false;
        }
    }

    private boolean isIgnoringBattery() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
    }

    private void openBatterySettings() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !isIgnoringBattery()) {
                Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                i.setData(Uri.parse("package:" + getPackageName()));
                startActivity(i);
                return;
            }
        } catch (Exception ignored) {
        }
        try {
            Intent i = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            startActivity(i);
        } catch (Exception ignored) {
        }
    }

    private void maybeShowFirstRun() {
        SharedPreferences sp = getSharedPreferences(PREF_UI, Context.MODE_PRIVATE);
        if (sp.getBoolean("push_intro_done", false)) return;
        sp.edit().putBoolean("push_intro_done", true).apply();
        showPushDialog();
    }

    private boolean isAccessibilityOn() {
        try {
            String flat = Settings.Secure.getString(getContentResolver(),
                    Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
            if (flat == null || flat.length() == 0) return false;
            String full = getPackageName() + "/" + KeepAliveService.class.getName();
            String shortForm = getPackageName() + "/." + KeepAliveService.class.getSimpleName();
            for (String s : flat.split(":")) {
                if (s.trim().equalsIgnoreCase(full) || s.trim().equalsIgnoreCase(shortForm)) return true;
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private void openAccessibilitySettings() {
        try {
            startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS));
        } catch (Exception ignored) {
        }
    }

    private String buildPushStatusText() {
        String notif = hasNotifPermission() ? "已开启" : "未开启（收不到通知）";
        String batt = isIgnoringBattery() ? "已豁免" : "未豁免（后台可能被系统杀掉）";
        String acc = isAccessibilityOn() ? "已开启（进程优先级高，推荐保持）"
                : "未开启（开了更稳，系统不易杀后台）";
        return "通知权限：" + notif
                + "\n电池优化：" + batt
                + "\n无障碍保活：" + acc
                + "\n\n交易时段 09:20-15:35（周一至周五），"
                + "小冰同学 / 庄主 / 周期女王 / 龙行刺 每笔买、卖各推一条："
                + "谁、什么票、买入价、现价、涨幅、股数。"
                + "\n\n一条通知对应一笔成交；首次安装或跨天只做基线，不补推当天更早的历史。"
                + "\n\n收不到时依次检查：系统通知是否允许 → 电池/自启动白名单 → 无障碍保活是否开启。";
    }

    private void addDialogButton(LinearLayout box, String text, View.OnClickListener l) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(14);
        b.setOnClickListener(l);
        box.addView(b);
    }

    private void showPushDialog() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (18 * getResources().getDisplayMetrics().density);
        box.setPadding(pad, pad, pad, 0);

        TextView tv = new TextView(this);
        tv.setTextSize(14);
        tv.setLineSpacing(0, 1.15f);
        tv.setText(buildPushStatusText());
        box.addView(tv);

        ScrollView sv = new ScrollView(this);
        sv.addView(box);

        final AlertDialog dlg = new AlertDialog.Builder(this)
                .setTitle("推送设置")
                .setView(sv)
                .setPositiveButton("关闭", null)
                .create();

        addDialogButton(box, "发条测试通知（看能不能收到）", new View.OnClickListener() {
            @Override public void onClick(View v) {
                dlg.dismiss();
                askNotificationPermission(true);
            }
        });
        addDialogButton(box, "忽略电池优化 / 别杀后台", new View.OnClickListener() {
            @Override public void onClick(View v) {
                dlg.dismiss();
                openBatterySettings();
            }
        });
        addDialogButton(box, "开启无障碍保活（推荐）", new View.OnClickListener() {
            @Override public void onClick(View v) {
                dlg.dismiss();
                openAccessibilitySettings();
            }
        });

        dlg.show();
    }

    // ---------- 生命周期 ----------

    @Override
    protected void onResume() {
        super.onResume();
        startWatchService();
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && web != null && web.canGoBack()) {
            web.goBack();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (web != null) web.saveState(outState);
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
