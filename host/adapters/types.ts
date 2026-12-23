import type { SimulatorObservation, Session } from "../../shared/protocol";
/** The boundary between the session engine and whatever runs the match. */
export interface MatchAdapter {
  readonly mode: "demo";
  observe(session?: Session): Promise<SimulatorObservation>;
  prepare(session: Session): Promise<void>;
  start(session: Session): Promise<void>;
  cancel(session: Session): Promise<void>;
  demoJoin?(session: Session): void;
  demoFinish?(): void;
}
