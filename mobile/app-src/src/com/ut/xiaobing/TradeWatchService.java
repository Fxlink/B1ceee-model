package com.ut.xiaobing;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;

/**
 * 后台盯盘：每 12 秒拉一次 /api/auto-track，只碰今天新出现的成交，
 * 买入、卖出各推一条通知；非交易时段 90 秒一睡。
 *
 * 判定口径：
 *  - 买入：status=holding 且 buyDate 等于服务端当天
 *  - 卖出：status=closed 且 closedAt（UTC）换算北京时间是当天
 *  - 首次运行或跨天：只做基线登记，不补推历史
 */
public class TradeWatchService extends Service {

    private static final String TAG = "TradeWatch";
    static final String PREF = "xiaobing_watch";
    private static final int POLL_IN_TRADING = 12;
    private static final int POLL_IDLE = 90;

    private volatile boolean running = false;
    private Thread worker;

    private static final Map<String, String> STRAT_NAME = new HashMap<String, String>();

    static {
        STRAT_NAME.put("xiaobing", "小冰同学");
        STRAT_NAME.put("zhuangzhu", "庄主");
        STRAT_NAME.put("zqnvwang", "周期女王");
        STRAT_NAME.put("lxs", "龙行刺");
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotifyHelper.ensureChannels(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForeground(NotifyHelper.SERVICE_NID,
                        NotifyHelper.buildServiceNotification(this, "盯盘中，成交即推"));
            }
        } catch (Exception e) {
            Log.w(TAG, "startForeground failed: " + e.getMessage());
        }
        if (!running) {
            running = true;
            worker = new Thread(new Runnable() {
                @Override public void run() { loop(); }
            }, "trade-watch");
            worker.setDaemon(true);
            worker.start();
        }
        return START_STICKY;
    }

    private void loop() {
        while (running) {
            int sleepSec = POLL_IDLE;
            // 心跳：让无障碍保活服务知道盯盘线程还活着
            try {
                getSharedPreferences(PREF, Context.MODE_PRIVATE).edit()
                        .putLong("beat", System.currentTimeMillis()).apply();
            } catch (Exception ignored) {
            }
            try {
                if (inTradingWindow()) {
                    sleepSec = POLL_IN_TRADING;
                    checkOnce();
                }
            } catch (Throwable t) {
                Log.w(TAG, "poll error: " + t.getMessage());
            }
            try {
                Thread.sleep(sleepSec * 1000L);
            } catch (InterruptedException e) {
                running = false;
                return;
            }
        }
    }

    /** 9:20 - 15:35，周一到周五 */
    static boolean inTradingWindow() {
        Calendar c = Calendar.getInstance(TimeZone.getTimeZone("Asia/Shanghai"));
        int dow = c.get(Calendar.DAY_OF_WEEK);
        if (dow == Calendar.SATURDAY || dow == Calendar.SUNDAY) return false;
        int hm = c.get(Calendar.HOUR_OF_DAY) * 60 + c.get(Calendar.MINUTE);
        return hm >= 9 * 60 + 20 && hm <= 15 * 60 + 35;
    }

    private void checkOnce() throws Exception {
        String body = httpGet(MainActivity.HOME_URL + "/api/auto-track?_=" + System.currentTimeMillis());
        if (body == null) return;
        JSONObject root = new JSONObject(body);
        if (!root.optBoolean("ok")) return;
        JSONObject data = root.optJSONObject("data");
        if (data == null) return;

        String today = data.optString("date", "");
        if (today.length() != 8) return;

        // 今天的买入在 records 里；T+1 卖出的记录挂在「买入日」那份历史里，
        // 所以要看 records + history 两处，否则卖出事件会被漏掉。
        List<JSONObject> all = new ArrayList<JSONObject>();
        collect(data.optJSONArray("records"), all);
        JSONArray history = data.optJSONArray("history");
        if (history != null) {
            for (int i = 0; i < history.length(); i++) {
                JSONObject day = history.optJSONObject(i);
                if (day != null) collect(day.optJSONArray("records"), all);
            }
        }

        SharedPreferences sp = getSharedPreferences(PREF, Context.MODE_PRIVATE);
        Set<String> seen = new HashSet<String>(sp.getStringSet("seen", new HashSet<String>()));
        String baseDate = sp.getString("base_date", "");

        // 一字/封板票的开板、回封提醒（服务端已经判好，这里只负责推）
        List<JSONObject> alerts = new ArrayList<JSONObject>();
        collect(data.optJSONArray("alerts"), alerts);

        if (!today.equals(baseDate)) {
            Set<String> baseline = new HashSet<String>();
            for (JSONObject r : all) {
                if (hasBuyToday(r, today)) baseline.add(buyKey(r));
                if (hasSellToday(r, today)) baseline.add(sellKey(r));
            }
            for (JSONObject a : alerts) baseline.add(alertKey(a));
            saveState(today, baseline);
            return;
        }

        List<JSONObject> newBuys = new ArrayList<JSONObject>();
        List<JSONObject> newSells = new ArrayList<JSONObject>();
        List<JSONObject> newAlerts = new ArrayList<JSONObject>();
        Set<String> current = new HashSet<String>();

        // 买入、卖出各记一个独立标记：当天买入当天止损的票，
        // 记录早已变成 closed，靠状态判断会把买入那一下漏掉。
        for (JSONObject r : all) {
            if (hasBuyToday(r, today)) {
                String bk = buyKey(r);
                if (current.add(bk) && !seen.contains(bk)) newBuys.add(r);
            }
            if (hasSellToday(r, today)) {
                String sk = sellKey(r);
                if (current.add(sk) && !seen.contains(sk)) newSells.add(r);
            }
        }
        for (JSONObject a : alerts) {
            String ak = alertKey(a);
            if (current.add(ak) && !seen.contains(ak)) newAlerts.add(a);
        }

        saveState(today, current);
        if (newBuys.isEmpty() && newSells.isEmpty() && newAlerts.isEmpty()) return;

        Map<String, JSONObject> quoteMap = new HashMap<String, JSONObject>();
        StringBuilder codes = new StringBuilder();
        for (JSONObject r : newBuys) {
            if (codes.length() > 0) codes.append(',');
            codes.append(r.optString("code", ""));
        }
        if (codes.length() > 0) {
            try {
                String qb = httpGet(MainActivity.HOME_URL + "/api/quotes?codes=" + codes + "&_=" + System.currentTimeMillis());
                if (qb != null) {
                    JSONObject qroot = new JSONObject(qb);
                    JSONObject qd = qroot.optJSONObject("data");
                    if (qd != null) {
                        for (JSONObject r : newBuys) {
                            String code = r.optString("code", "");
                            JSONObject q = qd.optJSONObject(code);
                            if (q != null) quoteMap.put(code, q);
                        }
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "quotes failed: " + e.getMessage());
            }
        }

        for (JSONObject r : newBuys) notifyBuy(r, quoteMap.get(r.optString("code", "")));
        for (JSONObject r : newSells) notifySell(r);
        for (JSONObject a : newAlerts) notifyAlert(a);
    }

    /** 提醒：一字/封板开板·回封（盘口观察），以及「可买入」参考信号（买点成立、未必成交） */
    private void notifyAlert(JSONObject a) {
        String type = a.optString("type", "open");
        String name = a.optString("name", "-");
        String code = a.optString("code", "");
        String strat = a.optString("strategy", "");
        String t = a.optString("at", "");
        if (t.length() >= 5) t = t.substring(0, 5);

        double px = a.optDouble("price", Double.NaN);
        double lu = a.optDouble("limitUp", Double.NaN);

        if ("buyable".equals(type)) {
            String who = STRAT_NAME.containsKey(strat) ? STRAT_NAME.get(strat) : strat;
            // v2.3.29：小冰同学的并集票，标出买点来自哪本教材
            String teach = a.optString("teach", "");
            String kind = teach.length() > 0 ? teach : strat;
            if (teach.length() > 0) {
                String tn = STRAT_NAME.containsKey(teach) ? STRAT_NAME.get(teach) : teach;
                who = who + "（" + tn + "口径）";
            }
            String title = who + " 可买 " + name + " " + code;
            int qty = a.optInt("qty", 0);
            String reason = a.optString("reason", "");
            String basis = a.optString("basis", "");
            String why = a.optString("why", "");
            String whyBoard = a.optString("whyBoard", "");
            String summary = "触发 " + fmt(px) + " · 涨停 " + fmt(lu)
                    + (qty > 0 ? " · " + qty + " 股" : "");
            StringBuilder bigSb = new StringBuilder();
            bigSb.append(who).append(" 买点已成立（按本人教材，不是建议追高）\n")
                    .append("触发价 ").append(fmt(px)).append(" · 涨停 ").append(fmt(lu))
                    .append(qty > 0 ? " · 计划 " + qty + " 股" : "").append("\n");
            if (why.length() > 0) bigSb.append("为什么买：").append(why).append("\n");
            if (whyBoard.length() > 0 && !"zqnvwang".equals(kind) && !"xiaobing".equals(kind)) {
                bigSb.append("为什么敢追板：").append(whyBoard).append("\n");
            }
            if (reason.length() > 0) bigSb.append("未成交原因：").append(reason).append("\n");
            if (basis.length() > 0) bigSb.append("口径：").append(basis).append("\n");
            bigSb.append("时间 ").append(t);
            String big = bigSb.toString();
            NotifyHelper.alertFor(this, alertKey(a), strat, title, summary, big);
            return;
        }

        boolean reseal = "reseal".equals(type);
        String title = (reseal ? "回封 " : "开板 ") + name + " " + code;

        int lbc = a.optInt("lbc", 0);

        String boards = lbc >= 2 ? lbc + " 连板" : "首板";
        String summary = "现价 " + fmt(px) + " · 涨停 " + fmt(lu) + " · " + boards;
        String big = (reseal ? "已回封涨停线 · " : "已跌破涨停价 · ")
                + "现价 " + fmt(px) + " · 涨停 " + fmt(lu)
                + "\n" + boards + " · " + t + "\n"
                + (reseal
                    ? "龙行刺买三 / 庄主弱转强 会在回封价（涨停价）成交并记入胜率"
                    : "开板不追；等重新封回涨停价才按本人买点成交");

        NotifyHelper.alert(this, alertKey(a), title, summary, big);
    }

    private void notifyBuy(JSONObject r, JSONObject q) {
        String strat = r.optString("strategy", "");
        String who = STRAT_NAME.containsKey(strat) ? STRAT_NAME.get(strat) : strat;
        String name = r.optString("name", "-");
        String code = r.optString("code", "");
        String title = who + " 买入 " + name + " " + code;

        double cost = r.optDouble("buyPrice", Double.NaN);
        int qty = r.optInt("qty", 0);
        double price = q == null ? Double.NaN : q.optDouble("price", Double.NaN);
        double dayPct = q == null ? Double.NaN : q.optDouble("changePct", Double.NaN);
        double floatPct = (!Double.isNaN(price) && !Double.isNaN(cost) && cost > 0)
                ? (price / cost - 1) * 100 : Double.NaN;

        String t = timeOf(r.optString("buyTs", ""));
        // 折叠态一行也要把六项带齐：谁(标题) 什么票(标题) 买入价 现价 当日涨幅 股数
        // 「涨幅」用当日涨幅（票涨了几个点）——买入那一刻浮动必然≈0，摆浮动等于没信息
        String summary = "买入 " + fmt(cost) + " · 现价 " + fmt(price) + " · 当日涨幅 " + pct(dayPct)
                + " · " + qty + " 股";
        String big = "买入价 " + fmt(cost) + " · 现价 " + fmt(price) + " · 浮动 " + pct(floatPct)
                + "\n当日涨幅 " + pct(dayPct) + " · " + qty + " 股 · " + t;
        String why = r.optString("whyBuy", "");
        String whyBoard = r.optString("whyBoard", "");
        // v2.3.29：小冰同学的并集票带 teach，标题后缀标出买点来自哪本教材
        String teach = r.optString("teach", "");
        String kind = teach.length() > 0 ? teach : strat;
        if (!Double.isNaN(cost) && teach.length() > 0) {
            String tn = STRAT_NAME.containsKey(teach) ? STRAT_NAME.get(teach) : teach;
            title = title + "（" + tn + "口径）";
        }
        if (why.length() > 0) big += "\n为什么买：" + why;
        if (whyBoard.length() > 0 && !"zqnvwang".equals(kind) && !"xiaobing".equals(kind)) {
            big += "\n为什么敢追板：" + whyBoard;
        }

        NotifyHelper.tradeFor(this, buyKey(r), strat, title, summary, big);
    }

    private void notifySell(JSONObject r) {
        String strat = r.optString("strategy", "");
        String who = STRAT_NAME.containsKey(strat) ? STRAT_NAME.get(strat) : strat;
        String name = r.optString("name", "-");
        String code = r.optString("code", "");
        String title = who + " 卖出 " + name + " " + code;

        double sell = r.optDouble("closePrice", Double.NaN);
        double cost = r.optDouble("buyPrice", Double.NaN);
        double pnl = r.optDouble("pnlPct", Double.NaN);
        int qty = r.optInt("qty", 0);
        String t = timeOf(r.optString("closedAt", ""));
        String reason = r.optString("closeReason", "");

        String summary = "卖价 " + fmt(sell) + " · 盈亏 " + pct(pnl) + " · " + qty + " 股";
        String big = "卖价 " + fmt(sell) + " · 买入价 " + fmt(cost) + " · 盈亏 " + pct(pnl)
                + "\n" + qty + " 股 · " + t + (reason.length() > 0 ? "\n" + reason : "");

        NotifyHelper.tradeFor(this, sellKey(r), strat, title, summary, big);
    }

    private static void collect(JSONArray arr, List<JSONObject> out) {
        if (arr == null) return;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject r = arr.optJSONObject(i);
            if (r != null) out.add(r);
        }
    }

    /** 今天买的：买日就是今天，且有价格和股数 */
    private static boolean hasBuyToday(JSONObject r, String today) {
        return today.equals(r.optString("buyDate", ""))
                && r.optDouble("buyPrice", 0) > 0
                && r.optInt("qty", 0) > 0;
    }

    /** 今天卖的：状态已平，且平仓时间（UTC 换算北京时间）就是今天 */
    private static boolean hasSellToday(JSONObject r, String today) {
        return "closed".equals(r.optString("status", ""))
                && r.optDouble("closePrice", 0) > 0
                && today.equals(localYmd(r.optString("closedAt", "")));
    }

    private static String buyKey(JSONObject r) {
        return r.optString("id", "") + "#buy";
    }

    private static String sellKey(JSONObject r) {
        return r.optString("id", "") + "#sell";
    }

    /** 开板/回封标记：服务端 id 已经是「日期|类型|代码」，直接加后缀即可去重 */
    private static String alertKey(JSONObject a) {
        String id = a.optString("id", "");
        if (id.length() == 0) {
            id = a.optString("code", "") + "|" + a.optString("type", "open") + "|" + a.optString("ts", "");
        }
        return id + "#alert";
    }

    private void saveState(String date, Set<String> seen) {
        SharedPreferences.Editor e = getSharedPreferences(PREF, Context.MODE_PRIVATE).edit();
        e.putString("base_date", date);
        e.putStringSet("seen", new HashSet<String>(seen));
        e.apply();
    }

    private static String fmt(double v) {
        return Double.isNaN(v) ? "-" : String.format(Locale.US, "%.2f", v);
    }

    private static String pct(double v) {
        return Double.isNaN(v) ? "-" : String.format(Locale.US, "%+.2f%%", v);
    }

    private static String timeOf(String ts) {
        if (ts == null) return "-";
        if (ts.length() >= 16 && ts.charAt(10) == ' ') return ts.substring(11, 16);
        return localHm(ts);
    }

    private static String localYmd(String iso) {
        Date d = parseUtc(iso);
        if (d == null) return "";
        SimpleDateFormat out = new SimpleDateFormat("yyyyMMdd", Locale.US);
        out.setTimeZone(TimeZone.getTimeZone("Asia/Shanghai"));
        return out.format(d);
    }

    private static String localHm(String iso) {
        Date d = parseUtc(iso);
        if (d == null) return "-";
        SimpleDateFormat out = new SimpleDateFormat("HH:mm", Locale.US);
        out.setTimeZone(TimeZone.getTimeZone("Asia/Shanghai"));
        return out.format(d);
    }

    private static Date parseUtc(String iso) {
        if (iso == null || iso.length() < 19) return null;
        String norm = iso.substring(0, 19);
        try {
            SimpleDateFormat in = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US);
            in.setTimeZone(TimeZone.getTimeZone("UTC"));
            return in.parse(norm);
        } catch (Exception e) {
            return null;
        }
    }

    private static String httpGet(String urlStr) {
        HttpURLConnection c = null;
        try {
            URL u = new URL(urlStr);
            c = (HttpURLConnection) u.openConnection();
            c.setConnectTimeout(6000);
            c.setReadTimeout(8000);
            c.setRequestProperty("Cache-Control", "no-cache");
            c.setRequestProperty("Accept", "application/json");
            if (c.getResponseCode() != 200) return null;
            BufferedReader br = new BufferedReader(new InputStreamReader(c.getInputStream(), "UTF-8"));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line);
            br.close();
            return sb.toString();
        } catch (Exception e) {
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public void onDestroy() {
        running = false;
        if (worker != null) worker.interrupt();
        super.onDestroy();
    }
}
