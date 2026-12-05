import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectChochEvents,
  isBullishRsiDivergence,
  isBearishRsiDivergence,
  isMacdHistogramContracting,
  selectVariantEvents,
} from '../lib/choch-reversal-research.mjs';

function bar(timestamp, high, low, close) {
  return { timestamp, open: close, high, low, close, volume: 100 };
}

function uptrendFixture() {
  const bars = Array.from({ length: 30 }, (_, i) => bar(i * 4 * 3600000, 101, 99, 100));
  const points = [
    [105,100,102], [103,95,98], [102,90,92], [105,96,100], [110,97,105],
    [106,96,102], [108,95,100], [112,98,108], [115,99,112], [110,100,105], [108,101,103],
  ];
  for (const [h,l,c] of points) bars.push(bar(bars.length * 4 * 3600000, h, l, c));
  bars.push(bar(bars.length * 4 * 3600000, 104, 90, 94));
  bars.push(bar(bars.length * 4 * 3600000, 103, 91, 95));
  while (bars.length < 60) bars.push(bar(bars.length * 4 * 3600000, 104, 91, 98));
  return bars;
}

function downtrendFixture({ wickOnly = false, higherLow = false, breakDuringConfirmation = false } = {}) {
  const bars = Array.from({ length: 30 }, (_, i) => bar(i * 4 * 3600000, 101, 99, 100));
  const points = [
    [102,100,101], [105,100,103], [110,101,108], [104,95,100], [103,90,95],
    [104,96,100], [105,98,102], [103,93,97], [101,higherLow ? 95 : 85,88],
    [98,89,91], [95,90,92],
  ];
  if (higherLow) { points[9] = [98,96,97]; points[10] = [95,97,98]; }
  for (const [h,l,c] of points) bars.push(bar(bars.length * 4 * 3600000, h, l, c));
  if (breakDuringConfirmation) {
    bars.push(bar(bars.length * 4 * 3600000, 110, 86, 106));
    bars.push(bar(bars.length * 4 * 3600000, 108, 87, 107));
  } else if (wickOnly) {
    bars.push(bar(bars.length * 4 * 3600000, 110, 91, 104));
    bars.push(bar(bars.length * 4 * 3600000, 104, 92, 103));
  } else {
    bars.push(bar(bars.length * 4 * 3600000, 110, 104, 106));
    bars.push(bar(bars.length * 4 * 3600000, 108, 102, 107));
  }
  while (bars.length < 60) bars.push(bar(bars.length * 4 * 3600000, 108, 101, 104));
  return bars;
}

test('bullish CHoCH requires a confirmed LL/LH downtrend and a close above the last LH', () => {
  const events = detectChochEvents(downtrendFixture());
  const bullish = events.filter(e => e.direction === 'LONG');
  assert.equal(bullish.length, 1);
  assert.equal(bullish[0].brokenLevel, 105);
  assert.ok(bullish[0].close > bullish[0].brokenLevel);
});

test('bearish CHoCH requires a confirmed HH/HL uptrend and a close below the last HL', () => {
  const events = detectChochEvents(uptrendFixture());
  const bearish = events.filter(e => e.direction === 'SHORT');
  assert.equal(bearish.length, 1);
  assert.equal(bearish[0].brokenLevel, 95);
  assert.ok(bearish[0].close < bearish[0].brokenLevel);
});

test('a break during the right-hand pivot confirmation is alerted only once the pivot is confirmed', () => {
  const events = detectChochEvents(downtrendFixture({ breakDuringConfirmation: true }));
  const bullish = events.filter(e => e.direction === 'LONG');
  assert.equal(bullish.length, 1);
  assert.ok(bullish[0].index >= 40);
});

test('a wick through the last lower high without a closing break is not CHoCH', () => {
  const events = detectChochEvents(downtrendFixture({ wickOnly: true }));
  assert.equal(events.filter(e => e.direction === 'LONG').length, 0);
});

test('a higher low instead of a lower low does not qualify as prior downtrend', () => {
  const events = detectChochEvents(downtrendFixture({ higherLow: true }));
  assert.equal(events.filter(e => e.direction === 'LONG').length, 0);
});

test('RSI divergence is directional and requires a real price extreme plus at least two RSI points', () => {
  const rsi = Array(10).fill(50); rsi[2] = 25; rsi[6] = 29;
  assert.equal(isBullishRsiDivergence({ index: 2, price: 90 }, { index: 6, price: 85 }, rsi), true);
  assert.equal(isBullishRsiDivergence({ index: 2, price: 90 }, { index: 6, price: 91 }, rsi), false);
  assert.equal(isBearishRsiDivergence({ index: 2, price: 100 }, { index: 6, price: 105 }, rsi), false);
  rsi[6] = 20;
  assert.equal(isBearishRsiDivergence({ index: 2, price: 100 }, { index: 6, price: 105 }, rsi), true);
});

test('MACD histogram contraction must happen before the break and remain on the old-trend side of zero', () => {
  assert.equal(isMacdHistogramContracting([-4,-3,-2,-1,-0.5], 'LONG', 4), true);
  assert.equal(isMacdHistogramContracting([4,3,2,1,0.5], 'SHORT', 4), true);
  assert.equal(isMacdHistogramContracting([-4,-3,-2,1,2], 'LONG', 4), false);
  assert.equal(isMacdHistogramContracting([4,3,2,-1,-2], 'SHORT', 4), false);
});

test('confirmation variants filter CHoCH alerts rather than changing the underlying CHoCH event', () => {
  const events = [
    { rsiDivergence: true, macdContraction: false },
    { rsiDivergence: false, macdContraction: true },
    { rsiDivergence: true, macdContraction: true },
    { rsiDivergence: false, macdContraction: false },
  ];
  assert.equal(selectVariantEvents(events, 'CHOCH_ONLY').length, 4);
  assert.equal(selectVariantEvents(events, 'CHOCH_RSI_DIVERGENCE').length, 2);
  assert.equal(selectVariantEvents(events, 'CHOCH_MACD_CONTRACTION').length, 2);
  assert.equal(selectVariantEvents(events, 'CHOCH_EITHER_CONFIRMATION').length, 3);
  assert.equal(selectVariantEvents(events, 'CHOCH_BOTH_CONFIRMATIONS').length, 1);
});
