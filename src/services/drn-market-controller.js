'use strict';

const crypto = require('crypto');
const pool = require('../db');

const FEE = 0.003;
const uuid = () => crypto.randomUUID();
const n = value => Number(value || 0);

async function recordEvent(conn, data) {
  await conn.execute(
    `INSERT INTO drn_market_engine_events
      (wallet_type,event_type,status,market_price,target_price,
       price_deviation_percent,kes_reserve,drn_reserve,
       amount_kes,amount_drn,reference_id,details)
     VALUES ('demo',?,?,?,?,?,?,?,?,?,?,?)`,
    [
      data.type, data.status, data.price, data.target, data.deviation,
      data.kesReserve, data.drnReserve, data.kes || null,
      data.drn || null, data.ref || null,
      JSON.stringify(data.details || {})
    ]
  );
}

async function recordMarketSnapshot(conn, data) {
  await conn.execute(
    `INSERT INTO native_token_market_prices
      (wallet_type,price_kes_per_drn,kes_reserve,drn_reserve,
       event_type,reference_id)
     VALUES ('demo',?,?,?,?,?)`,
    [
      data.price,
      data.kesReserve.toFixed(2),
      data.drnReserve.toFixed(8),
      data.eventType,
      data.referenceId
    ]
  );
}

async function fundIntervention({ amount, referenceId }) {
  const amountText = String(amount ?? '').trim();
  const ref = String(referenceId ?? '').trim();

  if (!/^(?:0|[1-9]\d{0,12})(?:\.\d{1,2})?$/.test(amountText) ||
      n(amountText) <= 0) {
    throw new Error('Invalid intervention funding amount.');
  }
  if (!/^[A-Za-z0-9:_-]{8,100}$/.test(ref)) {
    throw new Error('A unique referenceId is required.');
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [existing] = await conn.execute(
      `SELECT id FROM drn_market_intervention_transactions
        WHERE wallet_type='demo' AND entry_type='funding_in'
          AND reference_id=? FOR UPDATE`,
      [ref]
    );
    if (existing.length) throw new Error('Funding reference already used.');

    const [houseRows] = await conn.execute(
      `SELECT balance,reserved_balance
         FROM house_treasury_wallets
        WHERE wallet_type='demo' AND currency='KES'
        FOR UPDATE`
    );
    const [walletRows] = await conn.execute(
      `SELECT balance FROM drn_market_intervention_wallets
        WHERE wallet_type='demo' AND currency='KES'
        FOR UPDATE`
    );

    if (!houseRows.length || !walletRows.length) {
      throw new Error('Demo treasury or intervention wallet is missing.');
    }

    const house = houseRows[0];
    const before = n(walletRows[0].balance);

    if (n(house.balance) - n(house.reserved_balance) < n(amountText)) {
      throw new Error('Insufficient unreserved demo house KES.');
    }

    const [debit] = await conn.execute(
      `UPDATE house_treasury_wallets
          SET balance=balance-?
        WHERE wallet_type='demo' AND currency='KES'
          AND balance-reserved_balance>=?`,
      [amountText, amountText]
    );
    if (debit.affectedRows !== 1) throw new Error('House KES funding debit failed.');

    await conn.execute(
      `UPDATE drn_market_intervention_wallets
          SET balance=balance+?
        WHERE wallet_type='demo' AND currency='KES'`,
      [amountText]
    );

    await conn.execute(
      `INSERT INTO drn_market_intervention_transactions
       (id,wallet_type,entry_type,amount,balance_before,balance_after,
        reference_id,description)
       VALUES (?,'demo','funding_in',?,?,?,?,?)`,
      [uuid(), amountText, before.toFixed(2),
       (before + n(amountText)).toFixed(2), ref,
       'Separate demo DRN market intervention funding']
    );

    await conn.commit();
    return { success: true, fundedKes: amountText,
      interventionBalance: (before + n(amountText)).toFixed(2) };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}


async function tickMarket() {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [cfgRows] = await conn.execute(
      `SELECT * FROM drn_market_engine_config
        WHERE wallet_type='demo' FOR UPDATE`
    );
    if (!cfgRows.length || Number(cfgRows[0].enabled) !== 1) {
      await conn.rollback();
      return { status: 'disabled' };
    }

    const cfg = cfgRows[0];
    const target = n(cfg.target_price_kes_per_drn);
    if (!(target > 0)) throw new Error('Target price is not configured.');

    const [poolRows] = await conn.execute(
      `SELECT kes_reserve,drn_reserve
         FROM network_liquidity_pools
        WHERE wallet_type='demo' AND quote_currency='KES'
        FOR UPDATE`
    );
    if (!poolRows.length) throw new Error('Demo AMM pool is missing.');

    const kes0 = n(poolRows[0].kes_reserve);
    const drn0 = n(poolRows[0].drn_reserve);
    if (kes0 < n(cfg.minimum_pool_kes) || drn0 <= 0) {
      throw new Error('AMM reserves are below the safety threshold.');
    }

    const price = kes0 / drn0;
    const deviation = ((price - target) / target) * 100;
    const ref = `market:${uuid()}`;

    const normalBand = Math.max(
      n(cfg.normal_band_percent), 0.01
    );
    const emergencyBand = Math.max(
      n(cfg.emergency_band_percent), 0.01
    );
    const correctiveMode = Math.abs(deviation) >= normalBand;
    const emergencyMode = Math.abs(deviation) >= emergencyBand;

    if (emergencyMode) {
      await recordEvent(conn, {
        type: 'emergency_deviation', status: 'observed',
        price, target, deviation, kesReserve: kes0, drnReserve: drn0,
        ref,
        details: {
          reason: 'Emergency deviation detected; only corrective trading is permitted.',
          correctiveSide: deviation > 0 ? 'sell' : 'buy'
        }
      });
    }

    /*
     * Adaptive order flow:
     * Outside the normal band, trade only toward the target.
     * Inside the normal band, use adaptive buy/sell flow.
     */
    const maximumAdjustmentPercent = Math.max(
      n(cfg.max_adjustment_percent), 0.01
    );
    const minimumAdjustmentPercent = Math.min(0.05, maximumAdjustmentPercent);
    const deviationProgress = Math.min(
      1, Math.abs(deviation) / emergencyBand
    );
    const adjustmentPercent = minimumAdjustmentPercent +
      (maximumAdjustmentPercent - minimumAdjustmentPercent) *
      deviationProgress;

    const pressure = Math.max(-1, Math.min(1,
      deviation / emergencyBand
    ));
    const sellProbability = Math.max(0.10, Math.min(0.90,
      0.50 + pressure * 0.40
    ));
    const chooseSell = correctiveMode
      ? deviation > 0
      : crypto.randomInt(0, 10000) <
        Math.round(sellProbability * 10000);

    if (chooseSell) {
      const [invRows] = await conn.execute(
        `SELECT balance,reserved_balance
           FROM drn_market_inventory
          WHERE wallet_type='demo' FOR UPDATE`
      );
      const [backingRows] = await conn.execute(
        `SELECT balance,reserved_balance
           FROM drn_market_backing_wallets
          WHERE wallet_type='demo' AND currency='KES' FOR UPDATE`
      );
      const [tokenRows] = await conn.execute(
        `SELECT total_minted,total_burned,max_supply
           FROM native_token_config WHERE id=1 FOR UPDATE`
      );

      if (!invRows.length || !backingRows.length || !tokenRows.length) {
        throw new Error('Market inventory, backing or token configuration is missing.');
      }

      const inventory = invRows[0];
      const backing = backingRows[0];
      const tokens = tokenRows[0];

      let available = n(inventory.balance) - n(inventory.reserved_balance);
      let mintedThisCycle = 0;
      const maxByPool = drn0 * adjustmentPercent / 100;
      const sellCap = n(cfg.max_sell_per_cycle);
      const desired = Math.min(maxByPool, sellCap);

      if (desired > available) {
        const mintCap = n(cfg.max_mint_per_cycle);
        const freeBacking = n(backing.balance) - n(backing.reserved_balance);
        const supplyRemaining = n(tokens.max_supply) -
          (n(tokens.total_minted) - n(tokens.total_burned));

        let mintAmount = Math.min(
          desired - available,
          mintCap,
          freeBacking / target,
          supplyRemaining
        );
        mintAmount = Math.floor(mintAmount * 1e8) / 1e8;

        if (mintAmount > 0) {
          let backingLock = Math.ceil(mintAmount * target * 100) / 100;

          while (mintAmount > 0 && backingLock > freeBacking) {
            mintAmount = Math.floor((mintAmount - 0.00000001) * 1e8) / 1e8;
            backingLock = Math.ceil(mintAmount * target * 100) / 100;
          }

          if (mintAmount > 0 && backingLock > 0) {
            const supplyBefore = n(tokens.total_minted) - n(tokens.total_burned);
            const mintRef = `${ref}:mint`;

            const [reserveResult] = await conn.execute(
              `UPDATE drn_market_backing_wallets
                  SET reserved_balance=reserved_balance+?
                WHERE wallet_type='demo' AND currency='KES'
                  AND balance-reserved_balance>=?`,
              [backingLock.toFixed(2), backingLock.toFixed(2)]
            );
            if (reserveResult.affectedRows !== 1) {
              throw new Error('Could not lock additional KES backing for mint.');
            }

            const [mintResult] = await conn.execute(
              `UPDATE native_token_config
                  SET total_minted=total_minted+?
                WHERE id=1 AND total_minted-total_burned+?<=max_supply`,
              [mintAmount.toFixed(8), mintAmount.toFixed(8)]
            );
            if (mintResult.affectedRows !== 1) {
              throw new Error('Mint would exceed the global DRN supply limit.');
            }

            const [inventoryResult] = await conn.execute(
              `UPDATE drn_market_inventory
                  SET balance=balance+?
                WHERE wallet_type='demo'`,
              [mintAmount.toFixed(8)]
            );
            if (inventoryResult.affectedRows !== 1) {
              throw new Error('Could not credit newly minted market inventory.');
            }

            await conn.execute(
              `INSERT INTO drn_market_inventory_transactions
               (id,wallet_type,entry_type,amount,balance_before,balance_after,reference_id)
               VALUES (?,'demo','adjustment',?,?,?,?)`,
              [
                uuid(),
                mintAmount.toFixed(8),
                n(inventory.balance).toFixed(8),
                (n(inventory.balance) + mintAmount).toFixed(8),
                mintRef
              ]
            );

            await conn.execute(
              `INSERT INTO drn_market_supply_events
               (id,wallet_type,event_type,amount,supply_before,supply_after,
                backing_kes,reference_id,reason)
               VALUES (?,'demo','mint',?,?,?,?,?,?)`,
              [
                uuid(), mintAmount.toFixed(8), supplyBefore.toFixed(8),
                (supplyBefore + mintAmount).toFixed(8),
                backingLock.toFixed(2), mintRef,
                'New DRN minted against additional reserved KES backing'
              ]
            );

            await conn.execute(
              `INSERT INTO drn_market_backing_transactions
               (id,wallet_type,currency,entry_type,amount,balance_before,
                balance_after,reference_id,description)
               VALUES (?,'demo','KES','mint_backing_lock',?,?,?,?,?)`,
              [
                uuid(), backingLock.toFixed(2),
                n(backing.balance).toFixed(2), n(backing.balance).toFixed(2),
                mintRef, 'KES backing reserved for new DRN market issuance'
              ]
            );

            available += mintAmount;
            mintedThisCycle += mintAmount;
          }
        }
      }

      const amount = Math.min(available, desired);
      if (amount <= 0) {
        await recordEvent(conn, {
          type: 'market_sale', status: 'skipped',
          price, target, deviation, kesReserve: kes0, drnReserve: drn0,
          ref, details: { reason: 'No eligible inventory or backed mint capacity.' }
        });
        await conn.commit();
        return { status: 'no_sell_inventory' };
      }

      const netDrn = amount * (1 - FEE);
      const kesOut = Number(
        (kes0 * netDrn / (drn0 + netDrn)).toFixed(2)
      );
      if (!(kesOut > 0) || kesOut >= kes0) {
        throw new Error('AMM sale output is below the minimum settlement amount.');
      }

      const [walletRows] = await conn.execute(
        `SELECT balance FROM drn_market_intervention_wallets
          WHERE wallet_type='demo' AND currency='KES' FOR UPDATE`
      );
      if (!walletRows.length) throw new Error('Intervention wallet is missing.');

      const walletBefore = n(walletRows[0].balance);
      const invBefore = n(inventory.balance) + mintedThisCycle;
      const invAfter = invBefore - amount;
      const postKes = kes0 - kesOut;
      const postDrn = drn0 + amount;

      const [poolUpdate] = await conn.execute(
        `UPDATE network_liquidity_pools
            SET kes_reserve=kes_reserve-?,
                drn_reserve=drn_reserve+?,
                total_kes_removed=total_kes_removed+?,
                total_drn_added=total_drn_added+?
          WHERE wallet_type='demo' AND quote_currency='KES'
            AND kes_reserve>=?`,
        [
          kesOut.toFixed(2), amount.toFixed(8),
          kesOut.toFixed(2), amount.toFixed(8), kesOut.toFixed(2)
        ]
      );
      if (poolUpdate.affectedRows !== 1) throw new Error('AMM sale reserve update failed.');

      const [invUpdate] = await conn.execute(
        `UPDATE drn_market_inventory SET balance=balance-?
          WHERE wallet_type='demo' AND balance-reserved_balance>=?`,
        [amount.toFixed(8), amount.toFixed(8)]
      );
      if (invUpdate.affectedRows !== 1) throw new Error('Market inventory debit failed.');

      const [walletUpdate] = await conn.execute(
        `UPDATE drn_market_intervention_wallets SET balance=balance+?
          WHERE wallet_type='demo' AND currency='KES'`,
        [kesOut.toFixed(2)]
      );
      if (walletUpdate.affectedRows !== 1) throw new Error('Sale proceeds credit failed.');

      await conn.execute(
        `INSERT INTO drn_market_inventory_transactions
         (id,wallet_type,entry_type,amount,balance_before,balance_after,reference_id)
         VALUES (?,'demo','market_sale',?,?,?,?)`,
        [
          uuid(), amount.toFixed(8), invBefore.toFixed(8),
          invAfter.toFixed(8), ref
        ]
      );

      await conn.execute(
        `INSERT INTO drn_market_intervention_transactions
         (id,wallet_type,entry_type,amount,balance_before,balance_after,
          reference_id,description)
         VALUES (?,'demo','market_sale_proceeds',?,?,?,?,?)`,
        [
          uuid(), kesOut.toFixed(2), walletBefore.toFixed(2),
          (walletBefore + kesOut).toFixed(2), ref,
          'KES proceeds from atomic autonomous DRN market sale'
        ]
      );

      const postPrice = postKes / postDrn;
      await recordEvent(conn, {
        type: 'market_sale', status: 'applied',
        price: postPrice, target,
        deviation: ((postPrice - target) / target) * 100,
        kesReserve: postKes, drnReserve: postDrn,
        kes: kesOut, drn: amount, ref,
        details: {
          side: 'sell', feePercent: 0.30,
          executionPrice: kesOut / amount,
          adjustmentPercent,
          orderFlow: 'adaptive-autonomous'
        }
      });

      await recordMarketSnapshot(conn, {
        price: postPrice,
        kesReserve: postKes,
        drnReserve: postDrn,
        eventType: 'engine_market_sale',
        referenceId: ref
      });

      await conn.execute(
        `UPDATE drn_market_engine_config SET last_tick_at=NOW()
          WHERE wallet_type='demo'`
      );
      await conn.commit();
      return { status: 'sold', drn: amount, kes: kesOut, price: postPrice };
    }

    // BUY: intervention KES purchases DRN into isolated recovered inventory.
    const [walletRows] = await conn.execute(
      `SELECT balance FROM drn_market_intervention_wallets
        WHERE wallet_type='demo' AND currency='KES' FOR UPDATE`
    );
    const [recoveredRows] = await conn.execute(
      `SELECT balance FROM drn_market_recovered_inventory
        WHERE wallet_type='demo' FOR UPDATE`
    );
    if (!walletRows.length || !recoveredRows.length) {
      throw new Error('Buyback wallet or recovered inventory record is missing.');
    }

    const walletBefore = n(walletRows[0].balance);
    const recoveredBefore = n(recoveredRows[0].balance);
    const maxByPoolKes = kes0 * adjustmentPercent / 100;
    const maxSpend = Math.min(
      walletBefore,
      maxByPoolKes,
      n(cfg.max_buyback_kes_per_cycle)
    );
    const dynamicBuybackCap = drn0 * adjustmentPercent / 100;
    const buybackCap = Math.min(
      dynamicBuybackCap,
      n(cfg.max_burn_per_cycle)
    );

    if (maxSpend < 0.01 || buybackCap <= 0) {
      await recordEvent(conn, {
        type: 'market_buyback', status: 'skipped',
        price, target, deviation, kesReserve: kes0, drnReserve: drn0,
        ref, details: { reason: 'Intervention KES or buyback DRN limit is unavailable.' }
      });
      await conn.commit();
      return { status: 'no_buyback_budget' };
    }

    const maxNetKes = kes0 * buybackCap /
      Math.max(drn0 - buybackCap, 0.00000001);
    const grossForCap = maxNetKes / (1 - FEE);

    // Round DOWN to cents so rounding cannot push execution over the DRN cap.
    const spend = Math.floor(
      Math.min(maxSpend, grossForCap) * 100 + 1e-9
    ) / 100;

    const netKes = spend * (1 - FEE);
    const drnOut = Math.floor(
      (drn0 * netKes / (kes0 + netKes)) * 1e8
    ) / 1e8;

    if (!(spend >= 0.01) || !(drnOut > 0) || drnOut > buybackCap) {
      await recordEvent(conn, {
        type: 'market_buyback', status: 'skipped',
        price, target, deviation, kesReserve: kes0, drnReserve: drn0,
        ref,
        details: {
          reason: 'Buyback quote is below minimum size or exceeds DRN cap after cent rounding.',
          spend, drnOut, buybackCap, maxSpend, grossForCap
        }
      });
      await conn.commit();
      return { status: 'buyback_quote_skipped', spend, drnOut, buybackCap };
    }

    const postKes = kes0 + spend;
    const postDrn = drn0 - drnOut;

    const [poolUpdate] = await conn.execute(
      `UPDATE network_liquidity_pools
          SET kes_reserve=kes_reserve+?,
              drn_reserve=drn_reserve-?,
              total_kes_added=total_kes_added+?,
              total_drn_removed=total_drn_removed+?
        WHERE wallet_type='demo' AND quote_currency='KES'
          AND drn_reserve>=?`,
      [
        spend.toFixed(2), drnOut.toFixed(8),
        spend.toFixed(2), drnOut.toFixed(8), drnOut.toFixed(8)
      ]
    );
    if (poolUpdate.affectedRows !== 1) throw new Error('AMM buyback reserve update failed.');

    const [walletUpdate] = await conn.execute(
      `UPDATE drn_market_intervention_wallets SET balance=balance-?
        WHERE wallet_type='demo' AND currency='KES' AND balance>=?`,
      [spend.toFixed(2), spend.toFixed(2)]
    );
    if (walletUpdate.affectedRows !== 1) throw new Error('Intervention KES debit failed.');

    const [recoveredUpdate] = await conn.execute(
      `UPDATE drn_market_recovered_inventory
          SET balance=balance+?
        WHERE wallet_type='demo'`,
      [drnOut.toFixed(8)]
    );
    if (recoveredUpdate.affectedRows !== 1) {
      throw new Error('Recovered DRN inventory credit failed.');
    }

    const recoveredAfter = recoveredBefore + drnOut;
    await conn.execute(
      `INSERT INTO drn_market_recovered_transactions
       (id,wallet_type,entry_type,amount,balance_before,balance_after,reference_id)
       VALUES (?,'demo','market_buyback',?,?,?,?)`,
      [
        uuid(), drnOut.toFixed(8), recoveredBefore.toFixed(8),
        recoveredAfter.toFixed(8), ref
      ]
    );

    await conn.execute(
      `INSERT INTO drn_market_intervention_transactions
       (id,wallet_type,entry_type,amount,balance_before,balance_after,
        reference_id,description)
       VALUES (?,'demo','market_buyback',?,?,?,?,?)`,
      [
        uuid(), spend.toFixed(2), walletBefore.toFixed(2),
        (walletBefore - spend).toFixed(2), ref,
        'KES used for atomic DRN market buyback into recovered inventory'
      ]
    );

    const postPrice = postKes / postDrn;
    await recordEvent(conn, {
      type: 'market_buyback', status: 'applied',
      price: postPrice, target,
      deviation: ((postPrice - target) / target) * 100,
      kesReserve: postKes, drnReserve: postDrn,
      kes: spend, drn: drnOut, ref,
      details: {
        side: 'buy', feePercent: 0.30,
        executionPrice: spend / drnOut,
        adjustmentPercent,
        orderFlow: 'adaptive-autonomous',
        inventoryDestination: 'drn_market_recovered_inventory',
        recoveredInventoryBalance: recoveredAfter
      }
    });

    await recordMarketSnapshot(conn, {
      price: postPrice,
      kesReserve: postKes,
      drnReserve: postDrn,
      eventType: 'engine_buyback',
      referenceId: ref
    });

    await conn.execute(
      `UPDATE drn_market_engine_config SET last_tick_at=NOW()
        WHERE wallet_type='demo'`
    );

    await conn.commit();
    return { status: 'bought_and_recovered', kes: spend, drn: drnOut, price: postPrice };
  } catch (err) {
    await conn.rollback();
    console.error('[DRN market controller]', err);
    return { status: 'failed', error: err.message };
  } finally {
    conn.release();
  }
}

module.exports = { fundIntervention, tickMarket };
