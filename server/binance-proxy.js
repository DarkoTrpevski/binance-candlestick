// server/binance-proxy.js (CommonJS) — updated to SIGN private REST requests
require("dotenv").config();
const express = require("express");
const WebSocket = require("ws");
const cors = require("cors");
const crypto = require("crypto");
const fetch = global.fetch || require("node-fetch"); // Node20 has global fetch, fallback if not

const API_KEY = process.env.BINANCE_API_KEY;
const API_SECRET = process.env.BINANCE_API_SECRET;
const REST_BASE =
  process.env.BINANCE_FAPI_BASE || "https://testnet.binancefuture.com";
const WS_BASE =
  process.env.BINANCE_FSTREAM_WS || "wss://fstream.binancefuture.com";
const PORT = Number(process.env.PROXY_PORT || 4000);

if (!API_KEY || !API_SECRET) {
  console.error(
    "Missing BINANCE_API_KEY / BINANCE_API_SECRET in env. Create .env or set env vars."
  );
  process.exit(1);
}

let listenKey = null;
let binanceWs = null;
let keepaliveTimer = null;
const sseClients = new Set();

// helper: sign query string with HMAC-SHA256
function sign(queryString, secret) {
  return crypto.createHmac("sha256", secret).update(queryString).digest("hex");
}

// helper: perform signed GET to futures REST endpoint (adds timestamp & signature)
async function signedGet(path, params = {}) {
  const timestamp = Date.now();
  const recvWindow = params.recvWindow || 5000;

  const qsParts = [];
  Object.keys(params).forEach((k) => {
    if (k === "recvWindow") return;
    if (params[k] !== undefined && params[k] !== null && params[k] !== "") {
      qsParts.push(`${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`);
    }
  });
  qsParts.push(`timestamp=${timestamp}`);
  if (recvWindow) qsParts.push(`recvWindow=${recvWindow}`);
  const qs = qsParts.join("&");

  const signature = sign(qs, API_SECRET);
  const url = `${REST_BASE}${path}?${qs}&signature=${signature}`;

  const res = await fetch(url, {
    method: "GET",
    headers: { "X-MBX-APIKEY": API_KEY },
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error(`Non-JSON response (${res.status}): ${text}`);
  }
  if (!res.ok) {
    // throw an informative error so upstream knows what happened
    const errMsg = json && json.msg ? json.msg : JSON.stringify(json);
    throw new Error(`Signed GET ${path} failed ${res.status}: ${errMsg}`);
  }
  return json;
}

async function createListenKey() {
  const url = `${REST_BASE}/fapi/v1/listenKey`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "X-MBX-APIKEY": API_KEY },
  });
  if (!resp.ok) {
    const txt = await resp.text();
    throw new Error(`listenKey POST failed: ${resp.status} ${txt}`);
  }
  const json = await resp.json();
  return json.listenKey;
}

async function keepaliveListenKey() {
  if (!listenKey) return;
  const url = `${REST_BASE}/fapi/v1/listenKey`;
  try {
    const resp = await fetch(url, {
      method: "PUT",
      headers: { "X-MBX-APIKEY": API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ listenKey }),
    });
    if (!resp.ok) {
      console.warn("listenKey keepalive failed", resp.status);
    }
  } catch (err) {
    console.warn("keepalive error", err.message);
  }
}

// Broadcast helpers
function broadcastJSON(obj) {
  const str = JSON.stringify(obj);
  for (const res of sseClients) {
    try {
      res.write(`data: ${str}\n\n`);
    } catch (e) {
      /* ignore */
    }
  }
}
function broadcastRaw(text) {
  for (const res of sseClients) {
    try {
      res.write(`data: ${text}\n\n`);
    } catch (e) {
      /* ignore */
    }
  }
}

