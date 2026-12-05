-- 小冰第一步 · PostgreSQL 结构（v2.0.0）
-- 说明：只依赖原生 PostgreSQL，不要求 TimescaleDB 扩展。

-- ---------- 持仓 ----------
CREATE TABLE IF NOT EXISTS holdings (
  code           text PRIMARY KEY,
  name           text,
  quantity       integer,
  cost           numeric(12, 4),
  stop           numeric(12, 4),
  grade          text,
  added_at       date,
  note           text,
  strategy       text,
  buy_price      numeric(12, 4),
  buy_at         date,
  plan_stop      numeric(12, 4),
  plan_sell_day  text,
  plan_note      text,
  status         text DEFAULT 'open',
  close_price    numeric(12, 4),
  close_at       timestamptz,
  extra          jsonb DEFAULT '{}'::jsonb,
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS holdings_status_idx ON holdings (status);

-- ---------- 分时 K（按月分区） ----------
CREATE TABLE IF NOT EXISTS minute_bars (
  code        text NOT NULL,
  trade_date  date NOT NULL,
  hhmm        smallint NOT NULL,
  o           numeric(12, 3),
  h           numeric(12, 3),
  l           numeric(12, 3),
  c           numeric(12, 3),
  v           bigint,
  PRIMARY KEY (code, trade_date, hhmm)
) PARTITION BY RANGE (trade_date);

CREATE INDEX IF NOT EXISTS minute_bars_date_idx ON minute_bars (trade_date, code);

-- ---------- 四人账本（整日快照，保留 JSON 结构，便于兼容旧接口） ----------
CREATE TABLE IF NOT EXISTS auto_track (
  trade_date  date PRIMARY KEY,
  doc         jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------- 交易流水（谁 / 几点 / 什么价 / 多少股） ----------
CREATE TABLE IF NOT EXISTS trades (
  id          bigserial PRIMARY KEY,
  code        text NOT NULL,
  side        text NOT NULL CHECK (side IN ('buy', 'sell', 't_buy', 't_sell')),
  price       numeric(12, 4) NOT NULL,
  qty         integer NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  strategy    text,
  note        text
);
CREATE INDEX IF NOT EXISTS trades_code_at_idx ON trades (code, at DESC);

-- ---------- 键值（版本、迁移标记等） ----------
CREATE TABLE IF NOT EXISTS app_meta (
  k  text PRIMARY KEY,
  v  jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
