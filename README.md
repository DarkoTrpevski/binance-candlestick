# Trade fields & concepts (Mark Price, Entry, Margin, etc.)

## Mark Price

**Definition:**  
Mark Price is the exchange’s fair/reference price used to calculate unrealized P&L and to determine liquidation prices. It is usually derived from an index price and the order book, not simply the most recent trade. Exchanges use mark price to prevent unnecessary liquidations due to short-term market manipulation.

**When to use:**

- Use **Mark Price** for unrealized P&L calculations and liquidation/margin checks.
- Use **Last Trade Price** (or kline close) for chart visualization or for showing the last transaction price.

**Streams:**

- Binance provides a `markPrice` websocket stream per symbol (e.g. `BTCUSDT@markPrice`).
- There is a **Testnet** and **Mainnet** stream. Distinguish them in your UI to avoid confusion.

---

## Important trade properties (fields) and how they’re used

All numbers below assume a USDT-margined contract.

### `symbol` (e.g. `BTCUSDT`)

Target contract. Used as the `symbol` parameter in Binance Futures API calls.

### `side` (`BUY` | `SELL`)

Direction of the trade. Influences sign for P&L:

- `BUY` (long): unrealized P&L = (markPrice - entryPrice) \* size
- `SELL` (short): unrealized P&L = (entryPrice - markPrice) \* size

### `entryPrice`

- **Meaning:** Price used to compute estimated notional (`entryPrice * size`) and initial margin.
- **Note:** For market orders the actual fill price can differ. Entry is mainly for margin estimates and showing pre-order numbers.
- **Auto-follow:** UI can auto-fill entry from a live price source (markPrice or last trade). When the user manually edits Entry, auto-follow should pause.

### `size` (base asset amount, e.g. BTC)

- The quantity (base units). For USDT-margined perpetuals this is the contract quantity for the base asset.

### `leverage` (integer)

- Controls initial margin requirement: `initialMargin ≈ notional / leverage`.
- Must be applied carefully — higher leverage reduces initial margin but increases liquidation risk.
- On Binance, isolated leverage may be set per position via the leverage endpoint; cross-margin behaves differently.

### `takeProfit` / `stopLoss`

- Optional prices to create conditional / OCO orders after the main order fills.
- Implementation detail: server-side must place these as separate conditional orders after the primary order is filled (or as OCO if exchange supports).

### `requiredInitialMargin` (derived)

- Formula used in the UI: `requiredInitialMargin = (entryPrice * size) / leverage`.
- Used to check whether the user's available margin is sufficient.

### `maintenanceMargin`

- The minimum margin that must be maintained; used in liquidation calculations. Exchanges supply this per-position in `positionRisk`.

### `unrealizedPnl`

- Derived using markPrice (not last-trade): `(markPrice - entryPrice) * size * sign`.
- Exchange also returns this value in user position snapshots.

---

## Execution sequence (server-side responsibilities)

To actually place a futures trade safely (testnet or mainnet) do these steps server-side:

1. **Validate inputs:**

   - Ensure `symbol` is valid and `size` respects lot/tick filters from `exchangeInfo`.
   - Validate `entryPrice`, `takeProfit`, `stopLoss` ranges.

2. **Compute costs and check funds:**

   - `notional = entryPrice * size`
   - `initialMargin = notional / leverage`
   - Ensure `availableBalance >= initialMargin + buffer_for_fees`

3. **(Optional) Set leverage for the symbol** if using isolated margin:

   - POST `/fapi/v1/leverage` (signed) with `symbol` and `leverage`.

4. **Place main order (signed POST):**

   - POST `/fapi/v1/order` with params (`symbol`, `side`, `type`, `quantity`, etc.).
   - Wait for response — confirm fill or report partial.

5. **Place TP/SL (signed) orders** if requested:

   - Place conditional `STOP` / `TAKE_PROFIT` orders according to exchange API rules.
   - Some exchanges support OCO or bracket orders; otherwise place independent conditional orders.

6. **Monitor user-data stream** for order/position updates:

   - Your server should keep the Binance user-data websocket (listenKey) and broadcast updates to clients (SSE/WebSocket).
   - Use these snapshots to update the UI (balance, unrealizedPnl, margin, positions).

7. **Return sanitized order/position response to the client** and rely on SSE for subsequent updates.

---

## UI tips & best practices

- **Distinguish source labels:** always show whether a live price is from **Testnet markPrice** or **Mainnet markPrice**.
- **Auto-follow toggle:** auto-follow should be opt-out by typing; add a Sync button to re-enable.
- **Show both values briefly:** display both `markPriceTestnet` and `markPriceMainnet` in the UI so users can compare.
- **Never expose API secret client-side.** All signing must happen server-side.

---

## Final notes

- Mark Price != Last Trade Price. Use mark price for margin/PnL/liquidation math.
- Test flows on Testnet keys and endpoints before using mainnet keys.
