import { useCallback, useEffect, useRef, useState } from 'react'
import {
  createChart,
  CandlestickSeries
} from 'lightweight-charts'
import {
  getWallet,
  createWallet,
  getWalletTransactions,
  depositRealWallet,
  fundDemoWallet,
  transferWallet,
  getNativeWallet,
  getNativeWalletTransactions,
  swapNativeToken,
  getNativeTokenMarketRate,
  getNativeTokenMarketHistory,
  getBackedDrnInventory,
  sellBackedDrn
} from '../api/api'


function DrnTradingChart({ candles, timeframe, formatPrice }) {
  const containerRef = useRef(null)
  const chartRef = useRef(null)
  const seriesRef = useRef(null)
  const fittedRef = useRef(false)
  const previousTimeframeRef = useRef(timeframe)

  useEffect(() => {
    if (!containerRef.current) return

    const chart = createChart(containerRef.current, {
      width: containerRef.current.clientWidth || 600,
      height: containerRef.current.clientHeight || 480,
      layout: {
        background: { color: '#0b1220' },
        textColor: '#aebbd0',
        fontFamily: 'Arial, sans-serif',
        fontSize: 12
      },
      grid: {
        vertLines: { color: 'rgba(148,163,184,.07)' },
        horzLines: { color: 'rgba(148,163,184,.10)' }
      },
      crosshair: {
        mode: 0,
        vertLine: {
          color: '#94a3b8',
          width: 1,
          style: 2,
          labelBackgroundColor: '#334155'
        },
        horzLine: {
          color: '#94a3b8',
          width: 1,
          style: 2,
          labelBackgroundColor: '#334155'
        }
      },
      rightPriceScale: {
        borderColor: 'rgba(148,163,184,.25)',
        scaleMargins: { top: 0.08, bottom: 0.08 }
      },
      timeScale: {
        borderColor: 'rgba(148,163,184,.25)',
        timeVisible: true,
        secondsVisible: timeframe === '1m',
        rightOffset: 5,
        barSpacing: 8,
        minBarSpacing: 2
      },
      localization: {
        priceFormatter: price => `KES ${formatPrice(price)}`
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true
      },
      handleScale: {
        axisPressedMouseMove: true,
        mouseWheel: true,
        pinch: true
      }
    })

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#089981',
      downColor: '#f23645',
      borderUpColor: '#089981',
      borderDownColor: '#f23645',
      wickUpColor: '#089981',
      wickDownColor: '#f23645',
      priceLineVisible: true,
      lastValueVisible: true,
      priceFormat: {
        type: 'price',
        precision: 8,
        minMove: 0.00000001
      }
    })

    chartRef.current = chart
    seriesRef.current = candleSeries

    const resizeObserver = new ResizeObserver(() => {
      if (containerRef.current) {
        chart.applyOptions({
          width: containerRef.current.clientWidth,
          height: containerRef.current.clientHeight
        })
      }
    })

    resizeObserver.observe(containerRef.current)

    return () => {
      resizeObserver.disconnect()
      chart.remove()
      chartRef.current = null
      seriesRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!seriesRef.current || !chartRef.current) return

    const data = candles
      .filter(c => Number.isFinite(c.timestamp) &&
        [c.open, c.high, c.low, c.close].every(Number.isFinite))
      .sort((a, b) => a.timestamp - b.timestamp)
      .map(c => ({
        time: Math.floor(c.timestamp / 1000),
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close
      }))

    seriesRef.current.setData(data)

    chartRef.current.applyOptions({
      timeScale: {
        secondsVisible: timeframe === '1m'
      }
    })

    if (!fittedRef.current ||
        previousTimeframeRef.current !== timeframe) {
      chartRef.current.timeScale().fitContent()
      fittedRef.current = true
      previousTimeframeRef.current = timeframe
    }
  }, [candles, timeframe])

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={`DRN/KES candlestick chart using ${timeframe} candles`}
      style={{
        width: '100%',
        height: 'clamp(240px, 42vw, 420px)',
        background: '#0b1220'
      }}
    />
  )
}

