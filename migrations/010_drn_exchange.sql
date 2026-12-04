-- DRN/KES exchange ledger transaction types.
ALTER TABLE wallet_transactions
MODIFY COLUMN transaction_type ENUM(
  'deposit',
  'withdrawal',
  'economy_allocation',
  'economy_return',
  'refund',
  'adjustment',
  'transfer_out',
  'transfer_in',
  'pool_buy',
  'pool_sell'
) NOT NULL;
