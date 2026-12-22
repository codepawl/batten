export interface TransferRequest {
  from: string;
  to: string;
  amount: number;
}

export interface TransferResult {
  fromBalance: number;
  toBalance: number;
}