export default function FinancialWallet({ view = 'overview' }) {
  const [wallets, setWallets] = useState([])
  const [selectedId, setSelectedId] = useState('')
  const [transactions, setTransactions] = useState([])
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const [walletType, setWalletType] = useState('demo')
  const [walletName, setWalletName] = useState('My Demo Wallet')
  const [depositAmount, setDepositAmount] = useState('1000')
  const [demoFunding, setDemoFunding] = useState(false)
  const [demoFundMessage, setDemoFundMessage] = useState('')
  const [transferFromId, setTransferFromId] = useState('')
  const [transferToId, setTransferToId] = useState('')
  const [transferAmount, setTransferAmount] = useState('')
  const [transferLoading, setTransferLoading] = useState(false)
  const [transferMessage, setTransferMessage] = useState('')
  const [transactionFilter, setTransactionFilter] = useState('all')
  const [transactionSearch, setTransactionSearch] = useState('')
  const [nativeWalletType, setNativeWalletType] = useState('demo')
  const [nativeData, setNativeData] = useState(null)
  const [nativeTransactions, setNativeTransactions] = useState([])
  const [nativeLoading, setNativeLoading] = useState(true)
  const [nativeError, setNativeError] = useState('')
  const [swapSide, setSwapSide] = useState('buy')
  const [swapAmount, setSwapAmount] = useState('')
  const [swapLoading, setSwapLoading] = useState(false)
  const [swapError, setSwapError] = useState('')
  const [swapMessage, setSwapMessage] = useState('')
  const [marketRate, setMarketRate] = useState(null)
  const [marketPrices, setMarketPrices] = useState([])
  const [marketTimeframe, setMarketTimeframe] = useState('1m')
  const [marketUpdatedAt, setMarketUpdatedAt] = useState(null)

  const [backedDrnData, setBackedDrnData] = useState(null)
  const [backedDrnLoading, setBackedDrnLoading] = useState(true)
  const [backedDrnAmount, setBackedDrnAmount] = useState('')
  const [backedDrnSelling, setBackedDrnSelling] = useState(false)
  const [backedDrnError, setBackedDrnError] = useState('')
  const [backedDrnMessage, setBackedDrnMessage] = useState('')



  const realWallets = wallets.filter(
    wallet => wallet.wallet_type === 'real' && wallet.status === 'active'
  )


  const selectedWallet = wallets.find(w => w.id === selectedId)

  const filteredTransactions = transactions.filter(tx => {
    const type = tx.transaction_type || ''
    const matchesType =
      transactionFilter === 'all' || type === transactionFilter

    const search = transactionSearch.trim().toLowerCase()
    const matchesSearch = !search || [
      type,
      tx.description,
      tx.reference_id,
      tx.status
    ].some(value => String(value || '').toLowerCase().includes(search))

    return matchesType && matchesSearch
  })

  const transactionLabel = type => {
    const labels = {
      transfer_in: 'INCOMING TRANSFER',
      transfer_out: 'OUTGOING TRANSFER',
      deposit: 'DEPOSIT',
      withdrawal: 'WITHDRAWAL',
      economy_allocation: 'ECONOMY ALLOCATION',
      economy_return: 'ECONOMY RETURN',
      refund: 'REFUND',
      adjustment: 'BALANCE ADJUSTMENT'
    }

    return labels[type] || String(type || 'transaction')
      .replaceAll('_', ' ')
      .toUpperCase()
  }

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')

    try {
      const response = await getWallet()
      const list = response.wallets || response.data?.wallets || []

      setWallets(list)

      setSelectedId(current =>
        list.some(w => w.id === current) ? current : (list[0]?.id || '')
      )
    } catch (err) {
      setError(err.message || 'Unable to load wallets.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  useEffect(() => {
    if (!selectedId) {
      setTransactions([])
      return
    }

    let cancelled = false

    getWalletTransactions(selectedId, 50)
      .then(response => {
        if (!cancelled) {
          setTransactions(
            response.transactions || response.data?.transactions || []
          )
        }
      })
      .catch(err => {
        if (!cancelled) setError(err.message || 'Unable to load transactions.')
      })

    return () => {
      cancelled = true
    }
  }, [selectedId])

  useEffect(() => {
    let cancelled = false;

    async function loadNativeWallet() {
      setNativeLoading(true);
      setNativeError('');

      try {
        const [walletResponse, transactionResponse] = await Promise.all([
          getNativeWallet(nativeWalletType),
          getNativeWalletTransactions(nativeWalletType, 1, 20)
        ]);

        if (cancelled) return;

        setNativeData(walletResponse.wallet || walletResponse.data?.wallet
          ? {
              wallet: walletResponse.wallet || walletResponse.data?.wallet,
              market: walletResponse.market || walletResponse.data?.market,
              supply: walletResponse.supply || walletResponse.data?.supply
            }
          : walletResponse.data || null
        );

        setNativeTransactions(
          transactionResponse.transactions ||
          transactionResponse.data?.transactions || []
        );
      } catch (err) {
        if (!cancelled) {
          setNativeError(err.message || 'Unable to load DRN wallet.');
        }
      } finally {
        if (!cancelled) setNativeLoading(false);
      }
    }

    loadNativeWallet();

    return () => {
      cancelled = true;
    };
  }, [nativeWalletType]);

  useEffect(() => {
    let cancelled = false;
    let timer = null;
    let initialHistoryLoaded = false;

    setMarketPrices([]);

    async function refreshDrnMarket() {
      try {
        const period = initialHistoryLoaded ? 5 : 'all';
        const [rateResponse, historyResponse] = await Promise.all([
          getNativeTokenMarketRate(nativeWalletType),
          getNativeTokenMarketHistory(nativeWalletType, period)
        ]);

        if (cancelled) return;

        setMarketRate(
          rateResponse.market || rateResponse.data?.market || null
        );

        const incoming =
          historyResponse.prices || historyResponse.data?.prices || [];

        if (period === 'all') initialHistoryLoaded = true;

        setMarketPrices(previous => {
          const merged = new Map();

          for (const point of [...previous, ...incoming]) {
            const key = point.id != null
              ? `id:${point.id}`
              : `${point.created_at ?? point.timestamp ?? point.time}|${point.price}`;
            merged.set(key, point);
          }

          return [...merged.values()].sort((a, b) => {
            const timeA = Date.parse(String(
              a.created_at ?? a.createdAt ?? a.timestamp ?? a.time ?? ''
            ).replace(' ', 'T')) || 0;
            const timeB = Date.parse(String(
              b.created_at ?? b.createdAt ?? b.timestamp ?? b.time ?? ''
            ).replace(' ', 'T')) || 0;

            return timeA - timeB || Number(a.id || 0) - Number(b.id || 0);
          });
        });

        setMarketUpdatedAt(new Date());
      } catch (err) {
        if (!cancelled) console.error('DRN market refresh failed:', err);
      } finally {
        if (!cancelled) timer = setTimeout(refreshDrnMarket, 1000);
      }
    }

    refreshDrnMarket();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [nativeWalletType]);


  useEffect(() => {
    let cancelled = false;
    let timer;

    const refreshBackedInventory = async () => {
      try {
        const response = await getBackedDrnInventory(nativeWalletType);
        if (!cancelled) {
          setBackedDrnData(response);
          setBackedDrnError('');
        }
      } catch (err) {
        if (!cancelled) setBackedDrnError(err.message || 'Could not load backed DRN.');
      } finally {
        if (!cancelled) {
          setBackedDrnLoading(false);
          timer = setTimeout(refreshBackedInventory, 5000);
        }
      }
    };

    setBackedDrnLoading(true);
    refreshBackedInventory();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [nativeWalletType]);

  const marketChartData = marketPrices
    .map(point => {
      const price = Number(point.price);
      const rawTime = point.created_at ?? point.createdAt ??
        point.timestamp ?? point.time ?? point.recorded_at;

      let timestamp = typeof rawTime === 'number'
        ? rawTime
        : Date.parse(String(rawTime ?? '').replace(' ', 'T'));

      if (typeof rawTime === 'number' && timestamp < 1e12) {
        timestamp *= 1000;
      }

      if (!Number.isFinite(price) || price <= 0 ||
          !Number.isFinite(timestamp)) return null;

      return { price, timestamp };
    })
    .filter(Boolean)
    .sort((a, b) => a.timestamp - b.timestamp);

  // Each timeframe aggregates the same complete historical price series.
  const candleIntervalMs = ({
    '1m': 60_000,
    '5m': 300_000,
    '15m': 900_000,
    '1h': 3_600_000,
    '4h': 14_400_000,
    '1d': 86_400_000
  })[marketTimeframe] || 60_000;

  const candleBuckets = new Map();

  for (const point of marketChartData) {
    const bucketTime =
      Math.floor(point.timestamp / candleIntervalMs) * candleIntervalMs;

    let candle = candleBuckets.get(bucketTime);

    if (!candle) {
      candle = {
        timestamp: bucketTime,
        open: point.price,
        high: point.price,
        low: point.price,
        close: point.price
      };
      candleBuckets.set(bucketTime, candle);
    } else {
      candle.high = Math.max(candle.high, point.price);
      candle.low = Math.min(candle.low, point.price);
      candle.close = point.price;
    }
  }

  const marketCandles = [...candleBuckets.values()]
    .sort((a, b) => a.timestamp - b.timestamp);

  const marketValues = marketCandles.flatMap(c => [
    c.open, c.high, c.low, c.close
  ]);

  const marketMin = marketValues.length ? Math.min(...marketValues) : 0;
  const marketMax = marketValues.length ? Math.max(...marketValues) : 1;

  const marketPadding = marketMax === marketMin
    ? Math.max(Math.abs(marketMax) * 0.01, 0.00000001)
    : (marketMax - marketMin) * 0.08;

  const marketScaleMin = Math.max(0, marketMin - marketPadding);
  const marketScaleMax = marketMax + marketPadding;
  const marketScaleRange = marketScaleMax - marketScaleMin || 1;

  const chartWidth = 1000;
  const chartHeight = 520;
  const chartLeft = 120;
  const chartRight = 28;
  const chartTop = 28;
  const chartBottom = 82;

  const plotWidth = chartWidth - chartLeft - chartRight;
  const plotHeight = chartHeight - chartTop - chartBottom;

  const firstMarketTime = marketCandles[0]?.timestamp ?? 0;
  const lastMarketTime = marketCandles.length
    ? marketCandles[marketCandles.length - 1].timestamp + candleIntervalMs
    : firstMarketTime + candleIntervalMs;

  const marketTimeRange = Math.max(
    lastMarketTime - firstMarketTime,
    candleIntervalMs
  );

  const priceToY = price =>
    chartTop + ((marketScaleMax - price) / marketScaleRange) * plotHeight;

  const candleWidth = Math.max(
    4,
    Math.min(22, (plotWidth / Math.max(marketCandles.length, 1)) * 0.68)
  );

  const marketCandlePoints = marketCandles.map(candle => {
    const x = chartLeft +
      ((candle.timestamp + candleIntervalMs / 2 - firstMarketTime) /
        marketTimeRange) * plotWidth;

    return {
      ...candle,
      x,
      highY: priceToY(candle.high),
      lowY: priceToY(candle.low),
      openY: priceToY(candle.open),
      closeY: priceToY(candle.close),
      rising: candle.close >= candle.open
    };
  });

  const marketYTicks = Array.from({ length: 6 }, (_, index) => ({
    value: marketScaleMax - (index / 5) * marketScaleRange,
    y: chartTop + (index / 5) * plotHeight
  }));

  const marketXTicks = Array.from({ length: 5 }, (_, index) => ({
    timestamp: firstMarketTime + (marketTimeRange * index) / 4,
    x: chartLeft + (index / 4) * plotWidth
  }));

  const formatMarketPrice = value => Number(value).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 8
  });

  const formatMarketTime = timestamp => new Date(timestamp).toLocaleTimeString('en-KE', {
    hour: '2-digit',
    minute: '2-digit',
    second: marketTimeframe === '1m' ? '2-digit' : undefined,
    hour12: false
  });

  async function handleCreate(event) {
    event.preventDefault()

    if (!walletName.trim()) return

    if (walletType === 'real') {
      const amount = Number(depositAmount)

      if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) {
        setError('Enter an amount between KSh 0.01 and KSh 1,000,000.')
        return
      }
    }

    setCreating(true)
    setError('')

    try {
      const response = await createWallet(walletType, walletName.trim())
      const wallet = response.wallet || response.data?.wallet

      if (!wallet) {
        throw new Error('Wallet creation returned no wallet details.')
      }

      if (walletType === 'real') {
        try {
          const idempotencyKey =
            globalThis.crypto?.randomUUID?.() ||
            `${Date.now()}-${Math.random().toString(36).slice(2)}`

          await depositRealWallet(
            wallet.id,
            depositAmount,
            idempotencyKey
          )
        } catch (depositError) {
          await refresh()
          setSelectedId(wallet.id)
          setError(
            `Wallet created, but simulated deposit failed: ${depositError.message}.`
          )
          return
        }
      }

      await refresh()
      setSelectedId(wallet.id)
      setDepositAmount('1000')

    } catch (err) {
      setError(err.message || 'Unable to create wallet.')
    } finally {
      setCreating(false)
    }
  }

  async function handleTransfer(event) {
    event.preventDefault()

    const fromId = transferFromId || realWallets[0]?.id
    const toId = transferToId || realWallets.find(w => w.id !== fromId)?.id
    const amount = Number(transferAmount)

    if (!fromId || !toId || fromId === toId) {
      setError('Select two different active REAL wallets.')
      return
    }

    if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) {
      setError('Enter a valid transfer amount.')
      return
    }

    setTransferLoading(true)
    setError('')
    setTransferMessage('')

    try {
      const idempotencyKey =
        globalThis.crypto?.randomUUID?.() ||
        `${Date.now()}-${Math.random().toString(36).slice(2)}`

      await transferWallet(fromId, toId, transferAmount, idempotencyKey)

      setTransferMessage('Transfer completed successfully.')
      setTransferAmount('')
      await refresh()

      if (selectedId === fromId) {
        const response = await getWalletTransactions(fromId, 50)
        setTransactions(
          response.transactions || response.data?.transactions || []
        )
      }
    } catch (err) {
      setError(err.message || 'Unable to complete wallet transfer.')
    } finally {
      setTransferLoading(false)
    }
  }

  const topUpDemoWallet = async () => {
    if (
      !selectedWallet ||
      selectedWallet.wallet_type !== 'demo' ||
      selectedWallet.currency !== 'KES' ||
      selectedWallet.status !== 'active' ||
      demoFunding
    ) return

    setDemoFunding(true)
    setDemoFundMessage('')
    setError('')

    try {
      const idempotencyKey =
        globalThis.crypto?.randomUUID?.() ||
        `${Date.now()}-${Math.random().toString(36).slice(2)}`

      const response = await fundDemoWallet(
        selectedWallet.id,
        idempotencyKey
      )

      await refresh()
      setSelectedId(selectedWallet.id)

      const txResponse = await getWalletTransactions(selectedWallet.id, 50)
      setTransactions(
        txResponse.transactions || txResponse.data?.transactions || []
      )

      setDemoFundMessage(
        response.message || 'DEMO wallet funded with KES 1,000.'
      )
    } catch (err) {
      setDemoFundMessage(err.message || 'Unable to fund DEMO wallet.')
    } finally {
      setDemoFunding(false)
    }
  }

  const money = (amount, currency = 'KES') =>
    `${currency} ${Number(amount || 0).toLocaleString('en-KE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })}`

  const swapWallet = wallets.find(wallet =>
    wallet.wallet_type === nativeWalletType &&
    wallet.currency === 'KES' &&
    wallet.status === 'active'
  )

  const swapPreview = (() => {
    const raw = String(swapAmount).trim()
    const decimals = swapSide === 'buy' ? 2 : 8

    if (!/^\d{1,16}(\.\d+)?$/.test(raw)) return null

    const [whole, fraction = ''] = raw.split('.')
    if (fraction.length > decimals) return null

    try {
      const input = BigInt(whole) * (10n ** BigInt(decimals)) +
        BigInt((fraction + '0'.repeat(decimals)).slice(0, decimals))

      if (input <= 0n) return null

      const kesReserve = BigInt(
        String(nativeData?.market?.pool_kes_reserve || '0').replace('.', '').padEnd(2, '0')
      )
      const drnReserve = BigInt(
        String(nativeData?.market?.pool_drn_reserve || '0').replace('.', '').padEnd(8, '0')
      )

      if (kesReserve <= 0n || drnReserve <= 0n) return null

      const netInput = input * 9970n / 10000n
      const fee = input - netInput

      if (netInput <= 0n) return null

      const output = swapSide === 'buy'
        ? drnReserve * netInput / (kesReserve + netInput)
        : kesReserve * netInput / (drnReserve + netInput)

      if (output <= 0n) return null

      const format = (value, places) => {
        const scale = 10n ** BigInt(places)
        return `${value / scale}.${String(value % scale).padStart(places, '0')}`
      }

      return {
        output: format(output, swapSide === 'buy' ? 8 : 2),
        outputCurrency: swapSide === 'buy' ? 'DRN' : 'KES',
        fee: format(fee, decimals),
        feeCurrency: swapSide === 'buy' ? 'KES' : 'DRN'
      }
    } catch {
      return null
    }
  })()

  async function handleSwap(event) {
    event.preventDefault()

    if (!swapWallet) {
      setSwapError(`No active ${nativeWalletType.toUpperCase()} KES wallet is available.`)
      return
    }

    const amount = Number(swapAmount)
    if (!Number.isFinite(amount) || amount <= 0) {
      setSwapError('Enter a valid positive amount.')
      return
    }

    if (!swapPreview) {
      setSwapError('Enter a valid amount and check that the selected pool has liquidity.')
      return
    }

    if (swapSide === 'buy' && amount > Number(swapWallet.balance || 0)) {
      setSwapError('Insufficient KES wallet balance.')
      return
    }

    if (
      swapSide === 'sell' &&
      amount > Number(nativeData?.wallet?.balance || 0)
    ) {
      setSwapError('Insufficient DRN wallet balance.')
      return
    }

    setSwapLoading(true)
    setSwapError('')
    setSwapMessage('')

    try {
      const idempotencyKey =
        globalThis.crypto?.randomUUID?.() ||
        `${Date.now()}-${Math.random().toString(36).slice(2)}`

      const response = await swapNativeToken(
        swapWallet.id,
        swapSide,
        swapAmount,
        idempotencyKey
      )

      const trade = response.trade
      if (!trade) {
        throw new Error('The server returned no trade confirmation.')
      }

      setSwapMessage(
        `${response.message}: ${Number(trade.kes_amount).toLocaleString('en-KE', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2
        })} KES · ${Number(trade.drn_amount).toLocaleString('en-KE', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 8
        })} DRN · Fee ${trade.fee_amount} ${trade.fee_currency}`
      )
      setSwapAmount('')

      // The trade is committed. Refresh balances separately so a refresh
      // failure cannot make a completed trade appear to have failed.
      await refresh()

      try {
        const [walletResponse, transactionResponse] = await Promise.all([
          getNativeWallet(nativeWalletType),
          getNativeWalletTransactions(nativeWalletType, 1, 20)
        ])

        setNativeData({
          wallet: walletResponse.wallet,
          market: walletResponse.market,
          supply: walletResponse.supply
        })
        setNativeTransactions(
          transactionResponse.transactions ||
          transactionResponse.data?.transactions || []
        )

        if (selectedId === swapWallet.id) {
          const kesTransactions = await getWalletTransactions(swapWallet.id, 50)
          setTransactions(
            kesTransactions.transactions ||
            kesTransactions.data?.transactions || []
          )
        }
      } catch (refreshError) {
        setNativeError(
          `Trade completed, but balance refresh failed: ${refreshError.message}`
        )
      }
    } catch (err) {
      setSwapError(err.message || 'Unable to complete DRN/KES exchange.')
    } finally {
      setSwapLoading(false)
    }
  }


  const backedSaleWallet = wallets.find(wallet =>
    wallet.wallet_type === nativeWalletType &&
    wallet.currency === 'KES' &&
    wallet.status === 'active'
  );

  const backedInventory = backedDrnData?.inventory || {};
  const backedMarket = backedDrnData?.market || {};

  const backedDrnBalance = Number(backedInventory.drn_balance || 0);
  const backedKesReserve = Number(backedMarket.kes_reserve || 0);
  const backedPoolDrn = Number(backedMarket.drn_reserve || 0);
  const backedSpotPrice = backedPoolDrn > 0
    ? backedKesReserve / backedPoolDrn
    : 0;

  const backedSalePreview = (() => {
    const amount = Number(backedDrnAmount);
    if (!Number.isFinite(amount) || amount <= 0 ||
        amount > backedDrnBalance ||
        backedKesReserve <= 0 || backedPoolDrn <= 0) return null;

    const netDrn = amount * 0.997;
    const kesOutput = backedKesReserve * netDrn / (backedPoolDrn + netDrn);

    if (!Number.isFinite(kesOutput) || kesOutput <= 0) return null;

    return {
      grossDrn: amount,
      feeDrn: amount - netDrn,
      netDrn,
      kesOutput
    };
  })();

  async function handleBackedDrnSale(event) {
    event.preventDefault();

    if (!backedSaleWallet) {
      setBackedDrnError('No active KES wallet exists for this wallet type.');
      return;
    }

    if (!backedSalePreview) {
      setBackedDrnError('Enter a valid amount within your available backed DRN balance.');
      return;
    }

    setBackedDrnSelling(true);
    setBackedDrnError('');
    setBackedDrnMessage('');

    try {
      const idempotencyKey =
        globalThis.crypto?.randomUUID?.() ||
        `${Date.now()}-${Math.random().toString(36).slice(2)}`;

      const response = await sellBackedDrn(
        backedSaleWallet.id,
        backedDrnAmount,
        idempotencyKey
      );

      const trade = response.trade || response;

      setBackedDrnMessage(
        `Sold ${Number(trade.drn_sold || backedDrnAmount).toLocaleString('en-KE', {
          maximumFractionDigits: 8
        })} DRN for ${money(trade.kes_received, 'KES')}.`
      );
      setBackedDrnAmount('');

      // The sale is committed; refresh balances independently.
      const [inventoryResponse] = await Promise.all([
        getBackedDrnInventory(nativeWalletType),
        refresh()
      ]);

      setBackedDrnData(inventoryResponse);

      if (selectedId === backedSaleWallet.id) {
        const txResponse = await getWalletTransactions(backedSaleWallet.id, 50);
        setTransactions(
          txResponse.transactions || txResponse.data?.transactions || []
        );
      }
    } catch (err) {
      setBackedDrnError(err.message || 'Backed DRN sale failed.');
    } finally {
      setBackedDrnSelling(false);
    }
  }

  return (
    <section className="financial-wallet" style={{
      maxWidth: 950,
      margin: '0 auto',
      padding: 20,
      color: 'inherit'
    }}>

{view === 'exchange' && (
      <section style={{
        margin: '0 0 22px',
        padding: 16,
        border: '1px solid rgba(128,128,128,.25)',
        borderRadius: 12
      }}>
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          flexWrap: 'wrap'
        }}>
          <div>
            <h3 style={{ margin: '0 0 4px' }}>Backed DRN</h3>
            <small style={{ opacity: .7 }}>
              Game rewards · {nativeWalletType.toUpperCase()} inventory
            </small>
          </div>
          <strong style={{ fontSize: 19 }}>
            {backedDrnLoading
              ? 'Loading…'
              : `${backedDrnBalance.toLocaleString('en-KE', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 8
                })} DRN`}
          </strong>
        </div>

        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
          margin: '12px 0',
          fontSize: 13,
          opacity: .8
        }}>
          <span>Market rate: {backedSpotPrice > 0
            ? `KSh ${backedSpotPrice.toFixed(8)} / DRN`
            : 'Unavailable'}</span>
          <span>Cost basis: {money(backedInventory.cost_basis_remaining || 0)}</span>
        </div>

        <form onSubmit={handleBackedDrnSale}>
          <label style={{ display: 'block', marginBottom: 6, fontSize: 13 }}>
            DRN amount to sell
          </label>

          <div style={{ display: 'flex', gap: 8 }}>
            <input
              type="number"
              min="0.00000001"
              max={backedDrnBalance}
              step="any"
              value={backedDrnAmount}
              onChange={event => {
                setBackedDrnAmount(event.target.value);
                setBackedDrnError('');
                setBackedDrnMessage('');
              }}
              placeholder="Enter DRN amount"
              style={{
                flex: 1,
                minWidth: 0,
                padding: 12,
                borderRadius: 8,
                border: '1px solid rgba(128,128,128,.4)',
                background: 'transparent',
                color: 'inherit'
              }}
            />
            <button
              type="button"
              onClick={() => setBackedDrnAmount(
                backedDrnBalance > 0 ? String(backedDrnBalance) : ''
              )}
              disabled={backedDrnBalance <= 0 || backedDrnSelling}
              style={{ padding: '0 14px', borderRadius: 8, cursor: 'pointer' }}
            >
              Max
            </button>
          </div>

          <div style={{
            marginTop: 12,
            padding: 12,
            borderRadius: 8,
            background: 'rgba(128,128,128,.08)',
            fontSize: 13
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span>Estimated KES proceeds</span>
              <strong>
                {backedSalePreview
                  ? money(backedSalePreview.kesOutput)
                  : '—'}
              </strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 7 }}>
              <span>Sell fee (0.30%)</span>
              <strong>
                {backedSalePreview
                  ? `${backedSalePreview.feeDrn.toFixed(8)} DRN`
                  : '—'}
              </strong>
            </div>
            <small style={{ display: 'block', opacity: .65, marginTop: 8 }}>
              Estimate only. Final proceeds use pool reserves when the sale executes.
            </small>
          </div>

          {backedInventory.active_game_session_id && (
            <p style={{ color: '#d58b45', fontSize: 13 }}>
              Your backed DRN is reserved by an active game and cannot be sold yet.
            </p>
          )}

          {backedDrnError && (
            <p role="alert" style={{ color: '#dc6666', fontSize: 13 }}>
              {backedDrnError}
            </p>
          )}

          {backedDrnMessage && (
            <p role="status" style={{ color: '#218b79', fontSize: 13 }}>
              {backedDrnMessage}
            </p>
          )}

          <button
            type="submit"
            disabled={
              backedDrnSelling ||
              backedDrnLoading ||
              !backedSaleWallet ||
              !backedSalePreview ||
              Boolean(backedInventory.active_game_session_id)
            }
            style={{
              width: '100%',
              marginTop: 12,
              padding: 13,
              border: 0,
              borderRadius: 8,
              background: '#218b79',
              color: '#fff',
              fontWeight: 700,
              cursor: 'pointer',
              opacity: backedDrnSelling || !backedSalePreview ? .6 : 1
            }}
          >
            {backedDrnSelling ? 'Selling DRN…' : 'Sell backed DRN for KES'}
          </button>
        </form>
      </section>


      )}

      {(view === 'overview' || view === 'manage') && (
      <>
      <h2>My Wallets</h2>
      <p style={{ opacity: .7 }}>
        Manage separate demo and real-money wallets. Each wallet has its own
        balance and transaction history.
      </p>

      {error && <p role="alert" style={{ color: '#e66' }}>{error}</p>}

      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
        gap: 14,
        margin: '22px 0'
      }}>
        {wallets.map(wallet => (
          <button
            key={wallet.id}
            type="button"
            onClick={() => setSelectedId(wallet.id)}
            style={{
              textAlign: 'left',
              padding: 18,
              borderRadius: 14,
              border: selectedId === wallet.id
                ? '2px solid #36b7a0'
                : '1px solid rgba(128,128,128,.35)',
              background: wallet.wallet_type === 'demo'
                ? 'rgba(43,130,170,.12)'
                : 'rgba(38,150,100,.12)',
              color: 'inherit',
              cursor: 'pointer'
            }}
          >
            <strong>{wallet.wallet_name}</strong>
            <div style={{
              fontSize: 12,
              opacity: .7,
              margin: '7px 0'
            }}>
              {(wallet.wallet_type || 'real').toUpperCase()} ·
              {' '}{wallet.status}
            </div>
            <div style={{ fontSize: 21, fontWeight: 800 }}>
              {money(wallet.balance, wallet.currency)}
            </div>
          </button>
        ))}
      </div>

      {selectedWallet?.wallet_type === 'demo' &&
       selectedWallet?.currency === 'KES' &&
       selectedWallet?.status === 'active' && (
        <section style={{
          border: '1px solid rgba(50,160,130,.4)',
          borderRadius: 14,
          padding: 16,
          margin: '18px 0',
          background: 'rgba(45,145,125,.07)'
        }}>
          <div style={{ fontWeight: 800, marginBottom: 5 }}>
            DEMO wallet funding
          </div>
          <div style={{ fontSize: 13, opacity: .75, marginBottom: 12 }}>
            Add simulated KES 1,000 to your selected DEMO wallet.
            This does not use real money or affect the REAL environment.
          </div>
          <button
            type="button"
            onClick={topUpDemoWallet}
            disabled={demoFunding}
            style={{
              padding: '11px 18px',
              border: 0,
              borderRadius: 9,
              background: '#218b70',
              color: 'white',
              fontWeight: 800,
              cursor: demoFunding ? 'wait' : 'pointer',
              opacity: demoFunding ? .65 : 1
            }}
          >
            {demoFunding ? 'Funding DEMO wallet...' : 'Top up DEMO wallet · KES 1,000'}
          </button>
          {demoFundMessage && (
            <p role="status" style={{ marginBottom: 0, fontSize: 13 }}>
              {demoFundMessage}
            </p>
          )}
        </section>
      )}

      </>
      )}

      {(view === 'market' || view === 'exchange' || view === 'transactions') && (
      <section style={{
        border: '1px solid rgba(128,128,128,.3)',
        borderRadius: 14,
        padding: 18,
        margin: '24px 0',
        background: 'rgba(45,145,125,.06)'
      }}>
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12
        }}>
          <div>
            <h3 style={{ margin: 0 }}>DrissNow Network Token</h3>
            <small style={{ opacity: .65 }}>Native asset · DRN</small>
          </div>

          <select
            value={nativeWalletType}
            onChange={event => setNativeWalletType(event.target.value)}
            aria-label="DRN wallet environment"
            style={{ padding: 10, borderRadius: 8 }}
          >
            <option value="demo">DEMO DRN</option>
            <option value="real">REAL DRN</option>
          </select>
        </div>

        {nativeLoading && <p>Loading DRN wallet...</p>}

        {nativeError && (
          <p role="alert" style={{ color: '#e66' }}>{nativeError}</p>
        )}

        {!nativeLoading && nativeData && (
          <>
            <div style={{
              margin: '18px 0',
              padding: 16,
              borderRadius: 12,
              background: 'rgba(45,145,125,.10)'
            }}>
              <small style={{ opacity: .7 }}>Available DRN balance</small>
              <div style={{
                fontSize: 30,
                fontWeight: 800,
                marginTop: 5,
                overflowWrap: 'anywhere'
              }}>
                {Number(nativeData.wallet?.balance || 0).toLocaleString('en-KE', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 8
                })} DRN
              </div>
              <small style={{ opacity: .65 }}>
                {nativeData.wallet?.wallet_type?.toUpperCase()} wallet
              </small>
            </div>

            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))',
              gap: 12
            }}>
              <div>
                <small style={{ opacity: .65 }}>DRN market price</small>
                <div style={{ fontWeight: 700 }}>
                  {nativeData.market?.price_kes == null
                    ? 'Not priced'
                    : 'KSh ' + Number(nativeData.market.price_kes).toLocaleString('en-KE', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 8
                      })}
                </div>
                <small style={{ opacity: .6 }}>
                  {nativeData.market?.price_status === 'priced'
                    ? 'Pool-derived indicative price'
                    : 'Liquidity pool not yet priced'}
                </small>
              </div>

              <div>
                <small style={{ opacity: .65 }}>Network gas rate</small>
                <div style={{ fontWeight: 700 }}>
                  {Number(nativeData.market?.gas_price_drn_per_second || 0).toFixed(8)} DRN/s
                </div>
              </div>

              <div>
                <small style={{ opacity: .65 }}>Total minted</small>
                <div style={{ fontWeight: 700 }}>
                  {Number(nativeData.supply?.total_minted || 0).toLocaleString('en-KE')} DRN
                </div>
              </div>
            </div>
          </>
        )}


        {!nativeLoading && nativeData && (
          <>
            {/* Compact live market panel */}
            <section style={{
              marginTop: 18,
              padding: 15,
              border: '1px solid rgba(128,128,128,.25)',
              borderRadius: 12
            }}>
              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 12
              }}>
                <div>
                  <small style={{ opacity: .65 }}>DRN/KES LIVE MARKET</small>
                  <div style={{ fontSize: 24, fontWeight: 800 }}>
                    {marketRate?.priceKesPerDrn == null
                      ? 'Waiting for market data'
                      : `KSh ${Number(marketRate.priceKesPerDrn).toFixed(8)}`}
                  </div>
                  <small style={{ opacity: .6 }}>
                    Pool-derived spot price · {nativeWalletType.toUpperCase()}
                  </small>
                  <div style={{ fontSize: 11, opacity: .6, marginTop: 4 }}>
                    {marketUpdatedAt
                      ? `Updated ${marketUpdatedAt.toLocaleTimeString()}`
                      : 'Connecting…'}
                  </div>
                </div>


              </div>
            </section>

            {view === 'market' && (
              <section
                aria-label="DRN KES live market chart"
                style={{
                  marginTop: 14,
                  padding: 12,
                  border: '1px solid rgba(128,128,128,.25)',
                  borderRadius: 12,
                  background: '#111923',
                  color: '#f8fafc'
                }}
              >
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 8,
                  marginBottom: 10
                }}>
                  <strong style={{ fontSize: 13 }}>DRN / KES LIVE CHART</strong>
                  <small style={{ opacity: .65, fontSize: 10 }}>
                    {marketCandlePoints.length.toLocaleString()} candles · {marketChartData.length.toLocaleString()} snapshots
                  </small>
                </div>

                <div style={{
                  width: '100%',
                  background: '#0b1220',
                  borderRadius: 9,
                  overflow: 'hidden'
                }}>
                  <DrnTradingChart
                    candles={marketCandles}
                    timeframe={marketTimeframe}
                    formatPrice={formatMarketPrice}
                  />
                </div>

                <div style={{
                  display: 'flex',
                  gap: 5,
                  flexWrap: 'wrap',
                  justifyContent: 'center',
                  margin: '10px 0'
                }}>
                  {[
                    { value: '1m', label: '1 MIN' },
                    { value: '5m', label: '5 MIN' },
                    { value: '15m', label: '15 MIN' },
                    { value: '1h', label: '1 HR' },
                    { value: '4h', label: '4 HR' },
                    { value: '1d', label: '1 DAY' }
                  ].map(option => (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={marketTimeframe === option.value}
                      onClick={() => setMarketTimeframe(option.value)}
                      style={{
                        padding: '7px 10px',
                        borderRadius: 6,
                        fontSize: 10,
                        border: '1px solid rgba(128,128,128,.3)',
                        background: marketTimeframe === option.value
                          ? 'rgba(45,145,125,.3)'
                          : 'rgba(255,255,255,.05)',
                        color: 'inherit',
                        fontWeight: marketTimeframe === option.value ? 800 : 500,
                        cursor: 'pointer'
                      }}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>

                {marketCandles.length > 0 && (() => {
                  const latest = marketCandles[marketCandles.length - 1];

                  return (
                    <div style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: '8px 16px',
                      padding: '9px',
                      background: 'rgba(255,255,255,.045)',
                      borderRadius: 7,
                      fontSize: 10
                    }}>
                      <strong>Latest candle</strong>
                      <span>O: {formatMarketPrice(latest.open)}</span>
                      <span style={{ color: '#4ade80' }}>
                        H: {formatMarketPrice(latest.high)}
                      </span>
                      <span style={{ color: '#f87171' }}>
                        L: {formatMarketPrice(latest.low)}
                      </span>
                      <span>C: {formatMarketPrice(latest.close)}</span>
                    </div>
                  );
                })()}

                <small style={{
                  display: 'block',
                  marginTop: 10,
                  opacity: .65,
                  fontSize: 10
                }}>
                  Live price reflects completed DRN/KES AMM trades, including autonomous engine executions. The 0.30% swap fee is applied separately to each trade.
                </small>
              </section>
            )}
          </>
        )}

