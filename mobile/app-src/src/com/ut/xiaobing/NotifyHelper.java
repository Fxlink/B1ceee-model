package com.ut.xiaobing;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

/** 通知渠道与「一条成交一条通知」的投递。 */
final class NotifyHelper {

    static final String CH_TRADE = "xiaobing_trade";   // 成交通知：响铃、抬头
    static final String CH_ALERT = "xiaobing_alert";   // 盘口提醒：一字/封板开板、回封
    static final String CH_WATCH = "xiaobing_watch";   // 前台服务常驻通知：静音
    static final int SERVICE_NID = 1001;

    private NotifyHelper() {}

    static void ensureChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel trade = new NotificationChannel(
                CH_TRADE, "四人成交提醒", NotificationManager.IMPORTANCE_HIGH);
        trade.setDescription("9:20-15:35 交易时段内，四个人买票卖票各推一条");
        trade.enableVibration(true);
        trade.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(trade);

        NotificationChannel alert = new NotificationChannel(
                CH_ALERT, "开板 / 回封提醒", NotificationManager.IMPORTANCE_HIGH);
        alert.setDescription("一字/封板盘中开板、回封，以及四人买点成立的「可买」参考各推一条");
        alert.enableVibration(true);
        alert.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(alert);

        NotificationChannel watch = new NotificationChannel(
                CH_WATCH, "盯盘服务", NotificationManager.IMPORTANCE_MIN);
        watch.setDescription("保证后台能持续盯盘的常驻通知，静音、可忽略");
        watch.setShowBadge(false);
        nm.createNotificationChannel(watch);
    }

    private static PendingIntent openApp(Context ctx) {
        return openApp(ctx, null, 0);
    }

    /** 点通知直达对应账户页签：account 为空就只打开首页 */
    private static PendingIntent openApp(Context ctx, String account, int reqCode) {
        Intent i = new Intent(ctx, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (account != null && account.length() > 0) i.putExtra("account", account);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(ctx, reqCode, i, flags);
    }

    /** 常驻通知（前台服务必须带一个） */
    static Notification buildServiceNotification(Context ctx, String text) {
        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(ctx, CH_WATCH)
                : new Notification.Builder(ctx);
        b.setSmallIcon(android.R.drawable.ic_menu_recent_history)
                .setContentTitle("小冰盯盘中")
                .setContentText(text)
                .setOngoing(true)
                .setShowWhen(false)
                .setPriority(Notification.PRIORITY_MIN)
                .setContentIntent(openApp(ctx));
        return b.build();
    }

    /** 一条成交通知：展开后是完整信息，收起时一行摘要 */
    static void trade(Context ctx, String key, String title, String summary, String bigText) {
        tradeFor(ctx, key, null, title, summary, bigText);
    }

    /** 带账户标记的成交通知：点它直接跳到这个人的持仓页签 */
    static void tradeFor(Context ctx, String key, String account, String title, String summary, String bigText) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        int reqCode = (key == null ? 0 : Math.abs(key.hashCode()));
        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(ctx, CH_TRADE)
                : new Notification.Builder(ctx);
        b.setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle(title)
                .setContentText(summary)
                .setStyle(new Notification.BigTextStyle().bigText(bigText))
                .setAutoCancel(true)
                .setShowWhen(true)
                .setPriority(Notification.PRIORITY_HIGH)
                .setDefaults(Notification.DEFAULT_ALL)
                .setContentIntent(openApp(ctx, account, reqCode));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            b.setVisibility(Notification.VISIBILITY_PUBLIC);
        }

        int nid = (key == null ? 0 : key.hashCode());
        if (nid == 0) nid = 1;
        nid = Math.abs(nid);
        if (nid == SERVICE_NID) nid = SERVICE_NID + 1;
        nm.notify(nid, b.build());
    }

    /** 一条盘口提醒：一字/封板票开板、回封（不是成交） */
    static void alert(Context ctx, String key, String title, String summary, String bigText) {
        alertFor(ctx, key, null, title, summary, bigText);
    }

    /** 带账户标记的提醒：点它直接跳到对应人的页签 */
    static void alertFor(Context ctx, String key, String account, String title, String summary, String bigText) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        int reqCode = (key == null ? 0 : Math.abs(key.hashCode()));
        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(ctx, CH_ALERT)
                : new Notification.Builder(ctx);
        b.setSmallIcon(android.R.drawable.stat_notify_more)
                .setContentTitle(title)
                .setContentText(summary)
                .setStyle(new Notification.BigTextStyle().bigText(bigText))
                .setAutoCancel(true)
                .setShowWhen(true)
                .setPriority(Notification.PRIORITY_HIGH)
                .setDefaults(Notification.DEFAULT_ALL)
                .setContentIntent(openApp(ctx, account, reqCode));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            b.setVisibility(Notification.VISIBILITY_PUBLIC);
        }

        int nid = (key == null ? 0 : key.hashCode());
        if (nid == 0) nid = 2;
        nid = Math.abs(nid);
        if (nid == SERVICE_NID) nid = SERVICE_NID + 2;
        nm.notify(nid, b.build());
    }

    /** 测试用：立刻弹一条样例，验证通知权限/渠道是否放行 */
    static void testNotification(Context ctx) {
        ensureChannels(ctx);
        trade(ctx, "test-" + System.currentTimeMillis(),
                "庄主 · 买入 演示股份 000001",
                "买入 12.34 · 现价 12.88 · 涨幅 +4.38%",
                "买入 12.34 · 现价 12.88 · 浮动 +4.38%\n当日涨幅 +6.20% · 800 股 · 09:31（测试通知，非真实成交）");
    }
}
