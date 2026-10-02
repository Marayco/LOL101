import type {
  LeagueObservation,
  Session,
  PregameStatus,
  CleanupState,
} from "../../shared/protocol";
export interface LeagueAdapter {
  readonly mode: "demo" | "live";
  observe(session?: Session): Promise<LeagueObservation>;
  prepare(session: Session): Promise<void | { privateConfirmed: boolean }>;
  start(session: Session): Promise<void>;
  cancel(session: Session): Promise<void>;
  cleanup?(session: Session): Promise<CleanupState>;
  prepareChampion?(session: Session): Promise<PregameStatus>;
  prepareReady?(session: Session): Promise<PregameStatus>;
  demoJoin?(session: Session): void;
  demoFinish?(): void;
}
