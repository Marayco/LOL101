export type ReviewDeliveryPhase =
  "queued" | "sending" | "delivered" | "uncertain" | "failed";
export interface ReviewDeliveryStatus {
  supported: boolean;
  configured: boolean;
  enabled: boolean;
  enabledSince?: string;
  queued: number;
  message: string;
  batches: Record<string, ReviewDeliveryPhase>;
  batchKeys: Record<string, string>;
}
export interface ReviewDeliveryBridge {
  status(): Promise<ReviewDeliveryStatus>;
  configure(webhook: string): Promise<ReviewDeliveryStatus>;
  enable(enabled: boolean): Promise<ReviewDeliveryStatus>;
  enqueue(bundle: unknown, state: unknown): Promise<ReviewDeliveryStatus>;
  retry(key: string): Promise<ReviewDeliveryStatus>;
  subscribe(listener: (status: ReviewDeliveryStatus) => void): () => void;
}
