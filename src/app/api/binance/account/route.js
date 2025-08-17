// app/api/binance/account/route.js
import crypto from "crypto";

/**
 * Server-side Next API route that fetches Binance Futures Testnet account data
 * Uses BINANCE_API_KEY and BINANCE_API_SECRET from process.env (NO secrets on client)
 *
 * Returns aggregated JSON:
 * {
 *   aggregated: { walletBalance, availableBalance, totalMaintMargin, totalUnrealizedProfit, marginBalance, marginRatio },
 *   balance: [...],
 *   account: {...},
 *   positionRisk: [...],
 *   markPrice: <number>
 * }
 */

const FAPI_BASE = "https://testnet.binancefuture.com"; // testnet base

function sign(queryString, secret) {
  return crypto.createHmac("sha256", secret).update(queryString).digest("hex");
}

async function signedGet(path, apiKey, apiSecret, params = {}) {
  const timestamp = Date.now();
  const recvWindow = params.recvWindow || 5000;

  // build query string
  const qsParts = [];
  Object.keys(params).forEach((k) => {
    if (k === "recvWindow") return; // already handled below
    if (params[k] !== undefined && params[k] !== null && params[k] !== "") {
      qsParts.push(`${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`);
    }
  });
  qsParts.push(`timestamp=${timestamp}`);
  if (recvWindow) qsParts.push(`recvWindow=${recvWindow}`);
  const qs = qsParts.join("&");

  const signature = sign(qs, apiSecret);
  const url = `${FAPI_BASE}${path}?${qs}&signature=${signature}`;

  const res = await fetch(url, {
    headers: { "X-MBX-APIKEY": apiKey },
    method: "GET",
  });
  const text = await res.text();
  try {
    return { ok: res.ok, status: res.status, json: JSON.parse(text) };
  } catch (e) {
    return { ok: res.ok, status: res.status, json: text };
  }
}

