// components/TradePanel.jsx
"use client";

import React, { useEffect, useRef, useState } from "react";

// async function fetchAccount() {
//   setLoading(true);
//   try {
//     const res = await fetch(
//       `/api/binance/account?symbol=${encodeURIComponent(symbol)}`
//     );
//     if (!res.ok) {
//       const txt = await res.text();
//       throw new Error(txt || "Failed to fetch account");
//     }
//     const json = await res.json();
//     setPayload(json);
//     // seed entry price to markPrice if empty
//     if (json.markPrice && !entryPrice) {
//       setEntryPrice(json.markPrice.toFixed(2));
//     }
//   } catch (err) {
//     console.error(err);
//     setNotes(String(err));
//   } finally {
//     setLoading(false);
//   }
// }

// useEffect(() => {
//   fetchAccount();
//   // refresh every 6 seconds so unrealized pnl updates
//   const iv = setInterval(fetchAccount, 6000);
//   return () => clearInterval(iv);
//   // eslint-disable-next-line react-hooks/exhaustive-deps
// }, [symbol]);

/**
 * TradePanel (SSE + live markPrice WS) - BTCUSDT only
 *
 * Features:
 * - SSE subscription to server proxy (account snapshots)
 * - Live mark price via WebSocket (BTCUSDT@markPrice)
 * - Entry price auto-follow of mark price unless user manually edits (manual override with "Sync" button)
 * - Leverage selection opened via a modal (button -> modal). Modal has slider, +/- and presets and Confirm.
 *
 * IMPORTANT: This component only simulates order submission. To actually place orders, implement a server-side
 * signed POST endpoint that calls Binance testnet futures API (never expose secret to client).
 *
 * HOW TO USE:
 * - Place file at components/TradePanel.jsx and import in page. Ensure server proxy at http://localhost:4000/stream is running.
 */

/**
 * TradePanel (SSE + 2x markPrice WS)
 *
 * - Maintains two separate markPrice values:
 *     - markPriceTestnet  <- from testnet futures public mark-price stream
 *     - markPriceMainnet  <- from mainnet futures public mark-price stream
 *
 * - User picks which source feeds the Entry auto-follow via "Entry price source".
 *   Entry auto-follow updates the Entry price live while the user hasn't manually edited Entry.
 *
 * - All derived calculations (cost, requiredInitialMargin) use the Entry price (or mark if user chooses).
 *
 * Important notes:
 * - Mark Price is the exchange "fair" price used for PnL/liquidation. Last-trade/klines are different.
 * - The component still expects your server-side SSE proxy to be running for account snapshots.
 */

// SSE endpoint (proxy)
const SSE_URL = "http://localhost:4000/stream";

// Public WS endpoints (mark-price). We open both streams so you can compare testnet vs mainnet.
const MARK_WS_TESTNET = "wss://fstream.binancefuture.com/ws/btcusdt@markPrice"; // testnet futures public stream (used earlier)
const MARK_WS_MAINNET = "wss://fstream.binance.com/ws/btcusdt@markPrice"; // mainnet mark price stream

function fmt(n, d = 2) {
  if (n == null || Number.isNaN(Number(n))) return "—";
  const v = Number(n);
  if (!isFinite(v)) return "—";
  return v.toLocaleString(undefined, { maximumFractionDigits: d });
}

