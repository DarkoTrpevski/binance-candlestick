// components/TradePanel.jsx
"use client";

import React, { useEffect, useState } from "react";

export default function TradePanel({ symbol = "BTCUSDT" }) {
  const [payload, setPayload] = useState(null);
  const [loading, setLoading] = useState(false);
  const [side, setSide] = useState("BUY");
  const [leverage, setLeverage] = useState(20);
  const [entryPrice, setEntryPrice] = useState("");
  const [takeProfit, setTakeProfit] = useState("");
  const [stopLoss, setStopLoss] = useState("");
  const [size, setSize] = useState("");
  const [notes, setNotes] = useState("");

  async function fetchAccount() {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/binance/account?symbol=${encodeURIComponent(symbol)}`
      );
      if (!res.ok) {
        const txt = await res.text();
        throw new Error(txt || "Failed to fetch account");
      }
      const json = await res.json();
      setPayload(json);
      // seed entry price to markPrice if empty
      if (json.markPrice && !entryPrice) {
        setEntryPrice(json.markPrice.toFixed(2));
      }
    } catch (err) {
      console.error(err);
      setNotes(String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchAccount();
    // refresh every 6 seconds so unrealized pnl updates
    const iv = setInterval(fetchAccount, 6000);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol]);

  // Derived values
  const mark = payload?.markPrice ?? null;
  const accountBalance = payload?.aggregated?.walletBalance ?? null;
  const marginBalance = payload?.aggregated?.marginBalance ?? null;
  const maintenance = payload?.aggregated?.totalMaintMargin ?? 0;
  const unrealized = payload?.aggregated?.totalUnrealizedProfit ?? 0;

  // simple position cost & pnl
  const entry = Number(entryPrice) || 0;
  const sz = Number(size) || 0;
  const notional = entry * sz;
  const requiredInitialMargin = leverage > 0 ? notional / leverage : 0; // in quote currency
  const estimatedUnrealizedPnl = mark
    ? (mark - entry) * sz * (side === "BUY" ? 1 : -1)
    : 0;

  function fmt(n, d = 2) {
    if (!isFinite(n)) return "—";
    return Number(n).toLocaleString(undefined, {
      maximumFractionDigits: d,
      minimumFractionDigits: 0,
    });
  }

  return (
    <div style={{ padding: 6, boxSizing: "border-box", color: "var(--text)" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          marginBottom: 8,
        }}
      >
        <div style={{ fontWeight: 700 }}>Trade</div>
        <div style={{ marginLeft: "auto", color: "var(--muted)" }}>
          {symbol}
        </div>
      </div>

      <div style={{ display: "grid", gap: 8 }}>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            onClick={() => setSide("BUY")}
            style={{
              flex: 1,
              padding: 8,
              borderRadius: 6,
              borderWidth: "1px",
              borderStyle: "solid",
              borderColor:
                side === "BUY" ? "var(--green)" : "rgba(255,255,255,0.06)",
              background: side === "BUY" ? "var(--green)" : "transparent",
              color: side === "BUY" ? "#000" : "var(--text)",
            }}
          >
            Buy / Long
          </button>
          <button
            onClick={() => setSide("SELL")}
            style={{
              flex: 1,
              padding: 8,
              borderRadius: 6,
              borderWidth: "1px",
              borderStyle: "solid",
              borderColor:
                side === "SELL" ? "var(--red)" : "rgba(255,255,255,0.06)",
              background: side === "SELL" ? "var(--red)" : "transparent",
              color: side === "SELL" ? "#000" : "var(--text)",
            }}
          >
            Sell / Short
          </button>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <label style={{ minWidth: 75, color: "var(--muted)" }}>
            Leverage
          </label>
          <input
            type="number"
            min={1}
            value={leverage}
            onChange={(e) => setLeverage(Number(e.target.value || 1))}
            style={{
              flex: 1,
              padding: 8,
              borderRadius: 6,
              borderWidth: "1px",
              borderStyle: "solid",
              borderColor: "rgba(255,255,255,0.06)",
              background: "transparent",
              color: "var(--text)",
            }}
          />
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <label style={{ minWidth: 75, color: "var(--muted)" }}>Entry</label>
          <input
            value={entryPrice}
            onChange={(e) => setEntryPrice(e.target.value)}
            placeholder={mark ? fmt(mark, 2) : "—"}
            style={{
              flex: 1,
              padding: 8,
              borderRadius: 6,
              borderWidth: "1px",
              borderStyle: "solid",
              borderColor: "rgba(255,255,255,0.06)",
              background: "transparent",
              color: "var(--text)",
            }}
          />
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <label style={{ minWidth: 75, color: "var(--muted)" }}>TP</label>
          <input
            value={takeProfit}
            onChange={(e) => setTakeProfit(e.target.value)}
            style={{
              flex: 1,
              padding: 8,
              borderRadius: 6,
              borderWidth: "1px",
              borderStyle: "solid",
              borderColor: "rgba(255,255,255,0.06)",
              background: "transparent",
              color: "var(--text)",
            }}
          />
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <label style={{ minWidth: 75, color: "var(--muted)" }}>SL</label>
          <input
            value={stopLoss}
            onChange={(e) => setStopLoss(e.target.value)}
            style={{
              flex: 1,
              padding: 8,
              borderRadius: 6,
              borderWidth: "1px",
              borderStyle: "solid",
              borderColor: "rgba(255,255,255,0.06)",
              background: "transparent",
              color: "var(--text)",
            }}
          />
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <label style={{ minWidth: 75, color: "var(--muted)" }}>Size</label>
          <input
            value={size}
            onChange={(e) => setSize(e.target.value)}
            placeholder="base asset qty (e.g. 0.01)"
            style={{
              flex: 1,
              padding: 8,
              borderRadius: 6,
              borderWidth: "1px",
              borderStyle: "solid",
              borderColor: "rgba(255,255,255,0.06)",
              background: "transparent",
              color: "var(--text)",
            }}
          />
        </div>

        {/* Summary box */}
        <div
          style={{
            padding: 10,
            borderRadius: 8,
            background: "rgba(255,255,255,0.02)",
            borderWidth: "1px",
            borderStyle: "solid",
            borderColor: "rgba(255,255,255,0.03)",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              marginBottom: 6,
            }}
          >
            <div style={{ color: "var(--muted)" }}>Cost to open</div>
            <div>{fmt(requiredInitialMargin, 2)} USDT</div>
          </div>

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              marginBottom: 6,
            }}
          >
            <div style={{ color: "var(--muted)" }}>Account Balance</div>
            <div>
              {accountBalance != null ? `${fmt(accountBalance, 2)} USDT` : "—"}
            </div>
          </div>

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              marginBottom: 6,
            }}
          >
            <div style={{ color: "var(--muted)" }}>Margin Balance</div>
            <div>
              {marginBalance != null ? `${fmt(marginBalance, 2)} USDT` : "—"}
            </div>
          </div>

          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <div style={{ color: "var(--muted)" }}>Maintenance Margin</div>
            <div>{fmt(maintenance, 2)} USDT</div>
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button
            onClick={() => {
              // simulate open (for now)
              alert(
                "Simulated order placement (server-side signing required to actually place order)."
              );
            }}
            style={{
              flex: 1,
              padding: 10,
              borderRadius: 6,
              background: side === "BUY" ? "var(--green)" : "var(--red)",
              color: "#000",
              fontWeight: 700,
            }}
          >
            {side === "BUY" ? "Buy / Long" : "Sell / Short"}
          </button>
          <button
            onClick={fetchAccount}
            style={{
              padding: 10,
              borderRadius: 6,
              background: "transparent",
              borderWidth: "1px",
              borderStyle: "solid",
              borderColor: "rgba(255,255,255,0.06)",
              color: "var(--muted)",
            }}
          >
            Refresh
          </button>
        </div>

        <div style={{ color: "var(--muted)", fontSize: 13 }}>
          <div>Mark Price: {mark ? `${fmt(mark, 2)} USDT` : "—"}</div>
          <div>
            Unrealized P&L:{" "}
            <span
              style={{
                color:
                  estimatedUnrealizedPnl >= 0 ? "var(--green)" : "var(--red)",
              }}
            >
              {fmt(estimatedUnrealizedPnl, 2)} USDT
            </span>
          </div>
        </div>

        {notes ? (
          <div style={{ color: "var(--muted)", fontSize: 12 }}>{notes}</div>
        ) : null}
      </div>

      {loading ? (
        <div style={{ marginTop: 8, color: "var(--muted)" }}>Loading...</div>
      ) : null}
    </div>
  );
}