{view === 'exchange' && !nativeLoading && nativeData && (
          <form
            onSubmit={handleSwap}
            style={{
              marginTop: 20,
              padding: 16,
              border: '1px solid rgba(128,128,128,.25)',
              borderRadius: 12
            }}
          >
            <h4 style={{ margin: '0 0 12px' }}>DRN / KES Exchange</h4>

            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
              gap: 10
            }}>
              <label>
                <small style={{ display: 'block', marginBottom: 5 }}>Trade</small>
                <select
                  value={swapSide}
                  onChange={event => {
                    setSwapSide(event.target.value)
                    setSwapError('')
                    setSwapMessage('')
                  }}
                  style={{ width: '100%', padding: 11, borderRadius: 8 }}
                >
                  <option value="buy">Buy DRN</option>
                  <option value="sell">Sell DRN</option>
                </select>
              </label>

              <label>
                <small style={{ display: 'block', marginBottom: 5 }}>
                  Amount ({swapSide === 'buy' ? 'KES' : 'DRN'})
                </small>
                <input
                  type="number"
                  min={swapSide === 'buy' ? '0.01' : '0.00000001'}
                  step={swapSide === 'buy' ? '0.01' : '0.00000001'}
                  value={swapAmount}
                  onChange={event => {
                    setSwapAmount(event.target.value)
                    setSwapError('')
                    setSwapMessage('')
                  }}
                  placeholder="Enter amount"
                  required
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: 11,
                    borderRadius: 8
                  }}
                />
              </label>
            </div>

            <div style={{
              marginTop: 12,
              padding: 12,
              borderRadius: 8,
              background: 'rgba(128,128,128,.08)',
              fontSize: 13
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <span>Pay</span>
                <strong>
                  {swapAmount || '0'} {swapSide === 'buy' ? 'KES' : 'DRN'}
                </strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 7 }}>
                <span>Estimated receive</span>
                <strong>
                  {swapPreview
                    ? `${Number(swapPreview.output).toLocaleString('en-KE', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: swapSide === 'buy' ? 8 : 2
                      })} ${swapPreview.outputCurrency}`
                    : '—'}
                </strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 7 }}>
                <span>Swap fee (0.30%)</span>
                <strong>
                  {swapPreview
                    ? `${swapPreview.fee} ${swapPreview.feeCurrency}`
                    : '—'}
                </strong>
              </div>
              <small style={{ display: 'block', opacity: .65, marginTop: 8 }}>
                Estimate uses current pool reserves. Final execution is calculated atomically by the server; price impact can change with other trades.
              </small>
            </div>

            <small style={{ display: 'block', marginTop: 10, opacity: .7 }}>
              {swapWallet
                ? `KES wallet: ${swapWallet.wallet_name} · ${money(swapWallet.balance)}`
                : `No active ${nativeWalletType.toUpperCase()} KES wallet available.`}
            </small>

            {swapError && (
              <p role="alert" style={{ color: '#e66', fontSize: 13 }}>
                {swapError}
              </p>
            )}

            {swapMessage && (
              <p role="status" style={{ color: '#218b79', fontSize: 13 }}>
                {swapMessage}
              </p>
            )}

            <button
              type="submit"
              disabled={swapLoading || !swapWallet || !swapPreview}
              style={{
                width: '100%',
                marginTop: 12,
                padding: 12,
                border: 0,
                borderRadius: 9,
                background: swapSide === 'buy' ? '#218b79' : '#b77935',
                color: 'white',
                fontWeight: 700,
                cursor: swapLoading || !swapWallet || !swapPreview
                  ? 'not-allowed'
                  : 'pointer',
                opacity: swapLoading || !swapWallet || !swapPreview ? .6 : 1
              }}
            >
              {swapLoading
                ? 'Processing exchange...'
                : swapSide === 'buy' ? 'Buy DRN' : 'Sell DRN'}
            </button>
          </form>
        )}

