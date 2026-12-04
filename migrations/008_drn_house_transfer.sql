ALTER TABLE network_liquidity_transactions
MODIFY entry_type ENUM(
  'treasury_allocation',
  'treasury_return',
  'token_seed',
  'pool_buy',
  'pool_sell',
  'session_reward',
  'fee',
  'house_transfer'
) NOT NULL;
