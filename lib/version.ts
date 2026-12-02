// CXSwitch system identity.
// V29 = completed daily EMA8/21 direction + closed 4H Stoch RSI extremes.
// Entries are filled at the next 4H candle open with a 2x ATR stop and 5x ATR target.
export const CXSWITCH_VERSION = 29 as const;
export const ENTRY_ARCHITECTURE = "V29 COMPLETED DAILY EMA8/21 + CLOSED 4H STOCH RSI EXTREME" as const;
export const DAILY_BIAS = "COMPLETED UTC DAILY EMA8/21" as const;
