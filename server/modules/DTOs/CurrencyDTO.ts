/**
 * Currency definition as exported to currencies.json (the list of valid ids).
 * Starting balances come from game_config.json currenciesInitial only.
 */
export interface CurrencyDefinition {
  id: string;
  name: string;
}

export interface CurrenciesConfig {
  currencies: CurrencyDefinition[];
}

export interface CurrencyBalanceDto {
  currencyId: string;
  amount: number;
}