{view === 'transactions' && (
        <>
        {!nativeLoading && !nativeError && nativeTransactions.length === 0 && (
          <p style={{ opacity: .65, marginBottom: 0 }}>
            No DRN transactions in this wallet yet.
          </p>
        )}

        {nativeTransactions.length > 0 && (
          <div style={{ marginTop: 22 }}>
            <h4 style={{ marginBottom: 8 }}>DRN transaction history</h4>
            {nativeTransactions.map((tx, index) => {
              const incoming = [
                'transfer_in',
                'session_issuance',
                'admin_credit',
                'pool_buy'
              ].includes(tx.entry_type);

              return (
                <div
                  key={tx.id || index}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 12,
                    padding: '12px 2px',
                    borderBottom: '1px solid rgba(128,128,128,.18)'
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <strong>{String(tx.entry_type || 'transaction').replaceAll('_', ' ').toUpperCase()}</strong>
                    <small style={{
                      display: 'block',
                      opacity: .6,
                      marginTop: 4,
                      overflowWrap: 'anywhere'
                    }}>
                      {tx.description || tx.reference_id || ''}
                    </small>
                    <small style={{ display: 'block', opacity: .55, marginTop: 3 }}>
                      {tx.created_at || ''}
                    </small>
                  </div>
                  <strong style={{
                    flexShrink: 0,
                    color: incoming ? '#218b79' : '#d58b45'
                  }}>
                    {incoming ? '+' : '−'}
                    {Number(tx.amount || 0).toLocaleString('en-KE', {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 8
                    })} DRN
                  </strong>
                </div>
              );
            })}
          </div>
        )}
        </>
      )}

      <p style={{ fontSize: 11, opacity: .55, marginBottom: 0 }}>
          DRN is separate from your KES wallet. The displayed KES price is indicative and depends on available pool reserves.
        </p>
      </section>


      )}

      {view === 'manage' && (
      <>
      {loading && <p>Loading wallets...</p>}

      {!loading && wallets.length === 0 && (
        <p>No wallets yet. Create your first wallet below.</p>
      )}

      <form
        onSubmit={handleCreate}
        style={{
          border: '1px solid rgba(128,128,128,.3)',
          borderRadius: 14,
          padding: 18,
          margin: '22px 0'
        }}
      >
        <h3 style={{ marginTop: 0 }}>Create a wallet</h3>

        <label style={{ display: 'block', marginBottom: 7 }}>
          Wallet type
        </label>
        <select
          value={walletType}
          onChange={event => {
            const type = event.target.value
            setWalletType(type)
            setWalletName(type === 'demo' ? 'My Demo Wallet' : 'My Real Wallet')
          }}
          style={{
            width: '100%',
            padding: 12,
            marginBottom: 14,
            borderRadius: 8
          }}
        >
          <option value="demo">DEMO — simulated funds</option>
          <option value="real">REAL — actual funds</option>
        </select>

        <label style={{ display: 'block', marginBottom: 7 }}>
          Wallet name
        </label>
        <input
          value={walletName}
          onChange={event => setWalletName(event.target.value)}
          maxLength={80}
          required
          style={{
            width: '100%',
            boxSizing: 'border-box',
            padding: 12,
            marginBottom: 14,
            borderRadius: 8
          }}
        />

        {walletType === 'real' && (

          <>

            <label style={{ display: 'block', marginBottom: 7 }}>

              Initial deposit amount (KSh)

            </label>

            <input

              type="number"

              min="0.01"

              max="1000000"

              step="0.01"

              value={depositAmount}

              onChange={event => setDepositAmount(event.target.value)}

              required

              style={{

                width: '100%',

                boxSizing: 'border-box',

                padding: 12,

                marginBottom: 14,

                borderRadius: 8

              }}

            />

          </>

        )}


        <button
          type="submit"
          disabled={creating}
          style={{
            padding: '12px 20px',
            border: 0,
            borderRadius: 9,
            background: '#218b79',
            color: 'white',
            fontWeight: 700
          }}
        >
          {creating ? 'Creating...' : 'Create wallet'}
        </button>

        <p style={{ fontSize: 12, opacity: .65 }}>
          Demo wallets start with KSh 10,000. You can create a maximum of 2 REAL wallets. REAL deposits in this development version are simulated and do not collect actual money.
        </p>
      </form>


      </>
      )}

      {view === 'transfer' && (
      <>
      {realWallets.length >= 2 && (
        <form
          onSubmit={handleTransfer}
          style={{
            border: '1px solid rgba(128,128,128,.3)',
            borderRadius: 14,
            padding: 18,
            margin: '22px 0'
          }}
        >
          <h3 style={{ marginTop: 0 }}>Transfer between REAL wallets</h3>
          <p style={{ opacity: .7, fontSize: 13 }}>
            Move funds between your own active REAL wallets.
          </p>

          {transferMessage && (
            <p role="status" style={{ color: '#218b79' }}>
              {transferMessage}
            </p>
          )}

          <label style={{ display: 'block', marginBottom: 7 }}>
            From wallet
          </label>
          <select
            value={transferFromId || realWallets[0]?.id || ''}
            onChange={event => {
              setTransferFromId(event.target.value)
              if (event.target.value === transferToId) setTransferToId('')
            }}
            style={{
              width: '100%',
              padding: 12,
              marginBottom: 14,
              borderRadius: 8
            }}
          >
            {realWallets.map(wallet => (
              <option key={wallet.id} value={wallet.id}>
                {wallet.wallet_name} — {money(wallet.balance, wallet.currency)}
              </option>
            ))}
          </select>

          <label style={{ display: 'block', marginBottom: 7 }}>
            To wallet
          </label>
          <select
            value={
              transferToId && transferToId !== (transferFromId || realWallets[0]?.id)
                ? transferToId
                : (realWallets.find(w => w.id !== (transferFromId || realWallets[0]?.id))?.id || '')
            }
            onChange={event => setTransferToId(event.target.value)}
            style={{
              width: '100%',
              padding: 12,
              marginBottom: 14,
              borderRadius: 8
            }}
          >
            {realWallets
              .filter(wallet => wallet.id !== (transferFromId || realWallets[0]?.id))
              .map(wallet => (
                <option key={wallet.id} value={wallet.id}>
                  {wallet.wallet_name} — {money(wallet.balance, wallet.currency)}
                </option>
              ))}
          </select>

          <label style={{ display: 'block', marginBottom: 7 }}>
            Amount (KSh)
          </label>
          <input
            type="number"
            min="0.01"
            max="1000000"
            step="0.01"
            value={transferAmount}
            onChange={event => setTransferAmount(event.target.value)}
            required
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: 12,
              marginBottom: 14,
              borderRadius: 8
            }}
          />

          <button
            type="submit"
            disabled={transferLoading}
            style={{
              padding: '12px 20px',
              border: 0,
              borderRadius: 9,
              background: '#218b79',
              color: 'white',
              fontWeight: 700
            }}
          >
            {transferLoading ? 'Transferring...' : 'Transfer funds'}
          </button>
        </form>
      )}

      {realWallets.length === 1 && (
        <p style={{ opacity: .7 }}>
          Create a second active REAL wallet to enable wallet transfers.
        </p>
      )}


      </>
      )}

      {view === 'transactions' && selectedWallet && (
        <div>
          <h3>{selectedWallet.wallet_name} — Transactions</h3>
          <p style={{ opacity: .7 }}>
            {selectedWallet.wallet_type.toUpperCase()} wallet ·
            {' '}{money(selectedWallet.balance, selectedWallet.currency)}
          </p>

          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 10,
            margin: '16px 0'
          }}>
            <select
              value={transactionFilter}
              onChange={event => setTransactionFilter(event.target.value)}
              style={{
                width: '100%',
                padding: 11,
                borderRadius: 8
              }}
            >
              <option value="all">All transactions</option>
              <option value="deposit">Deposits</option>
              <option value="withdrawal">Withdrawals</option>
              <option value="transfer_in">Incoming transfers</option>
              <option value="transfer_out">Outgoing transfers</option>
              <option value="economy_allocation">Economy allocations</option>
              <option value="economy_return">Economy returns</option>
              <option value="refund">Refunds</option>
              <option value="adjustment">Adjustments</option>
            </select>

            <input
              type="search"
              value={transactionSearch}
              onChange={event => setTransactionSearch(event.target.value)}
              placeholder="Search description or reference..."
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: 11,
                borderRadius: 8
              }}
            />
          </div>

          {transactions.length === 0 && (
            <p style={{ opacity: .7 }}>No transactions in this wallet yet.</p>
          )}

          {transactions.length > 0 && filteredTransactions.length === 0 && (
            <p style={{ opacity: .7 }}>
              No transactions match your filters.
            </p>
          )}

          {filteredTransactions.map((tx, index) => {
            const incoming = tx.transaction_type === 'transfer_in'
            const outgoing = tx.transaction_type === 'transfer_out'
            const positive = incoming ||
              tx.transaction_type === 'deposit' ||
              tx.transaction_type === 'economy_return' ||
              tx.transaction_type === 'refund'

            return (
              <div
                key={tx.id || index}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 12,
                  padding: '15px 4px',
                  borderBottom: '1px solid rgba(128,128,128,.2)'
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <strong style={{
                    color: incoming ? '#218b79' :
                      outgoing ? '#d58b45' : 'inherit'
                  }}>
                    {transactionLabel(tx.transaction_type)}
                  </strong>

                  <small style={{
                    display: 'block',
                    opacity: .7,
                    marginTop: 5,
                    overflowWrap: 'anywhere'
                  }}>
                    {tx.description || ''}
                  </small>

                  <small style={{
                    display: 'block',
                    opacity: .6,
                    marginTop: 4,
                    overflowWrap: 'anywhere'
                  }}>
                    {tx.created_at || ''}
                  </small>

                  {tx.reference_id && (
                    <small style={{
                      display: 'block',
                      opacity: .55,
                      marginTop: 4,
                      overflowWrap: 'anywhere'
                    }}>
                      Ref: {tx.reference_id}
                    </small>
                  )}

                  {tx.balance_after != null && (
                    <small style={{
                      display: 'block',
                      opacity: .65,
                      marginTop: 4
                    }}>
                      Balance after: {money(
                        tx.balance_after,
                        selectedWallet.currency
                      )}
                    </small>
                  )}
                </div>

                <div style={{
                  textAlign: 'right',
                  flexShrink: 0
                }}>
                  <strong style={{
                    color: positive ? '#218b79' :
                      outgoing ? '#d58b45' : 'inherit'
                  }}>
                    {incoming ? '+' : outgoing ? '−' :
                      positive ? '+' : ''}
                    {money(tx.amount, selectedWallet.currency)}
                  </strong>

                  <small style={{
                    display: 'block',
                    opacity: .65,
                    marginTop: 5
                  }}>
                    {tx.status}
                  </small>
                </div>
              </div>
            )
          })}
        </div>
      )}


          </section>
  )
}
