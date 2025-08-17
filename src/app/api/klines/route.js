// app/api/klines/route.js
import { NextResponse } from "next/server";

/**
 * GET params:
 *  - symbol (e.g. BTCUSDT)
 *  - interval (1m,5m,15m,30m,1h,1d)
 *  - limit (bars to fetch, default 3000)
 *
 * Returns an array of Binance kline arrays.
 */

export async function GET(request) {
  try {
    const url = new URL(request.url);
    const symbol = (url.searchParams.get("symbol") || "BTCUSDT").toUpperCase();
    const interval = url.searchParams.get("interval") || "1m";
    let limit = parseInt(url.searchParams.get("limit") || "3000", 10);
    if (isNaN(limit) || limit <= 0) limit = 3000;
    // safety cap
    limit = Math.min(limit, 3000);

    // map interval to milliseconds
    const intervalMap = {
      "1m": 60_000,
      "5m": 5 * 60_000,
      "15m": 15 * 60_000,
      "30m": 30 * 60_000,
      "1h": 60 * 60_000,
      "1d": 24 * 60 * 60_000,
    };
    const intervalMs = intervalMap[interval] ?? 60_000;

    const results = [];
    const binanceBase = "https://api.binance.com/api/v3/klines";
    const totalNeeded = limit;
    let fetched = 0;

    // Start at now - totalNeeded * intervalMs (older time)
    let startTime = Date.now() - totalNeeded * intervalMs;

    // Binance max limit per call is 1000
    while (fetched < totalNeeded) {
      const fetchLimit = Math.min(1000, totalNeeded - fetched);
      const params = new URLSearchParams({
        symbol,
        interval,
        startTime: String(startTime),
        limit: String(fetchLimit),
      });

      const resp = await fetch(`${binanceBase}?${params.toString()}`);
      if (!resp.ok) {
        const text = await resp.text();
        return NextResponse.json(
          { error: "Binance returned error", status: resp.status, body: text },
          { status: 502 }
        );
      }
      const chunk = await resp.json();
      if (!Array.isArray(chunk) || chunk.length === 0) break;

      results.push(...chunk);

      fetched += chunk.length;
      const lastOpenTime = chunk[chunk.length - 1][0]; // in ms
      // next startTime is lastOpenTime + intervalMs
      startTime = lastOpenTime + intervalMs;

      // safety break - avoid infinite loops
      if (chunk.length === 0) break;
    }

    // Return the most recent `totalNeeded` entries (Binance returns ascending by time)
    const sliced = results.slice(-totalNeeded);

    return NextResponse.json(sliced, { status: 200 });
  } catch (err) {
    console.error(err);
    return NextResponse.json(
      { error: "internal", message: String(err) },
      { status: 500 }
    );
  }
}
