// CXSwitch system identity.
// V29 = completed daily EMA8/21 direction + closed 4H Stoch RSI extreme + directional %K slope
//       + (previous completed UTC daily pivot rejection OR 4H MACD(12,26,9) histogram exhaustion).
// Entries fill at the next 4H candle open with a 2x ATR stop and 5x ATR target (2.5R).
export const CXSWITCH_VERSION = 29 as const;
export const ENTRY_ARCHITECTURE = "V29 SIMPLE — COMPLETED DAILY EMA8/21 + CLOSED 4H STOCH RSI EXTREME + %K SLOPE + (DAILY PIVOT REJECTION OR MACD EXHAUSTION)" as const;
export const TARGET_DESCRIPTION = "V29 SIMPLE — 2x ATR STOP / 5x ATR SINGLE TARGET (2.5R)" as const;
export const DAILY_BIAS = "V29 SIMPLE · COMPLETED UTC DAILY EMA8/21" as const;
