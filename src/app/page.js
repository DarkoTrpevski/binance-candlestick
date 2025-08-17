// app/page.jsx
import React from "react";
import CandlesChart from "@src/components/CandlesChart";
import TradePanel from "@src/components/TradePanel";

export default function Page() {
  return (
    <main style={{ padding: 0 }}>
      <header style={{ padding: 16 }}>
        <h1 style={{ margin: 0, color: "#e6eef8", fontSize: 20 }}>
          Market Candles — Dark
        </h1>
        <p style={{ margin: "6px 0 0", color: "#94a3b8" }}>
          Live BTC/ETH/SOL candles (1m,5m,15m,30m,1h,1d) — magnet and footer
          overlay.
        </p>
      </header>

      <div className="app-container">
        <div className="left-column">
          <CandlesChart
            initialSymbol="BTCUSDT"
            initialInterval="1m"
            maxBars={3000}
          />
        </div>

        <aside className="right-sidebar" style={{ overflowY: "auto" }}>
          <TradePanel symbol="BTCUSDT" />
        </aside>
      </div>
    </main>
  );
}
