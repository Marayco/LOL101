import type { LeagueObservation, Session } from "../../shared/protocol";
export interface LeagueAdapter {
  readonly mode: "demo" | "live";
  observe(session?: Session): Promise<LeagueObservation>;
  prepare(session: Session): Promise<void>;
  start(session: Session): Promise<void>;
  cancel(session: Session): Promise<void>;
  demoJoin?(session: Session): void;
  demoFinish?(): void;
}