// Fetch a full signed snapshot and broadcast it
async function fetchAndBroadcastSnapshot() {
  try {
    // signed calls
    const accJson = await signedGet("/fapi/v2/account", {});
    const balJson = await signedGet("/fapi/v2/balance", {});
    const posJson = await signedGet("/fapi/v2/positionRisk", {});

    // mark price (public)
    let markPrice = null;
    try {
      const mpr = await fetch(`${REST_BASE}/fapi/v1/ticker/price`);
      const mpj = await mpr.json();
      if (Array.isArray(mpj)) {
        const p = mpj.find((r) => r.symbol === "BTCUSDT") || mpj[0];
        markPrice = p ? Number(p.price) : null;
      } else if (mpj && mpj.price) {
        markPrice = Number(mpj.price);
      }
    } catch (e) {
      markPrice = null;
    }

    // aggregate
    const usdtRow = Array.isArray(balJson)
      ? balJson.find((b) => String(b.asset).toUpperCase() === "USDT")
      : null;
    const walletBalance = usdtRow
      ? Number(usdtRow.balance || 0)
      : accJson
      ? Number(accJson.totalWalletBalance || 0)
      : null;

    let totalInitialMargin = 0;
    let totalMaintMargin = 0;
    let totalUnrealizedProfit = 0;
    if (Array.isArray(posJson)) {
      posJson.forEach((p) => {
        totalInitialMargin += Number(p.initialMargin || 0);
        totalMaintMargin += Number(p.maintMargin || 0);
        totalUnrealizedProfit += Number(p.unRealizedProfit || 0);
      });
    } else if (accJson) {
      totalInitialMargin = Number(accJson.totalInitialMargin || 0);
      totalMaintMargin = Number(accJson.totalMaintMargin || 0);
      totalUnrealizedProfit = Number(accJson.totalUnrealizedProfit || 0);
    }

    const marginBalance =
      walletBalance != null
        ? Number((walletBalance - (totalInitialMargin || 0)).toFixed(8))
        : null;
    const marginRatio = marginBalance
      ? (totalMaintMargin / Math.max(1e-12, marginBalance)) * 100
      : null;

    const payload = {
      event: "SNAPSHOT",
      aggregated: {
        walletBalance,
        totalInitialMargin,
        totalMaintMargin,
        totalUnrealizedProfit,
        marginBalance,
        marginRatio,
      },
      account: accJson || null,
      balance: balJson || null,
      positionRisk: posJson || null,
      markPrice,
      serverTime: Date.now(),
    };

    broadcastJSON(payload);
    return payload;
  } catch (err) {
    console.warn(
      "fetchAndBroadcastSnapshot error",
      err && err.message ? err.message : err
    );
    return null;
  }
}

// start user stream: create listenKey (if needed) and open user-data WS
async function startUserStream() {
  try {
    if (!listenKey) {
      listenKey = await createListenKey();
      console.log("got listenKey", listenKey);
    }

    if (binanceWs) {
      try {
        binanceWs.terminate();
      } catch (e) {}
      binanceWs = null;
    }

    const wsUrl = `${WS_BASE}/ws/${listenKey}`;
    console.log("connecting to binance user ws", wsUrl);
    binanceWs = new WebSocket(wsUrl);

    binanceWs.on("open", () => {
      console.log("connected to binance user stream");
    });

    binanceWs.on("message", async (msg) => {
      let parsed;
      try {
        parsed = JSON.parse(msg.toString());
      } catch (e) {
        parsed = null;
      }

      const needAccountRefresh =
        parsed &&
        (parsed.e === "ACCOUNT_UPDATE" ||
          parsed.e === "ORDER_TRADE_UPDATE" ||
          parsed.e === "OUTBOUND_ACCOUNT_POSITION");

      if (needAccountRefresh) {
        try {
          // when user event arrives, fetch signed snapshot and broadcast
          await fetchAndBroadcastSnapshot();
        } catch (err) {
          console.warn(
            "error fetching account snapshot after ws event",
            err.message || err
          );
        }
      } else {
        // optionally forward raw events
        broadcastRaw(msg.toString());
      }
    });

    binanceWs.on("close", (code, reason) => {
      console.warn(
        "binance ws closed",
        code,
        reason && reason.toString && reason.toString()
      );
      setTimeout(
        () =>
          startUserStream().catch((e) => console.error("reconnect error", e)),
        2000
      );
    });

    binanceWs.on("error", (err) => {
      console.error("binance ws error", err?.message || err);
    });

    if (keepaliveTimer) clearInterval(keepaliveTimer);
    keepaliveTimer = setInterval(keepaliveListenKey, 30 * 60 * 1000); // keep listenKey alive
  } catch (err) {
    console.error("startUserStream error", err.message || err);
    setTimeout(() => startUserStream().catch((e) => console.error(e)), 5000);
  }
}

// Express SSE app
const app = express();
app.use(cors());

app.get("/start", async (req, res) => {
  try {
    if (!listenKey) {
      listenKey = await createListenKey();
      await startUserStream();
    }
    res.json({ ok: true, listenKey });
  } catch (e) {
    res.status(500).json({ ok: false, message: e.message });
  }
});

app.get("/stream", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders && res.flushHeaders();

  // hello ping
  res.write(`data: ${JSON.stringify({ hello: Date.now() })}\n\n`);
  sseClients.add(res);

  // immediately send snapshot so the client doesn't need to wait for events
  fetchAndBroadcastSnapshot().catch((e) => {
    /* already logged */
  });

  req.on("close", () => {
    sseClients.delete(res);
  });
});

app.listen(PORT, () => {
  console.log(`Binance proxy SSE server listening on http://localhost:${PORT}`);
  startUserStream().catch((e) =>
    console.error("startUserStream init error", e)
  );
});

// Optional periodic broadcast for testing (use with care; set env BROADCAST_INTERVAL_MS)
const BROADCAST_INTERVAL_MS = Number(process.env.BROADCAST_INTERVAL_MS || 0);
if (BROADCAST_INTERVAL_MS > 0) {
  console.log("Periodic snapshot broadcast every", BROADCAST_INTERVAL_MS, "ms");
  setInterval(() => {
    fetchAndBroadcastSnapshot().catch((e) =>
      console.warn("periodic snapshot error", e && e.message)
    );
  }, BROADCAST_INTERVAL_MS);
}
