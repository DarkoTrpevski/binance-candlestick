// components/CandlesChart.jsx
"use client";

import React, { useEffect, useRef, useState } from "react";
import { createChart, CrosshairMode } from "lightweight-charts";

const SYMBOL_OPTIONS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
const INTERVAL_OPTIONS = [
  { label: "1m", value: "1m" },
  { label: "5m", value: "5m" },
  { label: "15m", value: "15m" },
  { label: "30m", value: "30m" },
  { label: "1h", value: "1h" },
  { label: "1d", value: "1d" },
];

export default function CandlesChart({
  initialSymbol = "BTCUSDT",
  initialInterval = "1m",
  maxBars = 3000,
}) {
  const chartContainerRef = useRef(null);
  const chartRef = useRef(null);
  const candleSeriesRef = useRef(null);
  const wsRef = useRef(null);
  const crosshairHandlerRef = useRef(null);
  const footerOverlayRef = useRef(null);

  const [symbol, setSymbol] = useState(initialSymbol);
  const [interval, setInterval] = useState(initialInterval);
  const [status, setStatus] = useState("idle");
  const [lastCandleTime, setLastCandleTime] = useState(null);
  const [footerText, setFooterText] = useState("");
  const [isMagnet, setIsMagnet] = useState(true);
  const dataCacheRef = useRef([]);

  function effectiveLimitForInterval(intrv) {
    return intrv === "1d" ? 1000 : maxBars;
  }

  function wsUrlFor(sym, intrv) {
    return `wss://stream.binance.com:9443/ws/${sym.toLowerCase()}@kline_${intrv}`;
  }

  async function fetchHistorical(sym, intrv, limit) {
    setStatus("loading");
    const q = new URLSearchParams({
      symbol: sym,
      interval: intrv,
      limit: String(limit),
    });
    const res = await fetch(`/api/klines?${q.toString()}`);
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Failed to fetch historical: ${res.status} ${txt}`);
    }
    const klines = await res.json();
    const formatted = klines.map((k) => ({
      time: Math.floor(k[0] / 1000),
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
    }));
    return formatted;
  }

  // create chart or noop if exists — grid lines removed via transparent color
  function ensureChart() {
    if (chartRef.current) return;
    const container = chartContainerRef.current;
    const width = container ? container.clientWidth : 800;
    chartRef.current = createChart(container, {
      width,
      height: 560,
      layout: { background: { color: "#071126" }, textColor: "#d1d5db" },
      rightPriceScale: { scaleMargins: { top: 0.1, bottom: 0.1 } },
      timeScale: { rightOffset: 10, barSpacing: 3 },
      crosshair: {
        mode: isMagnet ? CrosshairMode.Magnet : CrosshairMode.Normal,
      },
      // remove grid lines by making them transparent
      grid: {
        vertLines: { color: "transparent" },
        horzLines: { color: "transparent" },
      },
    });
    candleSeriesRef.current = chartRef.current.addCandlestickSeries({
      upColor: "#16a34a",
      downColor: "#ef4444",
      borderVisible: false,
      wickUpColor: "#16a34a",
      wickDownColor: "#ef4444",
    });
  }

  // apply magnet toggle
  useEffect(() => {
    if (chartRef.current) {
      try {
        chartRef.current.applyOptions({
          crosshair: {
            mode: isMagnet ? CrosshairMode.Magnet : CrosshairMode.Normal,
          },
          // keep grid transparent even when applying options later
          grid: {
            vertLines: { color: "transparent" },
            horzLines: { color: "transparent" },
          },
        });
      } catch (e) {
        console.error("applyOptions error", e);
      }
    }
  }, [isMagnet]);

  // websocket connect (guard stale sockets)
  function connectWebSocket(sym, intrv) {
    if (wsRef.current) {
      try {
        wsRef.current.close(1000, "switching-stream");
      } catch (e) {}
      wsRef.current = null;
    }

    const url = wsUrlFor(sym, intrv);
    const ws = new WebSocket(url);
    wsRef.current = ws;
    let reconnectAttempts = 0;
    const maxReconnectAttempts = 12;

    ws.onopen = () => {
      reconnectAttempts = 0;
      setStatus("live");
      console.info("WS open", url);
    };

    ws.onmessage = (evt) => {
      try {
        const payload = JSON.parse(evt.data);
        if (payload && payload.k) {
          const k = payload.k;
          const candle = {
            time: Math.floor(k.t / 1000),
            open: parseFloat(k.o),
            high: parseFloat(k.h),
            low: parseFloat(k.l),
            close: parseFloat(k.c),
          };

          const cache = dataCacheRef.current;
          const last = cache.length ? cache[cache.length - 1] : null;
          if (last && last.time === candle.time) {
            cache[cache.length - 1] = candle;
          } else {
            cache.push(candle);
            if (cache.length > effectiveLimitForInterval(intrv)) {
              cache.splice(0, cache.length - effectiveLimitForInterval(intrv));
            }
          }

          try {
            candleSeriesRef.current.update(candle);
          } catch (e) {
            candleSeriesRef.current.setData(cache);
          }

          setLastCandleTime(candle.time);
          setFooterText(formatFooterDisplay(candle.time, intrv));
        }
      } catch (err) {
        console.error("ws parse", err);
      }
    };

    ws.onerror = (err) => {
      console.error("WS err", err);
    };

    ws.onclose = (evt) => {
      if (wsRef.current !== ws) {
        console.info("stale close", evt.code);
        return;
      }
      reconnectAttempts += 1;
      if (reconnectAttempts > maxReconnectAttempts) {
        setStatus("error");
        return;
      }
      setStatus("reconnecting");
      const backoff = Math.min(30000, 1000 * 2 ** reconnectAttempts);
      setTimeout(() => {
        if (wsRef.current === ws) connectWebSocket(sym, intrv);
      }, backoff);
    };
  }

  function formatFooterDisplay(timeValue, intrv) {
    if (timeValue == null) return "";
    let dateObj;
    if (typeof timeValue === "object" && timeValue.year) {
      dateObj = new Date(
        Date.UTC(timeValue.year, timeValue.month - 1, timeValue.day)
      );
    } else if (typeof timeValue === "number") {
      dateObj =
        timeValue > 1e12 ? new Date(timeValue) : new Date(timeValue * 1000);
    } else {
      dateObj = new Date(timeValue);
    }
    const datePart = dateObj.toLocaleDateString(undefined, {
      day: "2-digit",
      month: "long",
      year: "numeric",
    });
    if (intrv === "1d") return datePart;
    const timePart = dateObj.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    return `${datePart} ${timePart}`;
  }

  // Resize chart to container
  const resizeChartToContainer = () => {
    const container = chartContainerRef.current;
    if (!container || !chartRef.current) return;
    const width = container.clientWidth;
    chartRef.current.applyOptions({ width });
  };

  useEffect(() => {
    let mounted = true;
    ensureChart();

    if (chartContainerRef.current) {
      chartContainerRef.current.style.position = "relative";
      chartContainerRef.current.style.paddingBottom = "40px";
    }

    // create footer overlay
    if (!footerOverlayRef.current && chartContainerRef.current) {
      const el = document.createElement("div");
      el.style.position = "absolute";
      el.style.bottom = "8px";
      el.style.transform = "translateX(-50%)";
      el.style.pointerEvents = "none";
      el.style.zIndex = "1000";
      el.style.padding = "4px 12px";
      el.style.borderRadius = "8px";
      el.style.background = "rgba(13,17,23,0.95)";
      el.style.color = "#e5e7eb";
      el.style.fontSize = "13px";
      el.style.boxShadow = "0 6px 18px rgba(2,6,23,0.6)";
      el.style.whiteSpace = "nowrap";
      el.style.left = "50%";
      el.textContent = footerText;
      chartContainerRef.current.appendChild(el);
      footerOverlayRef.current = el;
    }

    try {
      if (chartRef.current && crosshairHandlerRef.current) {
        if (chartRef.current.unsubscribeCrosshairMove) {
          chartRef.current.unsubscribeCrosshairMove(
            crosshairHandlerRef.current
          );
        }
      }
    } catch (e) {}

    function crosshairHandler(param) {
      const el = footerOverlayRef.current;
      if (!el || !chartContainerRef.current) return;
      if (!param || param.point == null) {
        el.style.left = "50%";
        el.style.display = "block";
        const last = lastCandleTime
          ? formatFooterDisplay(lastCandleTime, interval)
          : "";
        setFooterText(last);
        el.textContent = last;
        return;
      }

      let displayTime = null;
      if (isMagnet) {
        displayTime = param.time;
      } else {
        try {
          if (chartRef.current && chartRef.current.timeScale) {
            displayTime = chartRef.current
              .timeScale()
              .coordinateToTime(param.point.x);
          } else {
            displayTime = param.time;
          }
        } catch (e) {
          displayTime = param.time;
        }
      }

      const formattedFooter = formatFooterDisplay(displayTime, interval);
      setFooterText(formattedFooter);
      el.textContent = formattedFooter;

      const containerRect = chartContainerRef.current.getBoundingClientRect();
      let x = Math.round(param.point.x);
      const padding = 8;
      if (x < padding) x = padding;
      if (x > containerRect.width - padding) x = containerRect.width - padding;
      el.style.left = `${x}px`;
      el.style.display = "block";
    }

    try {
      if (chartRef.current && chartRef.current.subscribeCrosshairMove) {
        crosshairHandlerRef.current = crosshairHandler;
        chartRef.current.subscribeCrosshairMove(crosshairHandler);
      }
    } catch (err) {
      console.error("subscribe error", err);
    }

    (async () => {
      try {
        const limit = effectiveLimitForInterval(interval);
        const data = await fetchHistorical(symbol, interval, limit);
        if (!mounted) return;
        dataCacheRef.current = data;
        candleSeriesRef.current.setData(data);
        const lastTime = data.length ? data[data.length - 1].time : null;
        setLastCandleTime(lastTime);
        setFooterText(lastTime ? formatFooterDisplay(lastTime, interval) : "");
        if (footerOverlayRef.current) {
          footerOverlayRef.current.textContent = lastTime
            ? formatFooterDisplay(lastTime, interval)
            : "";
          footerOverlayRef.current.style.left = "50%";
        }
        setStatus("live");
        connectWebSocket(symbol, interval);
      } catch (err) {
        console.error(err);
        setStatus("error");
      }
    })();

    const ro = new ResizeObserver(() => resizeChartToContainer());
    if (chartContainerRef.current) ro.observe(chartContainerRef.current);

    return () => {
      mounted = false;
      if (ro && chartContainerRef.current) ro.disconnect();
      if (wsRef.current) {
        try {
          wsRef.current.close(1000, "component-unmount");
        } catch (e) {}
        wsRef.current = null;
      }
      try {
        if (
          footerOverlayRef.current &&
          chartContainerRef.current.contains(footerOverlayRef.current)
        ) {
          chartContainerRef.current.removeChild(footerOverlayRef.current);
        }
      } catch (e) {}
      footerOverlayRef.current = null;
      try {
        if (
          chartRef.current &&
          chartRef.current.unsubscribeCrosshairMove &&
          crosshairHandlerRef.current
        ) {
          chartRef.current.unsubscribeCrosshairMove(
            crosshairHandlerRef.current
          );
        }
      } catch (e) {}
      crosshairHandlerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, interval, maxBars, isMagnet]);

  function onSymbolChange(e) {
    setSymbol(e.target.value);
  }
  function onIntervalClick(value) {
    setInterval(value);
  }
  function onToggleMagnet() {
    setIsMagnet((v) => !v);
  }

  const btnStyle = {
    padding: "6px 10px",
    borderRadius: 6,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: "rgba(255,255,255,0.06)",
    background: "transparent",
    color: "var(--text)",
    cursor: "pointer",
  };

  return (
    <div style={{ width: "100%", boxSizing: "border-box" }}>
      <div className="controls" style={{ marginBottom: 12 }}>
        <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ color: "var(--muted)", fontSize: 13 }}>Symbol</span>
          <select
            value={symbol}
            onChange={onSymbolChange}
            className="select"
            style={{
              background: "transparent",
              border: "1px solid rgba(255,255,255,0.06)",
              color: "var(--text)",
              padding: "6px",
              borderRadius: 6,
            }}
          >
            {SYMBOL_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>

        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span style={{ color: "var(--muted)", fontSize: 13 }}>Interval</span>
          {INTERVAL_OPTIONS.map((it) => (
            <button
              key={it.value}
              onClick={() => onIntervalClick(it.value)}
              style={
                interval === it.value
                  ? {
                      ...btnStyle,
                      background: "var(--accent)",
                      color: "#000",
                      borderColor: "var(--accent)",
                    }
                  : btnStyle
              }
              className={interval === it.value ? "btn active" : "btn"}
            >
              {it.label}
            </button>
          ))}
        </div>

        <div style={{ marginLeft: "auto" }}>
          <button
            onClick={onToggleMagnet}
            style={
              isMagnet
                ? { ...btnStyle, background: "#111", color: "#fff" }
                : btnStyle
            }
            className={isMagnet ? "btn magnet-on" : "btn"}
          >
            {isMagnet ? "Magnet: On" : "Magnet: Off"}
          </button>
        </div>

        <div style={{ marginLeft: 12, color: "var(--muted)" }}>
          <small>Status:</small>{" "}
          <strong style={{ textTransform: "capitalize" }}>{status}</strong>
        </div>
      </div>

      <div ref={chartContainerRef} className="chart-wrapper" />

      <div className="footer-static">{footerText}</div>
    </div>
  );
}