export async function GET(req) {
  const apiKey = process.env.BINANCE_API_KEY;
  const apiSecret = process.env.BINANCE_API_SECRET;
  const url = new URL(req.url);
  const symbol = url.searchParams.get("symbol") || ""; // optional symbol
  if (!apiKey || !apiSecret) {
    return new Response(
      JSON.stringify({
        error: "Missing BINANCE_API_KEY or BINANCE_API_SECRET in env",
      }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }
    );
  }

  try {
    // 1) Get account info (signed)
    const accountRes = await signedGet("/fapi/v2/account", apiKey, apiSecret, {
      recvWindow: 5000,
    });
    if (!accountRes.ok) {
      return new Response(
        JSON.stringify({
          error: "Failed to fetch account",
          detail: accountRes.json,
        }),
        {
          status: 502,
          headers: { "Content-Type": "application/json" },
        }
      );
    }
    const account = accountRes.json;

    // 2) Get balances (signed) - returns array of balances including USDT
    const balanceRes = await signedGet("/fapi/v2/balance", apiKey, apiSecret, {
      recvWindow: 5000,
    });
    if (!balanceRes.ok) {
      return new Response(
        JSON.stringify({
          error: "Failed to fetch balance",
          detail: balanceRes.json,
        }),
        {
          status: 502,
          headers: { "Content-Type": "application/json" },
        }
      );
    }
    const balance = balanceRes.json;

    // 3) Get position risk for a symbol (signed). If symbol is not provided, returns all positions.
    const posParams = symbol ? { symbol } : {};
    const posRes = await signedGet(
      "/fapi/v2/positionRisk",
      apiKey,
      apiSecret,
      posParams
    );
    if (!posRes.ok) {
      // keep going, but include error
      // posRes.json contains the error
    }
    const positionRisk = posRes.ok ? posRes.json : null;

    // 4) Get mark price (public endpoint) using fapi/v1/ticker/price (testnet)
    let markPrice = null;
    try {
      const mpUrl = `${FAPI_BASE}/fapi/v1/ticker/price${
        symbol ? `?symbol=${encodeURIComponent(symbol)}` : ""
      }`;
      const mpResp = await fetch(mpUrl);
      const mpJson = await mpResp.json();
      // if symbol provided we get {symbol, price}; else array of prices - pick symbol
      if (symbol && mpJson && mpJson.price) {
        markPrice = parseFloat(mpJson.price);
      } else if (!symbol && Array.isArray(mpJson) && mpJson.length) {
        // fallback: find BTCUSDT if present
        const p = mpJson.find((p) => p.symbol === "BTCUSDT") || mpJson[0];
        markPrice = p ? parseFloat(p.price) : null;
      }
    } catch (e) {
      // ignore mark price error
    }

    // 5) Extract aggregated values (look for USDT row in balance)
    let walletBalance = null;
    let availableBalance = null;
    if (Array.isArray(balance)) {
      const usdt = balance.find(
        (b) => String(b.asset).toUpperCase() === "USDT"
      );
      if (usdt) {
        walletBalance = parseFloat(usdt.balance || 0);
        availableBalance = parseFloat(
          usdt.availableBalance || usdt.crossWalletBalance || 0
        );
      }
    }

    // account object may contain totals depending on mode
    let totalMaintMargin = null;
    let totalUnrealizedProfit = null;
    let totalMarginBalance = null;
    // try multiple field names safely
    if (account) {
      totalMaintMargin =
        parseFloat(
          account.totalMaintMargin ?? account.totalMaintMarginBalance ?? 0
        ) || 0;
      totalUnrealizedProfit =
        parseFloat(
          account.totalUnrealizedProfit ?? account.totalUnRealizedProfit ?? 0
        ) || 0;
      totalMarginBalance =
        parseFloat(
          account.totalMarginBalance ?? account.totalMaintMarginBalance ?? 0
        ) || null;
    }

    // If above parsing failed, fallback to compute from positionRisk if present
    if (
      (!totalMaintMargin || totalMaintMargin === 0) &&
      Array.isArray(positionRisk)
    ) {
      totalMaintMargin = positionRisk.reduce(
        (acc, p) => acc + (parseFloat(p.maintMargin) || 0),
        0
      );
      totalUnrealizedProfit = positionRisk.reduce(
        (acc, p) => acc + (parseFloat(p.unRealizedProfit) || 0),
        0
      );
    }

    // marginBalance = walletBalance - initialMargin used (estimate). For a safer fallback, use account.totalInitialMargin if present
    let totalInitialMargin = null;
    if (
      account &&
      (account.totalInitialMargin || account.totalInitialMarginBalance)
    ) {
      totalInitialMargin = parseFloat(
        account.totalInitialMargin ?? account.totalInitialMarginBalance ?? 0
      );
    } else if (Array.isArray(positionRisk)) {
      totalInitialMargin = positionRisk.reduce(
        (acc, p) => acc + (parseFloat(p.initialMargin) || 0),
        0
      );
    }
    const marginBalance =
      walletBalance != null && totalInitialMargin != null
        ? Number((walletBalance - totalInitialMargin).toFixed(8))
        : null;

    // margin ratio (estimate) = (totalMaintMargin) / (marginBalance) * 100  (if marginBalance >0)
    const marginRatio = marginBalance
      ? (totalMaintMargin / Math.max(1e-12, marginBalance)) * 100
      : null;

    const aggregated = {
      walletBalance,
      availableBalance,
      totalMaintMargin: totalMaintMargin ?? 0,
      totalUnrealizedProfit: totalUnrealizedProfit ?? 0,
      totalInitialMargin: totalInitialMargin ?? 0,
      marginBalance,
      marginRatio,
    };

    const payload = {
      aggregated,
      balance,
      account,
      positionRisk,
      markPrice,
      serverTime: Date.now(),
    };

    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("binance/account error", err);
    return new Response(
      JSON.stringify({ error: "server error", detail: err.message }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }
    );
  }
}