export default function TradePanel({ symbol = "BTCUSDT" }) {
  // SSE snapshot
  const [sseStatus, setSseStatus] = useState("disconnected"); // connecting | connected | error
  const [snapshot, setSnapshot] = useState(null);
  const [lastUpdateAt, setLastUpdateAt] = useState(null);

  // Two distinct mark prices (separate sources)
  const [markPriceTestnet, setMarkPriceTestnet] = useState(null);
  const [markPriceMainnet, setMarkPriceMainnet] = useState(null);

  // Which source should feed the Entry auto-follow? 'testnet' | 'mainnet'
  const [entrySource, setEntrySource] = useState("testnet");

  // Entry auto-follow behaviour
  const [entryPrice, setEntryPrice] = useState("");
  const [manualEntry, setManualEntry] = useState(false);

  // trade inputs etc.
  const [leverage, setLeverage] = useState(20);
  const [size, setSize] = useState("");
  const [takeProfit, setTakeProfit] = useState("");
  const [stopLoss, setStopLoss] = useState("");
  const [side, setSide] = useState("BUY");

  // UI & modal
  const [showLeverageModal, setShowLeverageModal] = useState(false);
  const [tempLeverage, setTempLeverage] = useState(leverage);

  // refs for sockets
  const esRef = useRef(null);
  const wsTestRef = useRef(null);
  const wsMainRef = useRef(null);
  const reconnectTestRef = useRef({ attempts: 0, timer: null });
  const reconnectMainRef = useRef({ attempts: 0, timer: null });

  // --- SSE: account snapshots ---
  useEffect(() => {
    setSseStatus("connecting");
    const es = new EventSource(SSE_URL);
    esRef.current = es;

    es.onopen = () => {
      setSseStatus("connected");
    };

    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data && data.aggregated) {
          setSnapshot(data);
          setLastUpdateAt(new Date());
          // seed entry from snapshot.markPrice only if user did not manually edit entry
          // prefer snapshot.markPrice, and only set if manualEntry === false
          if (!manualEntry && data.markPrice != null) {
            setEntryPrice(Number(data.markPrice).toFixed(2));
          }
        } else if (data && data.markPrice != null) {
          // fallback small updates
          if (!manualEntry) setEntryPrice(Number(data.markPrice).toFixed(2));
        }
      } catch (e) {
        /* ignore heartbeat */
      }
    };

    es.onerror = () => {
      setSseStatus("error");
    };

    return () => {
      try {
        es.close();
      } catch (e) {}
      esRef.current = null;
      setSseStatus("disconnected");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- Helper for WS connect/reconnect ---
  function connectWithBackoff(url, onMsg, onOpen, refObj, reconnectRef) {
    function scheduleReconnect() {
      reconnectRef.current.attempts = (reconnectRef.current.attempts || 0) + 1;
      const attempts = reconnectRef.current.attempts;
      const backoff = Math.min(30000, 500 * 2 ** attempts);
      reconnectRef.current.timer = setTimeout(() => {
        connect();
      }, backoff);
    }
    function connect() {
      if (reconnectRef.current.timer) {
        clearTimeout(reconnectRef.current.timer);
        reconnectRef.current.timer = null;
      }
      try {
        const ws = new WebSocket(url);
        refObj.current = ws;
        ws.onopen = () => {
          reconnectRef.current.attempts = 0;
          if (onOpen) onOpen();
        };
        ws.onmessage = (evt) => {
          if (onMsg) {
            try {
              onMsg(evt.data);
            } catch (e) {
              /* ignore parse */
            }
          }
        };
        ws.onclose = () => {
          scheduleReconnect();
        };
        ws.onerror = (err) => {
          try {
            ws.close();
          } catch (e) {}
        };
      } catch (e) {
        scheduleReconnect();
      }
    }
    connect();
    return () => {
      if (reconnectRef.current.timer) clearTimeout(reconnectRef.current.timer);
      try {
        if (refObj.current) refObj.current.close();
      } catch (e) {}
      refObj.current = null;
    };
  }

  // --- MARK PRICE TESTNET WS ---
  useEffect(() => {
    const cleanup = connectWithBackoff(
      MARK_WS_TESTNET,
      // onMsg
      (raw) => {
        try {
          const p = JSON.parse(raw);
          // mark price messages usually contain .p
          const priceStr = p.p ?? p.markPrice ?? null;
          if (priceStr != null) {
            const v = Number(priceStr);
            if (!Number.isNaN(v)) {
              setMarkPriceTestnet(v);
              // if entry source currently testnet and user not manual, update entry
              if (!manualEntry && entrySource === "testnet") {
                setEntryPrice(v.toFixed(2));
              }
            }
          }
        } catch (e) {
          /* ignore */
        }
      },
      // onOpen
      () => {
        /* console.info('testnet mark ws open') */
      },
      wsTestRef,
      reconnectTestRef
    );
    return cleanup;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manualEntry, entrySource]);

  // --- MARK PRICE MAINNET WS ---
  useEffect(() => {
    const cleanup = connectWithBackoff(
      MARK_WS_MAINNET,
      (raw) => {
        try {
          const p = JSON.parse(raw);
          const priceStr = p.p ?? p.markPrice ?? null;
          if (priceStr != null) {
            const v = Number(priceStr);
            if (!Number.isNaN(v)) {
              setMarkPriceMainnet(v);
              if (!manualEntry && entrySource === "mainnet") {
                setEntryPrice(v.toFixed(2));
              }
            }
          }
        } catch (e) {
          /* ignore */
        }
      },
      () => {
        /* console.info('mainnet mark ws open') */
      },
      wsMainRef,
      reconnectMainRef
    );
    return cleanup;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manualEntry, entrySource]);

  // --- UI helpers and derived values ---
  const aggregated = snapshot?.aggregated ?? null;
  const account = snapshot?.account ?? null;
  const balanceArr = snapshot?.balance ?? null;
  const positionRisk = snapshot?.positionRisk ?? null;

  // wallet (prefer aggregated.walletBalance, fallback)
  const walletBalance =
    aggregated?.walletBalance ??
    (account?.totalWalletBalance
      ? Number(account.totalWalletBalance)
      : Array.isArray(balanceArr)
      ? Number(
          (
            balanceArr.find((b) => String(b.asset).toUpperCase() === "USDT") ||
            {}
          ).balance
        )
      : null);

  const marginBalance =
    aggregated?.marginBalance ??
    (account?.totalMarginBalance ? Number(account.totalMarginBalance) : null);
  const maintenance = aggregated?.totalMaintMargin ?? 0;

  // BTCUSDT position (defensive)
  function findPosition(sym) {
    const s = (sym || "BTCUSDT").toUpperCase();
    if (Array.isArray(positionRisk)) {
      return (
        positionRisk.find((p) => String(p.symbol).toUpperCase() === s) || null
      );
    }
    if (Array.isArray(account?.positions)) {
      return (
        account.positions.find((p) => String(p.symbol).toUpperCase() === s) ||
        null
      );
    }
    return null;
  }
  const myPos = findPosition("BTCUSDT");
  const posAmt = myPos ? Number(myPos.positionAmt || 0) : 0;
  const posEntry = myPos ? Number(myPos.entryPrice || 0) : 0;
  const posUnrealized = myPos
    ? Number(myPos.unRealizedProfit ?? myPos.unrealizedProfit ?? 0)
    : 0;

  // Entry numeric & cost calculations
  const entryNum = Number(
    entryPrice ||
      (entrySource === "testnet" ? markPriceTestnet : markPriceMainnet) ||
      0
  );
  const sizeNum = Number(size || 0);
  const notional = entryNum * sizeNum;
  const requiredInitialMargin = leverage > 0 ? notional / leverage : 0;

  // --- Handlers ---
  function onEntryChange(e) {
    setEntryPrice(e.target.value);
    setManualEntry(true); // user edited, toggle manual mode
  }
  function onSyncEntryToSource() {
    const v = entrySource === "testnet" ? markPriceTestnet : markPriceMainnet;
    if (v != null) {
      setEntryPrice(Number(v).toFixed(2));
      setManualEntry(false); // re-enable auto-follow
    }
  }

  // Leverage modal handlers
  function openLeverageModal() {
    setTempLeverage(leverage);
    setShowLeverageModal(true);
  }
  function confirmLeverage() {
    setLeverage(Number(tempLeverage));
    setShowLeverageModal(false);
  }
  function closeLeverageModal() {
    setShowLeverageModal(false);
  }

  // Simulate submit (explanation inside)
  function onSubmitSimulate() {
    const payload = {
      symbol: "BTCUSDT",
      side,
      type: "MARKET",
      quantity: sizeNum,
      leverage,
      entryPrice: entryNum,
      takeProfit: takeProfit ? Number(takeProfit) : undefined,
      stopLoss: stopLoss ? Number(stopLoss) : undefined,
      // NOTE: server must validate and sign/POST to /fapi/v1/order
    };
    alert("Simulated order payload:\n" + JSON.stringify(payload, null, 2));
  }

  // --- Render UI ---
  return (
    <div
      style={{
        padding: 12,
        color: "var(--text)",
        boxSizing: "border-box",
        width: "100%",
      }}
    >
      <div
        style={{
          display: "flex",
          gap: 8,
          alignItems: "center",
          marginBottom: 8,
        }}
      >
        <div style={{ fontWeight: 700 }}>Trade</div>
        <div style={{ marginLeft: "auto", color: "var(--muted)" }}>
          {symbol}
        </div>
      </div>

      <div
        style={{
          display: "flex",
          gap: 8,
          alignItems: "center",
          marginBottom: 10,
        }}
      >
        <div
          style={{
            padding: "4px 8px",
            borderRadius: 6,
            borderWidth: "1px",
            borderStyle: "solid",
            borderColor: "rgba(255,255,255,0.04)",
            background:
              sseStatus === "connected"
                ? "rgba(16,185,129,0.06)"
                : "transparent",
            color: sseStatus === "connected" ? "var(--green)" : "var(--muted)",
          }}
        >
          {sseStatus}
        </div>

        <div style={{ color: "var(--muted)", fontSize: 12 }}>
          Last: {lastUpdateAt ? lastUpdateAt.toLocaleTimeString() : "never"}
        </div>

        <div
          style={{
            marginLeft: "auto",
            display: "flex",
            gap: 8,
            alignItems: "center",
          }}
        >
          <div style={{ color: "var(--muted)", fontSize: 12 }}>
            Mark (test):
          </div>
          <div style={{ fontWeight: 700 }}>
            {markPriceTestnet ? fmt(markPriceTestnet, 2) : "—"}
          </div>
          <div style={{ width: 12 }} />
          <div style={{ color: "var(--muted)", fontSize: 12 }}>
            Mark (main):
          </div>
          <div style={{ fontWeight: 700 }}>
            {markPriceMainnet ? fmt(markPriceMainnet, 2) : "—"}
          </div>
        </div>
      </div>

      {/* Balances */}
      <div
        style={{
          padding: 10,
          borderRadius: 8,
          background: "rgba(255,255,255,0.02)",
          border: "1px solid rgba(255,255,255,0.03)",
          marginBottom: 12,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            marginBottom: 6,
          }}
        >
          <div style={{ color: "var(--muted)" }}>Wallet</div>
          <div>
            {walletBalance != null ? `${fmt(walletBalance, 2)} USDT` : "—"}
          </div>
        </div>
        <div style={{ display: "flex", justifyContent: "space-between" }}>
          <div style={{ color: "var(--muted)" }}>Maintenance Margin</div>
          <div>{fmt(maintenance, 2)} USDT</div>
        </div>
      </div>

      {/* Controls */}
      <div style={{ display: "grid", gap: 8, marginBottom: 12 }}>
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
          <div style={{ minWidth: 90, color: "var(--muted)" }}>Leverage</div>
          <button
            onClick={() => {
              setTempLeverage(leverage);
              setShowLeverageModal(true);
            }}
            style={{
              padding: "8px 12px",
              borderRadius: 6,
              borderWidth: "1px",
              borderStyle: "solid",
              borderColor: "rgba(255,255,255,0.06)",
              background: "transparent",
              color: "var(--text)",
            }}
          >
            {leverage}x ▾
          </button>

          <div
            style={{
              marginLeft: "auto",
              display: "flex",
              gap: 8,
              alignItems: "center",
            }}
          >
            <div style={{ color: "var(--muted)" }}>Entry source</div>
            <select
              value={entrySource}
              onChange={(e) => setEntrySource(e.target.value)}
              style={{
                padding: 6,
                borderRadius: 6,
                background: "transparent",
                color: "var(--text)",
                borderWidth: "1px",
                borderStyle: "solid",
                borderColor: "rgba(255,255,255,0.06)",
              }}
            >
              <option value="testnet">Testnet markPrice</option>
              <option value="mainnet">Mainnet markPrice</option>
            </select>
          </div>
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <div
            style={{ minWidth: 90, color: "var(--muted)", alignSelf: "center" }}
          >
            Entry
          </div>
          <input
            value={entryPrice}
            onChange={onEntryChange}
            placeholder={
              entrySource === "testnet"
                ? markPriceTestnet
                  ? fmt(markPriceTestnet, 2)
                  : "—"
                : markPriceMainnet
                ? fmt(markPriceMainnet, 2)
                : "—"
            }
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
          <button
            onClick={onSyncEntryToSource}
            title="Sync to selected live source and resume auto-follow"
            style={{
              padding: "6px 8px",
              borderRadius: 6,
              borderWidth: "1px",
              borderStyle: "solid",
              borderColor: "rgba(255,255,255,0.06)",
              background: "transparent",
              color: "var(--muted)",
            }}
          >
            Sync
          </button>
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <div
            style={{ minWidth: 90, color: "var(--muted)", alignSelf: "center" }}
          >
            Size (BTC)
          </div>
          <input
            value={size}
            onChange={(e) => setSize(e.target.value)}
            placeholder="0.001"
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
          <div
            style={{ minWidth: 90, color: "var(--muted)", alignSelf: "center" }}
          >
            TP
          </div>
          <input
            value={takeProfit}
            onChange={(e) => setTakeProfit(e.target.value)}
            placeholder="Optional"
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
          <div
            style={{ minWidth: 90, color: "var(--muted)", alignSelf: "center" }}
          >
            SL
          </div>
          <input
            value={stopLoss}
            onChange={(e) => setStopLoss(e.target.value)}
            placeholder="Optional"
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
      </div>

      {/* Summary */}
      <div
        style={{
          padding: 10,
          borderRadius: 8,
          background: "rgba(255,255,255,0.02)",
          border: "1px solid rgba(255,255,255,0.03)",
          marginBottom: 12,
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
          <div style={{ color: "var(--muted)" }}>Position (BTC)</div>
          <div>{posAmt ? fmt(posAmt, 6) : "0"}</div>
        </div>

        <div style={{ display: "flex", justifyContent: "space-between" }}>
          <div style={{ color: "var(--muted)" }}>Unrealized (pos)</div>
          <div
            style={{
              color: posUnrealized >= 0 ? "var(--green)" : "var(--red)",
            }}
          >
            {fmt(posUnrealized, 2)} USDT
          </div>
        </div>
      </div>

      {/* Actions */}
      <div style={{ display: "flex", gap: 8 }}>
        <button
          onClick={onSubmitSimulate}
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
          onClick={() => fetch("http://localhost:4000/start").catch(() => {})}
          style={{
            padding: 10,
            borderRadius: 6,
            borderWidth: "1px",
            borderStyle: "solid",
            borderColor: "rgba(255,255,255,0.06)",
            background: "transparent",
            color: "var(--muted)",
          }}
        >
          Request Snapshot
        </button>
      </div>

      {/* Leverage modal */}
      {showLeverageModal && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgba(0,0,0,0.6)",
            zIndex: 9999,
          }}
        >
          <div
            style={{
              width: 420,
              borderRadius: 10,
              background: "#0b1220",
              padding: 16,
              border: "1px solid rgba(255,255,255,0.06)",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: 12,
              }}
            >
              <div style={{ fontSize: 16, fontWeight: 700 }}>
                Adjust Leverage
              </div>
              <button
                onClick={closeLeverageModal}
                style={{
                  background: "transparent",
                  border: "none",
                  color: "var(--muted)",
                  cursor: "pointer",
                }}
              >
                ✕
              </button>
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                marginBottom: 8,
              }}
            >
              <button
                onClick={() =>
                  setTempLeverage(Math.max(1, Number(tempLeverage) - 1))
                }
                style={{ padding: "6px 10px", borderRadius: 6 }}
              >
                −
              </button>
              <div style={{ flex: 1, textAlign: "center", fontWeight: 700 }}>
                {tempLeverage}x
              </div>
              <button
                onClick={() => setTempLeverage(Number(tempLeverage) + 1)}
                style={{ padding: "6px 10px", borderRadius: 6 }}
              >
                +
              </button>
            </div>

            <input
              type="range"
              min="1"
              max="125"
              value={tempLeverage}
              onChange={(e) => setTempLeverage(Number(e.target.value))}
              style={{ width: "100%", marginBottom: 10 }}
            />
            <div
              style={{
                display: "flex",
                gap: 8,
                marginBottom: 12,
                flexWrap: "wrap",
              }}
            >
              {[1, 5, 10, 20, 25, 50, 75, 100, 125].map((p) => (
                <button
                  key={p}
                  onClick={() => setTempLeverage(p)}
                  style={{
                    padding: "6px 10px",
                    borderRadius: 6,
                    borderWidth: "1px",
                    borderStyle: "solid",
                    borderColor:
                      tempLeverage === p
                        ? "var(--accent)"
                        : "rgba(255,255,255,0.06)",
                    background:
                      tempLeverage === p ? "var(--accent)" : "transparent",
                    color: tempLeverage === p ? "#000" : "var(--text)",
                  }}
                >
                  {p}x
                </button>
              ))}
            </div>

            <div
              style={{ color: "var(--muted)", fontSize: 12, marginBottom: 12 }}
            >
              Selecting higher leverage increases liquidation risk.
            </div>

            <div style={{ display: "flex", gap: 8 }}>
              <button
                onClick={confirmLeverage}
                style={{
                  flex: 1,
                  padding: 10,
                  borderRadius: 6,
                  background: "var(--accent)",
                  color: "#000",
                  fontWeight: 700,
                }}
              >
                Confirm
              </button>
              <button
                onClick={closeLeverageModal}
                style={{
                  padding: 10,
                  borderRadius: 6,
                  borderWidth: "1px",
                  borderStyle: "solid",
                  borderColor: "rgba(255,255,255,0.06)",
                  background: "transparent",
                  color: "var(--muted)",
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// TESTNET - MAINNET PRICE DISCREPANCY(NE RABOTI KAKO STO TREBA CENATA ATM)
// TESTNET - MAINNET PRICE DISCREPANCY(NE RABOTI KAKO STO TREBA CENATA ATM)

// TESTNET - MAINNET PRICE DISCREPANCY(NE RABOTI KAKO STO TREBA CENATA ATM)

// TESTNET - MAINNET PRICE DISCREPANCY(NE RABOTI KAKO STO TREBA CENATA ATM)
// TESTNET - MAINNET PRICE DISCREPANCY(NE RABOTI KAKO STO TREBA CENATA ATM)
